const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { atomicWrite, serialize, syncDirectory, encode } = require('./files.cjs');

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return fallback;
    throw error;
  }
}

function validateSession(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ('docs' in value && (!Array.isArray(value.docs) || value.docs.some(doc => !doc || typeof doc !== 'object' || typeof doc.id !== 'string'))) || ('notes' in value && !Array.isArray(value.notes)) ||
      ['preferences', 'checkpoints'].some(key => key in value && (!value[key] || typeof value[key] !== 'object' || Array.isArray(value[key])))) {
    throw new Error('Session metadata is unreadable.');
  }
  return value;
}

function createSession(profile, protection) {
  const seal = (purpose, text) => {
    const sealed = protection.seal(purpose, text);
    if (typeof sealed !== 'string' || !sealed.startsWith('H1:') || protection.open(purpose, sealed) !== text) {
      throw new Error('Protected storage could not be verified.');
    }
    return sealed;
  };
  const decode = (purpose, payload) => {
    if (!payload.startsWith('H1:')) return JSON.parse(payload);
    if (!protection) throw new Error('Protected storage is unavailable.');
    return JSON.parse(protection.open(purpose, payload));
  };
  const sessionPurpose = 'session';
  const encodeSession = value => {
    const text = JSON.stringify(validateSession(value));
    return protection ? seal(sessionPurpose, text) : text;
  };
  const index = path.join(profile, 'studio-session.sqlite');
  const legacyIndex = path.join(profile, 'studio-session.json');
  const readSession = 'SELECT payload FROM workspace_session WHERE id = 1';
  const writeSession = `INSERT INTO workspace_session (id, payload) VALUES (1, ?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`;

  function withSession(operation) {
    return serialize(index, async () => {
      const file = await fs.open(index, 'a', 0o600);
      await file.close();
      const database = new DatabaseSync(index);
      try {
        database.exec(`PRAGMA synchronous = FULL;
          PRAGMA secure_delete = ON;
          CREATE TABLE IF NOT EXISTS workspace_session (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            payload TEXT NOT NULL
          ) STRICT;`);
        const row = database.prepare(readSession).get();
        if (row) {
          const value = validateSession(decode(sessionPurpose, row.payload));
          if (protection && !row.payload.startsWith('H1:')) {
            database.prepare(writeSession).run(encodeSession(value));
          }
          return operation(database, value);
        }

        const legacy = await readJson(legacyIndex, null);
        if (legacy !== null) database.prepare(writeSession).run(encodeSession(legacy));
        return operation(database, legacy);
      } finally {
        database.close();
      }
    });
  }
  const journalDirectory = path.join(profile, 'studio-journal');

  function journalPath(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('Invalid document identifier.');
    return path.join(journalDirectory, id + '.json');
  }

  const journalPurpose = id => 'journal:' + id;

  function validateDraft(draft, id) {
    if (!draft || draft.id !== id || !Number.isSafeInteger(draft.revision) || draft.revision < 0 || typeof draft.text !== 'string') {
      throw new Error('Invalid recovery snapshot.');
    }
    return draft;
  }

  const frameDigest = frames => createHash('sha256').update(frames.join('\n')).digest('hex');

  async function readJournal(file, id) {
    let raw;
    try { raw = await fs.readFile(file, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return { draft: null, frames: [] };
      throw error;
    }
    if (!raw.startsWith('J1\n')) return { draft: validateDraft(decode(journalPurpose(id), raw), id), frames: [] };

    const [manifest, ...frames] = raw.slice(3).split('\n');
    const purpose = journalPurpose(id);
    if (!frames.length || !manifest.startsWith('H1:') ||
        decode(purpose + ':manifest', manifest) !== frameDigest(frames)) {
      throw new Error('Invalid recovery manifest.');
    }
    if (frames.length > 16 || frames.some(frame => !frame.startsWith('H1:'))) {
      throw new Error('Invalid recovery journal.');
    }
    let draft = validateDraft(decode(purpose + ':0', frames[0]), id);
    for (let index = 1; index < frames.length; index++) {
      const { revision, from, to, insert, metadata } = decode(purpose + ':' + index, frames[index]);
      if (revision !== draft.revision || !Number.isSafeInteger(from) || !Number.isSafeInteger(to) ||
          from < 0 || to < from || to > draft.text.length || typeof insert !== 'string' ||
          !metadata || metadata.revision < revision) throw new Error('Invalid recovery delta.');
      draft = validateDraft({ ...metadata, text: draft.text.slice(0, from) + insert + draft.text.slice(to) }, id);
    }
    return { draft, frames };
  }

  function encodeJournal(doc, previous) {
    const purpose = journalPurpose(doc.id);
    const pack = frames => ['J1', seal(purpose + ':manifest', JSON.stringify(frameDigest(frames))), ...frames].join('\n');
    const checkpoint = () => pack([seal(purpose + ':0', JSON.stringify(doc))]);
    if (!previous.frames.length || previous.frames.length >= 16) return checkpoint();
    const before = previous.draft.text;
    const after = doc.text;
    let from = 0;
    while (from < before.length && from < after.length && before[from] === after[from]) from++;
    let to = before.length, end = after.length;
    while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end--; }
    const { text, ...metadata } = doc;
    const delta = JSON.stringify({ revision: previous.draft.revision, from, to, insert: text.slice(from, end), metadata });
    if (delta.length >= text.length) return checkpoint();
    return pack([...previous.frames, seal(purpose + ':' + previous.frames.length, delta)]);
  }

  return {
    sessionLoad: () => withSession((_database, session) => session),
    sessionSave: (session, authorize) => withSession(database => {
      const payload = encodeSession(session);
      // No event-loop turn between the grant check and the durable commit.
      authorize?.();
      database.prepare(writeSession).run(payload);
    }),
    async journal(doc) {
      const file = journalPath(doc.id);
      if (!Number.isSafeInteger(doc.revision) || doc.revision < 0) throw new Error('Invalid recovery revision.');
      return serialize(file, async () => {
        validateDraft(doc, doc.id);
        const previous = await readJournal(file, doc.id);
        if (previous.draft && previous.draft.revision > doc.revision) return { id: doc.id, revision: previous.draft.revision };
        await fs.mkdir(journalDirectory, { recursive: true, mode: 0o700 });
        await syncDirectory(profile);
        await atomicWrite(file, protection ? encodeJournal(doc, previous) : JSON.stringify(doc));
        return { id: doc.id, revision: doc.revision };
      });
    },
    async journalRemove(id, revision) {
      const file = journalPath(id);
      await serialize(file, async () => {
        const { draft: previous } = await readJournal(file, id);
        if (!previous || (revision !== undefined && previous.revision > revision)) return;
        await fs.unlink(file);
        await syncDirectory(journalDirectory);
      });
    },
    async journalLoad(report = false, options) {
      const names = await fs.readdir(journalDirectory).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const files = names.filter(name => name.endsWith('.json')).sort();
      const results = await Promise.allSettled(files.map(async name => {
        const id = name.slice(0, -5);
        const file = journalPath(id);
        const { draft } = await serialize(file, async () => {
          const current = await readJournal(file, id);
          if (protection && current.draft && !current.frames.length) {
            await atomicWrite(file, encodeJournal(current.draft, current));
          }
          return current;
        });
        if (!draft) throw new Error('Invalid recovery snapshot.');
        return draft;
      }));
      const drafts = [], skipped = [];
      for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') drafts.push(result.value);
        else skipped.push(files[index]);
      }
      if (report && options?.intendedHashes === true) {
        // Derive the intended save bytes from authenticated recovery content at
        // startup. Keep hashing out of the typing and journal-write paths, and
        // preserve drafts even when their original encoding cannot represent edits.
        const intendedHashes = Object.fromEntries(drafts.flatMap(draft => {
          if (!draft.path || !draft.token || !draft.encoding) return [];
          try {
            return [[draft.id, createHash('sha256').update(encode(draft.text, draft.encoding)).digest('hex')]];
          } catch { return []; }
        }));
        return {drafts, skipped, intendedHashes};
      }
      return report ? {drafts, skipped} : drafts;
    },
  };
}

module.exports = { createSession, readJson };
