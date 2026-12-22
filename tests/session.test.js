import { test, expect } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sessionModule from '../electron/session.cjs';

test('migrates metadata once and stores subsequent sessions in SQLite independently of draft journals', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-session-'));
  try {
    const legacyPath = path.join(profile, 'studio-session.json');
    const legacy = { docs: [{ id: 'draft', name: 'Untitled.md' }], notes: [{ text: 'Legacy note' }] };
    await fs.writeFile(legacyPath, JSON.stringify(legacy));
    const session = sessionModule.createSession(profile);
    expect(await session.sessionLoad()).toEqual(legacy);

    const journal = { id: 'draft', revision: 1, text: 'Unsaved draft' };
    expect(await session.journal(journal)).toEqual({ id: 'draft', revision: 1 });
    const next = {
      ...legacy,
      notes: [{ text: 'Current note' }],
      checkpoints: { draft: [{ revision: 1, text: 'Checkpoint' }] },
      preferences: { '': { navigation: false, copilot: true } }
    };
    await session.sessionSave(next);
    await fs.writeFile(legacyPath, JSON.stringify({ notes: [] }));

    const database = new DatabaseSync(path.join(profile, 'studio-session.sqlite'), { readOnly: true });
    try {
      const row = database.prepare('SELECT payload FROM workspace_session WHERE id = 1').get();
      expect(JSON.parse(row.payload)).toEqual(next);
    } finally {
      database.close();
    }
    const restarted = sessionModule.createSession(profile);
    expect(await restarted.sessionLoad()).toEqual(next);
    expect(await restarted.journalLoad()).toEqual([journal]);
    await restarted.journalRemove('draft', 1);
    expect(await restarted.journalLoad()).toEqual([]);
    expect(await restarted.sessionLoad()).toEqual(next);
  } finally {
    await fs.rm(profile, { recursive: true, force: true });
  }
});

test('isolates malformed recovery journals and retains healthy drafts when session metadata fails', async () => {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-recovery-'));
  try {
    const session = sessionModule.createSession(profile);
    const healthy = {id:'healthy', revision:2, text:'Still recoverable'};
    await session.journal(healthy);
    const journalDir = path.join(profile, 'studio-journal');
    await fs.writeFile(path.join(journalDir, 'broken.json'), '{"id":');
    await fs.writeFile(path.join(journalDir, 'wrong.json'), '{"id":"other","revision":2,"text":"wrong filename"}');
    const legacy = path.join(profile, 'studio-session.json');
    await fs.writeFile(legacy, '{');
    await expect(session.sessionLoad()).rejects.toThrow();
    await expect(session.sessionSave({docs:[]})).rejects.toThrow();
    expect(await fs.readFile(legacy, 'utf8')).toBe('{');
    expect(await session.journalLoad()).toEqual([healthy]);
    expect(await session.journalLoad(true)).toEqual({drafts:[healthy],skipped:['broken.json','wrong.json']});
    expect(await fs.readFile(path.join(journalDir, 'broken.json'), 'utf8')).toBe('{"id":');
  } finally {
    await fs.rm(profile, {recursive:true,force:true});
  }
});
