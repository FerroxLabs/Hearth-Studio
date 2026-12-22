import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import files from '../electron/files.cjs';

let root;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-formats-')); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const file = name => path.join(root, name);

it.each([
  ['draft.md', 'copy.pdf', true, '# North'],
  ['draft.md', 'renamed.docx', false, '# North'],
  ['rows.csv', 'copy.xlsx', true, 'Code,Amount\n0012,-3'],
  ['rows.csv', 'copy.tsv', true, 'Code,Amount\n0012,-3'],
  ['rows.tsv', 'copy.CSV', false, 'Code\tAmount\n0012\t-3'],
  ['notes.md', 'copy.PNG', false, '# North'],
  ['data.json', 'copy.parquet', false, '[]'],
])('refuses %s to %s before creating or replacing a destination', async (from, to, copy, text) => {
  const request = { sourcePath: file(from), path: file(to), as: true, copy, text };
  expect(() => files.assertSaveFormat(request)).toThrow(/^FORMAT:/);
  await expect(files.save(request)).rejects.toThrow(/^FORMAT:/);
  expect(await fs.readdir(root)).toEqual([]);
  const existing = Buffer.from('Retain existing bytes');
  await fs.writeFile(file(to), existing);
  const { token } = await files.inspect(file(to));
  await expect(files.save({ ...request, copy: false }, { destinationToken: token })).rejects.toThrow(/^FORMAT:/);
  expect(await fs.readFile(file(to))).toEqual(existing);
  expect(await fs.readdir(root)).toEqual([to]);
});

it('refuses changed delimiter on unsaved data with no source path, but honors quoted headers', async () => {
  await expect(files.save({ path: file('bad.tsv'), text: 'Code,Amount\n01,12', copy: true })).rejects.toThrow(/delimiters/);
  const text = '"Last, First"\tAmount\nMaya\t12';
  await files.save({ path: file('good.tsv'), text, as: true });
  expect(await fs.readFile(file('good.tsv'), 'utf8')).toBe(text);
});

it.each([
  ['brief.txt', Buffer.from('%PDF-1.7\n1 0 obj\n%%EOF'), /PDF/],
  ['brief.docx', Buffer.from('%PDF-1.4\n%%EOF'), /does not match/],
  ['brief.pdf', Buffer.from('%PDF-1.4\ntrailer << /Encrypt 1 0 R >>'), /encrypted/],
  ['brief.pdf', Buffer.from('plain notes'), /incorrectly named/],
  ['sheet.txt', Buffer.from('PK\x03\x04\0\0\0\0[Content_Types].xml\0xl/workbook.xml'), /Excel/],
  ['secret.zip', Buffer.from('PK\x03\x04\0\0\x01\0'), /encrypted/],
  ['archive', Buffer.from('PK\x03\x04\0\0\0\0'), /ZIP/],
  ['data.md', Buffer.from('PAR1fixture\0PAR1'), /Parquet/],
  ['binary.txt', Buffer.from('raw\0data'), /Binary/],
  ['photo.txt', Buffer.from('89504e470d0a1a0a', 'hex'), /PNG/],
])('routes the %s signature away from encoding retries and preserves bytes', async (name, bytes, kind) => {
  await fs.writeFile(file(name), bytes);
  for (const encoding of [undefined, 'windows1252']) {
    await expect(files.read(file(name), encoding)).rejects.toThrow(kind);
  }
  const request = { path: file(name), as: true, text: 'New document' };
  expect(() => files.assertSaveFormat(request, bytes)).toThrow(/^FORMAT:/);
  await expect(files.save(request, { destinationToken: (await files.inspect(file(name))).token })).rejects.toThrow(/^FORMAT:/);
  expect(await fs.readFile(file(name))).toEqual(bytes);
});

it.each(['utf8', 'utf8-bom', 'utf16le', 'utf16be', 'windows1252'])('preserves %s code and unfamiliar text suffixes', async encoding => {
  const text = 'Café\r\nPAR1 is text here\rLine\n';
  const bytes = files.encode(text, encoding);
  for (const name of ['.env', 'NOTES', 'site.html', 'draft.rtf', 'table.jsonl', 'weird.myformat', 'source.ts']) {
    await fs.writeFile(file(name), bytes);
    const source = await files.read(file(name), encoding === 'windows1252' ? encoding : undefined);
    expect(source.text).toBe(text);
    await files.save(source);
    expect(await fs.readFile(file(name))).toEqual(bytes);
  }
});

it.each([true, false])('guards file-manager relocation with move=%s and preserves ordinary binary copies', async move => {
  const original = file('sample.csv');
  await fs.writeFile(original, 'A,B\n01,2');
  const { token } = await files.inspect(original);
  for (const suffix of ['tsv', 'xls', 'PPTX', 'JpG', 'pdf', 'parquet']) {
    await expect(files.relocate(original, file('copy.' + suffix), token, move)).rejects.toThrow(/^FORMAT:/);
    expect(await fs.readdir(root)).toEqual(['sample.csv']);
  }
  const image = Buffer.from('89504e470d0a1a0a', 'hex');
  await fs.writeFile(file('route.png'), image);
  await files.relocate(file('route.png'), file('route-copy.png'), undefined, move);
  expect(await fs.readFile(file('route-copy.png'))).toEqual(image);
  expect((await files.search(root, '01')).map(hit => hit.line)).toEqual([2]);
});
