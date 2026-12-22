import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import files from '../electron/files.cjs';
import session from '../electron/session.cjs';

let folder;
beforeEach(async () => { folder = await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-test-')); });
afterEach(async () => { await fs.rm(folder, { recursive: true, force: true }); });

describe('native files', () => {
  it.each(['utf8', 'utf8-bom', 'utf16le', 'utf16be', 'windows1252'])('round-trips %s and mixed line endings', async encoding => {
    const text = 'Café\r\n<!-- keep -->\n| One | Two |\r';
    const file = path.join(folder, 'mixed.md');
    const bytes = files.encode(text, encoding);
    await fs.writeFile(file, bytes, { mode: 0o640 });
    const snapshot = await files.read(file, encoding === 'windows1252' ? encoding : undefined);
    expect(snapshot).toMatchObject({ text, encoding });
    const saved = await files.save({ ...snapshot, id: 'doc', revision: 3 });
    expect(saved).toMatchObject({ id: 'doc', revision: 3, token: snapshot.token });
    expect(await fs.readFile(file)).toEqual(bytes);
    const edited = text.replace('Two', 'New');
    await files.save({ ...snapshot, id: 'doc', revision: 4, text: edited });
    expect(await fs.readFile(file)).toEqual(files.encode(edited, encoding));
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
  });

  it('preserves the original on conflict, conversion failure and collision', async () => {
    const file = path.join(folder, 'text.txt');
    await fs.writeFile(file, files.encode('Café', 'windows1252'));
    const snapshot = await files.read(file, 'windows1252');
    await expect(files.save({ ...snapshot, text: '☃' })).rejects.toThrow(/ENCODING/);
    expect(await fs.readFile(file)).toEqual(files.encode('Café', 'windows1252'));
    await fs.writeFile(file, 'External edit');
    await expect(files.save({ ...snapshot, text: 'Draft' })).rejects.toThrow(/CONFLICT/);
    await expect(files.save({ ...snapshot, text: 'Draft', as: true })).rejects.toThrow(/COLLISION/);
    expect(await fs.readFile(file, 'utf8')).toBe('External edit');
  });

  it('requires an unchanged destination token for Save As replacement', async () => {
    const file = path.join(folder, 'destination.md');
    await fs.writeFile(file, 'original');
    const request = { as: true, path: file, text: 'replacement', id: 'named', revision: 2 };
    const original = await files.inspect(file);
    await expect(files.save(request)).rejects.toThrow(/COLLISION/);
    await fs.writeFile(file, 'updated');
    await expect(files.save(request, { destinationToken: original.token })).rejects.toThrow(/CONFLICT/);
    expect(await fs.readFile(file, 'utf8')).toBe('updated');
    const current = await files.inspect(file);
    await expect(files.save(request, { destinationToken: current.token })).resolves.toMatchObject({ text: request.text, revision: 2 });
  });

  it('preserves the original and cleans its temporary file when replacement is rejected', async () => {
    const file = path.join(folder, 'original.md');
    await fs.writeFile(file, 'disk');
    await expect(files.atomicWrite(file, 'draft', {
      verify: () => Promise.reject(new Error('replacement rejected')),
    })).rejects.toThrow('replacement rejected');
    expect(await fs.readFile(file, 'utf8')).toBe('disk');
    expect(await fs.readdir(folder)).toEqual(['original.md']);
  });

  it('copies and moves only to an unoccupied destination', async () => {
    const file = path.join(folder, 'original.md');
    const copy = path.join(folder, 'copy.md');
    const moved = path.join(folder, 'moved.md');
    await fs.writeFile(file, 'disk');
    const snapshot = await files.read(file);
    await files.relocate(file, copy, snapshot.token, false);
    await expect(files.relocate(file, copy, snapshot.token, true)).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await fs.readFile(file, 'utf8')).toBe('disk');
    await files.relocate(file, moved, snapshot.token, true);
    await expect(fs.stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await files.read(moved)).text).toBe('disk');
  });

  it('rejects changed same-file writes after the first saves', async () => {
    const file = path.join(folder, 'serialize.md');
    await fs.writeFile(file, 'Original');
    const snapshot = await files.read(file);
    const results = await Promise.allSettled(['First', 'Second'].map((text, revision) => files.save({ ...snapshot, text, revision })));
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(['First', 'Second']).toContain(await fs.readFile(file, 'utf8'));
  });

  it('persists an acknowledged 10 MiB draft independently of the session index', async () => {
    let store = session.createSession(folder);
    const draft = { id: 'draft', revision: 2, text: 'x'.repeat(10_485_761) };
    await store.sessionSave({ marker: 'session' });
    await expect(store.journal(draft)).resolves.toEqual({ id: 'draft', revision: 2 });
    store = session.createSession(folder);
    await store.journalRemove('draft', 1);
    const result = (await store.journalLoad())[0];
    expect(result.text.length).toBe(draft.text.length);
    expect(result.text === draft.text).toBe(true);
    expect(await store.sessionLoad()).toEqual({ marker: 'session' });
  });
});

it('opens relative text links and blocks remote, encoded escape and symlink targets', async () => {
  const root = await fs.realpath(folder);
  const project = path.join(root, 'project');
  const nested = path.join(project, 'nested');
  await fs.mkdir(nested, { recursive: true });
  const source = path.join(project, 'source.md');
  const target = path.join(nested, 'Crew notes.txt');
  const outside = path.join(root, 'outside.md');
  await fs.writeFile(source, 'Plan');
  await fs.writeFile(target, 'Crew');
  await fs.writeFile(outside, 'Private');
  await expect(files.localDocument(source, 'nested/Crew%20notes.txt')).resolves.toMatchObject({ text: 'Crew', path: target });
  for (const href of ['../outside.md', '%2e%2e/outside.md', '%2foutside.md', 'https://example.invalid/read.md', 'C%3a/read.md', 'image.png']) {
    await expect(files.localDocument(source, href)).rejects.toThrow();
  }
  if (process.platform !== 'win32') {
    await fs.symlink(outside, path.join(project, 'alias.md'));
    await expect(files.localDocument(source, 'alias.md')).rejects.toThrow(/outside/);
  }
});

it('distinguishes missing original files and folders from modified originals', async () => {
  const directory = path.join(folder,'original');
  const file = path.join(directory,'draft.md');
  await fs.mkdir(directory);
  await fs.writeFile(file,'Original');
  const opened = await files.read(file);
  await fs.writeFile(file,'External change');
  await expect(files.save({...opened, text:'Draft'})).rejects.toThrow(/^CONFLICT:/);
  await fs.unlink(file);
  await expect(files.save({...opened, text:'Draft'})).rejects.toThrow(/^MISSING:/);
  await expect(fs.stat(file)).rejects.toMatchObject({code:'ENOENT'});
  await fs.rmdir(directory);
  await expect(files.save({...opened, text:'Draft'})).rejects.toThrow(/^MISSING:/);
  await expect(fs.stat(directory)).rejects.toMatchObject({code:'ENOENT'});
});
