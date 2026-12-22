import { afterEach, expect, test } from "vitest";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import migration from "../electron/migrate-profile.cjs";
import sessionModule from "../electron/session.cjs";

const directories = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await fs.rm(directory, { recursive: true, force: true });
});
async function setup() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "hearth-profile-migration-"));
  directories.push(profile);
  const key = randomBytes(32);
  const protection = {
    seal(purpose, text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(purpose));
      const bytes = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return "H1:" + Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64");
    },
    open(purpose, sealed) {
      const bytes = Buffer.from(sealed.slice(3), "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAAD(Buffer.from(purpose));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8");
    },
  };
  return { profile, protection, legacy: sessionModule.createSession(profile) };
}

test("migrates verified records without changing legacy files and later opens newer protected state", async () => {
  const { profile, protection, legacy } = await setup();
  const canary = "OLD_CANARY_2704";
  const draft = { id: "draft", revision: 4, text: canary };
  const metadata = { docs: [{ id: "draft", name: canary }] };
  await legacy.sessionSave(metadata);
  await legacy.journal(draft);
  const legacySqlite = path.join(profile, "studio-session.sqlite");
  const legacyJournal = path.join(profile, "studio-journal/draft.json");
  const oldBytes = await Promise.all([fs.readFile(legacySqlite), fs.readFile(legacyJournal)]);
  const secure = await migration.prepareSessionProfile(profile, protection);
  expect(secure).toBe(path.join(profile, "studio-secure-v1"));
  expect(await Promise.all([fs.readFile(legacySqlite), fs.readFile(legacyJournal)])).toEqual(oldBytes);
  for (const file of ["ready", "rollback", "studio-session.sqlite", "studio-journal/draft.json"]) {
    expect((await fs.readFile(path.join(secure, file))).includes(canary)).toBe(false);
  }
  const current = sessionModule.createSession(secure, protection);
  expect(await current.sessionLoad()).toEqual(metadata);
  expect(await current.journalLoad()).toEqual([draft]);
  await current.journal({ ...draft, revision: 5, text: "new edit" });
  await expect(migration.prepareSessionProfile(profile, protection)).resolves.toBe(secure);
  expect(await current.journalLoad()).toEqual([{ ...draft, revision: 5, text: "new edit" }]);
  const wrongKey = { ...protection, open() { throw Error("Locked"); } };
  await expect(migration.prepareSessionProfile(profile, wrongKey)).rejects.toThrow("Locked");
  expect(await current.journalLoad()).toEqual([{ ...draft, revision: 5, text: "new edit" }]);
  await fs.writeFile(legacyJournal, "changed after prepare");
  await expect(migration.finalizeMigration(profile, secure, protection)).resolves.toMatch(/1 changed/);
  await expect(fs.stat(legacySqlite)).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(legacyJournal, "utf8")).toBe("changed after prepare");
  expect(await current.journalLoad()).toEqual([{ ...draft, revision: 5, text: "new edit" }]);
});

test("does not publish partially staged records and safely retries", async () => {
  const { profile, protection, legacy } = await setup();
  await legacy.sessionSave({ notes: [] });
  const draft = { id: "draft", revision: 1, text: "keep me" };
  await legacy.journal(draft);
  const failing = { ...protection, seal(purpose, text) {
    if (purpose.startsWith("journal:")) throw Error("Staging interrupted");
    return protection.seal(purpose, text);
  } };
  await expect(migration.prepareSessionProfile(profile, failing)).rejects.toThrow("Staging interrupted");
  expect(await fs.readdir(profile)).not.toContain("studio-secure-v1");
  expect(await legacy.journalLoad()).toEqual([draft]);
  const secure = await migration.prepareSessionProfile(profile, protection);
  expect(await sessionModule.createSession(secure, protection).journalLoad()).toEqual([draft]);
});

test("preserves a damaged source draft while migrating a healthy one", async () => {
  const { profile, protection, legacy } = await setup();
  await legacy.journal({ id: "draft", revision: 1, text: "healthy" });
  const broken = path.join(profile, "studio-journal/broken.json");
  await fs.writeFile(broken, "{");
  const secure = await migration.prepareSessionProfile(profile, protection);
  await expect(migration.migrationWarnings(secure, protection)).resolves.toMatch(/1 legacy recovery record/);
  await expect(sessionModule.createSession(secure, protection).journalLoad()).resolves.toEqual([{ id: "draft", revision: 1, text: "healthy" }]);
  await migration.finalizeMigration(profile, secure, protection);
  expect(await fs.readFile(broken, "utf8")).toBe("{");
  await expect(fs.stat(path.join(profile, "studio-journal/draft.json"))).rejects.toMatchObject({ code: "ENOENT" });
});

test('protects previous paths, verifies encrypted rollback and restores a separate compatible copy', async () => {
  const {profile,protection,legacy} = await setup();
  const marker = 'SYNTHETIC_PATH_013';
  const previous = {id:'draft',text:'Earlier draft',revision:1};
  await legacy.sessionSave({docs:[{id:'draft', name:'First.md'}]});
  await legacy.journal(previous);
  const paths = [['studio-recent.json',[marker]],['last-vault.json',marker]];
  for (const [file,value] of paths) await fs.writeFile(path.join(profile,file),JSON.stringify(value));
  const directory = await migration.prepareSessionProfile(profile,protection);
  const current = sessionModule.createSession(directory,protection);
  await current.journal({...previous,revision:2,text:'Newer draft'});
  for (const file of ['rollback','recent.sealed','last-vault.sealed'])
    expect((await fs.readFile(path.join(directory,file))).includes(marker)).toBe(false);
  await migration.finalizeMigration(profile,directory,protection);
  for (const [file] of paths) await expect(fs.stat(path.join(profile,file))).rejects.toMatchObject({code:'ENOENT'});
  const {restored,skipped} = await migration.restoreLegacyCopy(directory,protection,profile);
  expect(skipped).toBe(0);
  for(const [file,value] of paths) expect(JSON.parse(await fs.readFile(path.join(restored,file),'utf8'))).toEqual(value);
  const older = sessionModule.createSession(restored);
  expect(await older.sessionLoad()).toEqual({docs:[{id:'draft',name:'First.md'}]});
  expect(await older.journalLoad()).toEqual([previous]);
  expect((await current.journalLoad())[0].text).toBe('Newer draft');
});
