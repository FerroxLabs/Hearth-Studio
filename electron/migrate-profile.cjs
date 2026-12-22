const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { isDeepStrictEqual } = require("node:util");
const { atomicWrite, serialize, syncDirectory } = require("./files.cjs");
const { createSession, readJson } = require("./session.cjs");

const markerPurpose = "profile-migration-v1";
const markerText = "Hearth Studio encrypted session profile v1";

async function readLegacyMetadata(profile, protection) {
  const databasePath = path.join(profile, "studio-session.sqlite");
  const exists = await fs.stat(databasePath).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (exists) {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const table = database.prepare("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").get("table", "workspace_session");
      if (table) {
        const row = database.prepare("SELECT payload FROM workspace_session WHERE id = 1").get();
        if (row) {
          const text = row.payload.startsWith("H1:") ? protection.open("session", row.payload) : row.payload;
          return { value: JSON.parse(text), source: "studio-session.sqlite" };
        }
      }
    } finally {
      database.close();
    }
  }
  return { value: await readJson(path.join(profile, "studio-session.json"), null), source: "studio-session.json" };
}

async function verifyMarker(directory, protection) {
  const marker = await fs.readFile(path.join(directory, "ready"), "utf8");
  if (!marker.startsWith("H1:") || protection.open(markerPurpose, marker) !== markerText) {
    throw new Error("Protected session profile could not be verified.");
  }
}

const rollbackPurpose = "profile-rollback-v1";
const digest = bytes => createHash("sha256").update(bytes).digest("hex");

async function readRegular(file) {
  const handle = await fs.open(file, require("node:fs").constants.O_RDONLY | require("node:fs").constants.O_NOFOLLOW);
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Expected a regular migration file.");
    return await handle.readFile();
  } finally { await handle.close(); }
}

function rollbackPath(relative) {
  return /^(?:studio-recent\.json|last-vault\.json|studio-session\.(?:sqlite|json)|studio-journal\/[a-zA-Z0-9_-]{1,128}\.json)$/.test(relative);
}

async function getRollback(directory, protection) {
  await verifyMarker(directory, protection);
  const payload = await readRegular(path.join(directory, "rollback"));
  const sealed = payload.toString("utf8");
  if (!sealed.startsWith("H1:")) throw new Error("Invalid protected rollback.");
  return JSON.parse(protection.open(rollbackPurpose, sealed));
}

async function migrationWarnings(directory, protection) {
  const { skipped } = await getRollback(directory, protection);
  return skipped ? skipped + " legacy recovery record(s) could not be migrated and were preserved." : "";
}

// Explicit rollback only. Never overwrite the live or previous profile.
async function restoreLegacyCopy(directory, protection, parent) {
  const {records, skipped} = await getRollback(directory, protection);
  if (!records.length) throw new Error('No previous profile is available to restore.');
  const restored = await fs.mkdtemp(path.join(parent, 'Hearth previous profile '));
  try {
    for (const {relative, bytes, hash} of records) {
      const data = Buffer.from(bytes, 'base64');
      if (!rollbackPath(relative) || digest(data) !== hash) throw new Error('Rollback verification failed.');
      const target = path.join(restored,relative);
      await fs.mkdir(path.dirname(target),{recursive:true, mode:0o700});
      await atomicWrite(target,data,{replace:false,mode:0o600});
      if (digest(await readRegular(target)) !== hash) throw new Error('Restored profile verification failed.');
    }
    await syncDirectory(restored);
    await syncDirectory(parent);
    return {restored, skipped};
  } catch (error) {
    await fs.rm(restored,{recursive:true,force:true});
    throw error;
  }
}

async function finalizeMigration(profile, directory, protection) {
  if (path.resolve(directory) !== path.resolve(profile, "studio-secure-v1")) throw new Error("Unexpected protected session path.");
  return serialize(directory, async () => {
    const { records } = await getRollback(directory, protection);
    let preserved = 0;
    for (const { relative, bytes, hash } of records) {
      if (!rollbackPath(relative) || digest(Buffer.from(bytes, "base64")) !== hash) {
        throw new Error("Protected rollback could not be verified.");
      }
    }
    for (const { relative, hash } of records) {
      const file = path.join(profile, relative);
      if (relative === "studio-session.sqlite" && await hasSqliteSidecars(profile)) { preserved++; continue; }
      let current;
      try { current = await readRegular(file); }
      catch (error) {
        if (error.code !== "ENOENT") preserved++;
        continue;
      }
      if (digest(current) !== hash) { preserved++; continue; }
      const realParent = await fs.realpath(path.dirname(file)).catch(() => null);
      if (realParent !== path.join(await fs.realpath(profile), path.dirname(relative))) { preserved++; continue; }
      await fs.unlink(file);
      await syncDirectory(path.dirname(file));
    }
    return preserved ? preserved + " changed or unreadable legacy file(s) were preserved." : "";
  });
}

async function hasSqliteSidecars(profile) {
  for (const suffix of ["-wal", "-shm", "-journal"]) {
    try { await fs.lstat(path.join(profile, "studio-session.sqlite" + suffix)); return true; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return false;
}

async function prepareSessionProfile(profile, protection) {
  const target = path.join(profile, "studio-secure-v1");
  return serialize(target, async () => {
    const existing = await fs.lstat(target).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      if (!existing.isDirectory()) throw new Error("Invalid protected session profile path.");
      await verifyMarker(target, protection);
      return target;
    }

    const marker = protection.seal(markerPurpose, markerText);
    if (typeof marker !== "string" || !marker.startsWith("H1:") || protection.open(markerPurpose, marker) !== markerText) {
      throw new Error("Protected storage is unavailable.");
    }
    const { value: legacyMetadata, source } = await readLegacyMetadata(profile, protection);
    const { drafts, skipped } = await createSession(profile).journalLoad(true);
    const records = [];
    const addBackup = (relative, data) => {
      records.push({ relative, bytes: data.toString("base64"), hash: digest(data) });
    };
    if (legacyMetadata !== null && (source !== "studio-session.sqlite" || !await hasSqliteSidecars(profile))) {
      const data = await readRegular(path.join(profile, source));
      const check = await readLegacyMetadata(profile, protection);
      const same = await readRegular(path.join(profile, source));
      if (check.source === source && isDeepStrictEqual(check.value, legacyMetadata) && same.equals(data)) addBackup(source, data);
    }
    for (const draft of drafts) {
      const relative = "studio-journal/" + draft.id + ".json";
      const data = await readRegular(path.join(profile, relative));
      let original;
      try { original = JSON.parse(data.toString("utf8")); }
      catch { continue; }
      if (isDeepStrictEqual(original, draft)) addBackup(relative, data);
    }

    const staged = await fs.mkdtemp(path.join(profile, ".studio-secure-stage-"));
    try {
      const privateStore = require('./private-records.cjs').privateRecords(staged, protection);
      for (const [legacy, key] of [['studio-recent.json','recent'],['last-vault.json','last-vault']]) {
        let bytes;
        try { bytes = await readRegular(path.join(profile,legacy)); }
        catch (error) { if (error.code !== 'ENOENT') skipped.push(legacy); continue; }
        let value;
        try { value = JSON.parse(bytes.toString('utf8')); }
        catch { skipped.push(legacy); continue; }
        if (key === 'recent' ? !Array.isArray(value) || value.some(item=>typeof item !== 'string') : typeof value !== 'string') {
          skipped.push(legacy);
          continue;
        }
        const text = JSON.stringify(value);
        await privateStore.store(key,text);
        if (await privateStore.load(key) !== text) throw new Error('Could not verify protected paths.');
        addBackup(legacy,bytes);
      }
      const session = createSession(staged, protection);
      if (legacyMetadata !== null) await session.sessionSave(legacyMetadata);
      for (const draft of drafts) await session.journal(draft);
      const reopened = createSession(staged, protection);
      const verified = await reopened.journalLoad(true);
      if (!isDeepStrictEqual(await reopened.sessionLoad(), legacyMetadata) ||
          !isDeepStrictEqual(verified, { drafts, skipped: [] })) {
        throw new Error("Protected session migration could not be verified.");
      }
      const rollback = JSON.stringify({ records, skipped: skipped.length });
      const sealedRollback = protection.seal(rollbackPurpose, rollback);
      if (typeof sealedRollback !== "string" || !sealedRollback.startsWith("H1:") ||
          protection.open(rollbackPurpose, sealedRollback) !== rollback) throw new Error("Protected rollback could not be verified.");
      await atomicWrite(path.join(staged, "rollback"), sealedRollback);
      const file = await fs.open(path.join(staged, "ready"), "wx", 0o600);
      try {
        await file.writeFile(marker);
        await file.sync();
      } finally { await file.close(); }
      await syncDirectory(staged);
      await fs.rename(staged, target);
      await syncDirectory(profile);
      return target;
    } finally {
      await fs.rm(staged, { recursive: true, force: true });
    }
  });
}

module.exports = { prepareSessionProfile, migrationWarnings, finalizeMigration, restoreLegacyCopy };
