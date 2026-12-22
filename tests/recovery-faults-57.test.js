// @vitest-environment jsdom
import { expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sessionModule from '../electron/session.cjs';
import files from '../electron/files.cjs';
import fixture from './save-interruption-fixtures.cjs';
import { createRecovery, restoreSession } from '../src/recovery';
import { makeDocument } from '../src/shell-types';

const { protectionFor, storageError, digest } = fixture;

test('reconciliation derives byte hashes from readable named drafts, retaining drafts that cannot be saved in their original encoding', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-journal-hash-57-')));
  try {
    const profile = path.join(root, 'profile');
    await fs.mkdir(profile);
    const native = sessionModule.createSession(profile, protectionFor());
    const docs = [];
    for (const [id, text] of [['representable', 'Café €'], ['unrepresentable', 'Café 🙂']]) {
      const source = path.join(root, id + '.md');
      await fs.writeFile(source, files.encode('Café', 'windows1252'));
      const item = { ...makeDocument(await files.read(source, 'windows1252')), id, revision: 1, text, status: 'Unsaved' };
      await native.journal(item);
      docs.push(item);
    }
    const journalPaths = docs.map(doc => path.join(profile, 'studio-journal', doc.id + '.json'));
    const before = await Promise.all(journalPaths.map(file => fs.readFile(file)));
    expect(await native.journalLoad(true, { intendedHashes: true })).toEqual({
      drafts: docs, skipped: [], intendedHashes: { representable: digest(files.encode(docs[0].text, 'windows1252')) },
    });
    expect(await native.journalLoad(true)).toEqual({ drafts: docs, skipped: [] });
    expect(await Promise.all(journalPaths.map(file => fs.readFile(file)))).toEqual(before);
  } finally {
    await fs.rm(root, { force: true, recursive: true });
  }
});

test.each(['ENOSPC', 'EIO'])('encrypted journal %s preserves acknowledged revision, pauses recovery and retries', async code => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-journal-fault-57-')));
  const open = fs.open;
  let recovery;
  try {
    const profile = path.join(root, 'profile');
    const directory = path.join(profile, 'studio-journal');
    const target = path.join(root, 'document.md');
    const file = path.join(directory, 'target.json');
    const siblingFile = path.join(directory, 'sibling.json');
    await fs.mkdir(profile);
    await fs.writeFile(target, '# Synthetic source\n');
    const key = protectionFor();
    const fresh = () => ({ ...sessionModule.createSession(profile, key), read: files.read });
    const native = fresh();
    const item = { ...makeDocument(await files.read(target)), id: 'target', revision: 1, status: 'Unsaved',
      text: 'PRIVATE_SYNTHETIC_RECOVERY_57\n'.repeat(64) };
    const sibling = { ...makeDocument(), id: 'sibling', revision: 1, text: 'Sibling protected draft', status: 'Unsaved' };
    const state = { docs: [item, sibling], activeId: 'target', folder: '', notes: [], preferences: {}, checkpoints: {} };
    await native.sessionSave({ ...state, docs: state.docs.map(doc => ({ ...doc, text: '', saved: '' })) });
    const previous = structuredClone(item);
    for (const doc of state.docs) expect(await native.journal(doc)).toEqual({ id: doc.id, revision: doc.revision });
    const sealed = await fs.readFile(file);
    const sealedSibling = await fs.readFile(siblingFile);
    expect(sealed.toString()).toMatch(/^J1\nH1:/);
    expect(sealed.toString()).not.toContain(previous.text);
    const errors = [];
    recovery = createRecovery(native, () => state, () => true, new Set(), structuredClone, error => errors.push(error));
    item.text += 'Second revision canary';
    item.revision++;

    // Scope one fault to the first temporary journal handle in this disposable
    // directory. ENOSPC writes a genuine partial frame. EIO occurs before
    // fsync after the full frame was written. The real atomic writer must clean it.
    let attempted = 0, written = 0, expected = 0;
    fs.open = async (name, ...args) => {
      const handle = await open(name, ...args);
      if (attempted || path.dirname(name) !== directory || !path.basename(name).startsWith('.hearth-')) return handle;
      attempted++;
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async bytes => {
        expected = Buffer.byteLength(bytes);
        if (code === 'ENOSPC') {
          await write(bytes.slice(0, Math.floor(bytes.length / 2)));
          written = (await handle.stat()).size;
          throw storageError(code);
        }
        await write(bytes);
        written = (await handle.stat()).size;
      };
      if (code === 'EIO') handle.sync = async () => { throw storageError(code); };
      return handle;
    };
    expect(await recovery.recover(item.id)).toBe(false);
    await recovery.queueRecoveryOperation(item.id, async () => {});
    fs.open = open;
    expect(attempted).toBe(1);
    expect(written).toBeGreaterThan(0);
    if (code === 'ENOSPC') expect(written).toBeLessThan(expected);
    else expect(written).toBe(expected);
    expect(errors).toHaveLength(1);
    expect(errors[0].code).toBe(code);
    expect(item.status).toBe('Recovery paused');
    expect(await fs.readFile(file)).toEqual(sealed);
    expect(await fs.readFile(siblingFile)).toEqual(sealedSibling);
    expect((await fs.readdir(directory)).sort()).toEqual(['sibling.json', 'target.json']);

    // An independent journal progresses while the affected draft remains paused.
    sibling.text += ' newer';
    sibling.revision++;
    expect(await recovery.recover(sibling.id)).toBe(true);
    expect(item.status).toBe('Recovery paused');
    const independent = await fs.readFile(siblingFile);
    expect(independent).not.toEqual(sealedSibling);
    for (let cycle = 0; cycle < 2; cycle++) {
      const result = await restoreSession(fresh(), new Map(), error => { throw error; });
      expect(result.recoveryWarning).toBe('');
      expect(result.restored.find(doc => doc.id === 'target')).toMatchObject({ text: previous.text, revision: 1, status: 'Recovered', path: target, token: previous.token });
      expect(result.restored.find(doc => doc.id === 'sibling')).toMatchObject({ text: sibling.text, revision: 2, status: 'Recovered' });
      expect(await fs.readFile(file)).toEqual(sealed);
      expect(await fs.readFile(siblingFile)).toEqual(independent);
      expect(await fs.readFile(target, 'utf8')).toBe('# Synthetic source\n');
    }

    // An explicit healthy retry may initially return false while paused. Wait
    // for its real serialized write, then require the recovered state and warning.
    await recovery.recover(item.id);
    await recovery.queueRecoveryOperation(item.id, async () => {});
    expect(item.status).toBe('Unsaved');
    expect(errors).toHaveLength(1);
    const retried = await fs.readFile(file);
    expect(retried).not.toEqual(sealed);
    expect(retried.toString()).not.toContain('Second revision canary');
    expect(retried.toString()).not.toContain('PRIVATE_SYNTHETIC_RECOVERY_57');
    for (let cycle = 0; cycle < 2; cycle++) {
      const reopened = await restoreSession(fresh(), new Map(), error => { throw error; });
      expect(reopened.recoveryWarning).toBe('');
      expect(reopened.restored.find(doc => doc.id === 'target')).toMatchObject({ text: item.text, revision: 2, path: target, token: item.token, status: 'Recovered' });
      expect(reopened.restored.find(doc => doc.id === 'sibling')).toMatchObject({ text: sibling.text, revision: 2 });
      expect(await fs.readFile(siblingFile)).toEqual(independent);
      expect(await fs.readFile(file)).toEqual(retried);
    }
  } finally {
    fs.open = open;
    recovery?.forgetRecovery('target');
    recovery?.forgetRecovery('sibling');
    await fs.rm(root, { recursive: true, force: true });
  }
});
