import { expect, test } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import migration from '../electron/migrate-profile.cjs';
import sessionModule from '../electron/session.cjs';
import fixture from './save-interruption-fixtures.cjs';

const { protectionFor } = fixture;

test('rollback restores historical A and B separately while the current A edit, B deletion and C creation survive', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-upgrade-downgrade-57-')));
  try {
    const profile = path.join(root, 'profile');
    await fs.mkdir(profile);
    const protection = protectionFor();
    const legacy = sessionModule.createSession(profile);
    const firstA = { id: 'A', text: 'SYNTHETIC_FIRST_A_57', revision: 3 };
    const firstB = { id: 'B', text: 'SYNTHETIC_FIRST_B_57', revision: 6 };
    const firstMetadata = { docs: [{ id: 'A', name: 'A.md' }, { id: 'B', name: 'B.md' }], activeId: 'B', notes: [] };
    await legacy.sessionSave(firstMetadata);
    for (const item of [firstA, firstB]) await legacy.journal(item);
    const historicalPaths = ['studio-session.sqlite', 'studio-journal/A.json', 'studio-journal/B.json'];
    const historicalBytes = await Promise.all(historicalPaths.map(relative => fs.readFile(path.join(profile, relative))));

    const directory = await migration.prepareSessionProfile(profile, protection);
    expect(directory).toBe(path.join(profile, 'studio-secure-v1'));
    expect(await Promise.all(historicalPaths.map(relative => fs.readFile(path.join(profile, relative))))).toEqual(historicalBytes);
    const firstCurrent = sessionModule.createSession(directory, protection);
    expect(await firstCurrent.sessionLoad()).toEqual(firstMetadata);
    expect(await firstCurrent.journalLoad(true)).toEqual({ drafts: [firstA, firstB], skipped: [] });
    expect(await migration.finalizeMigration(profile, directory, protection)).toBe('');
    for (const relative of historicalPaths) await expect(fs.stat(path.join(profile, relative))).rejects.toMatchObject({ code: 'ENOENT' });

    // Work in the upgraded profile after finalization: edit A, discard B and
    // create C. The rollback snapshot must remain historical and must never be
    // merged implicitly into this newer state.
    const editedA = { ...firstA, text: 'SYNTHETIC_EDITED_A_57', revision: 4 };
    const newC = { id: 'C', text: 'SYNTHETIC_NEW_C_57', revision: 1 };
    const newMetadata = { docs: [{ id: 'A', name: 'A edited.md' }, { id: 'C', name: 'C.md' }], activeId: 'C', notes: [] };
    const rollback = path.join(directory, 'rollback');
    const sealedRollback = await fs.readFile(rollback);
    expect(await firstCurrent.journal(editedA)).toEqual({ id: 'A', revision: 4 });
    await firstCurrent.journalRemove('B', firstB.revision);
    expect(await firstCurrent.journal(newC)).toEqual({ id: 'C', revision: 1 });
    await firstCurrent.sessionSave(newMetadata);
    const currentPaths = ['ready', 'rollback', 'studio-session.sqlite', 'studio-journal/A.json', 'studio-journal/C.json'];
    const currentBytes = await Promise.all(currentPaths.map(relative => fs.readFile(path.join(directory, relative))));
    for (const bytes of currentBytes) for (const marker of [firstA.text, firstB.text, editedA.text, newC.text]) expect(bytes.includes(marker)).toBe(false);
    expect(await fs.readFile(rollback)).toEqual(sealedRollback);
    await expect(fs.stat(path.join(directory, 'studio-journal/B.json'))).rejects.toMatchObject({ code: 'ENOENT' });

    const verifyCurrent = async () => {
      // Re-entering through the production migration entry point (including a
      // later downgrade using the same protected format) must select the ready
      // current profile and avoid re-importing legacy journals.
      expect(await migration.prepareSessionProfile(profile, protection)).toBe(directory);
      const current = sessionModule.createSession(directory, protection);
      expect(await current.sessionLoad()).toEqual(newMetadata);
      expect(await current.journalLoad(true)).toEqual({ drafts: [editedA, newC], skipped: [] });
      expect((await fs.readdir(path.join(directory, 'studio-journal'))).sort()).toEqual(['A.json', 'C.json']);
      expect(await Promise.all(currentPaths.map(relative => fs.readFile(path.join(directory, relative))))).toEqual(currentBytes);
    };
    await verifyCurrent();

    // Restore to a distinct disposable directory, and read it with the real
    // unprotected legacy reader. This copy intentionally carries historical B.
    const { restored, skipped } = await migration.restoreLegacyCopy(directory, protection, root);
    expect(skipped).toBe(0);
    expect(restored).not.toBe(profile);
    expect(restored).not.toBe(directory);
    expect(path.dirname(restored)).toBe(root);
    expect(await Promise.all(historicalPaths.map(relative => fs.readFile(path.join(restored, relative))))).toEqual(historicalBytes);
    const previous = sessionModule.createSession(restored);
    expect(await previous.sessionLoad()).toEqual(firstMetadata);
    expect(await previous.journalLoad(true)).toEqual({ drafts: [firstA, firstB], skipped: [] });
    // A user choosing to work in that historical copy must not write through to
    // the current profile, or resurrect the discarded current B.
    const historicalEdit = { ...firstB, revision: 7, text: 'Synthetic historical-copy edit to B' };
    await previous.journal(historicalEdit);
    expect(await sessionModule.createSession(restored).journalLoad()).toEqual([firstA, historicalEdit]);
    await verifyCurrent();
    await verifyCurrent();
    for (const relative of historicalPaths) await expect(fs.stat(path.join(profile, relative))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await fs.rm(root, { force: true, recursive: true });
  }
});
