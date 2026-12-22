import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vaultModule from '../electron/vault.cjs';

let fixture, root, outside;
beforeEach(async () => {
  fixture = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-vault-')));
  root = path.join(fixture, 'Vault');
  outside = path.join(fixture, 'Sibling.md');
  await fs.mkdir(root);
  await fs.writeFile(outside, 'outside');
});
afterEach(async () => fs.rm(fixture, { recursive: true, force: true }));

it('requires the native selection, returns metadata only, and expires vault methods on close', async () => {
  let picked = null;
  const vault = vaultModule.createVault(async () => picked);
  await expect(vault.open(root)).rejects.toThrow(/picker/);
  await expect(vault.open()).resolves.toBeNull();
  picked = root;
  const note = path.join(root, 'Note.md');
  await fs.writeFile(note, 'private fixture content');
  expect(await vault.open()).toMatchObject({ root, files: [{ path: note, relative: 'Note.md', name: 'Note.md', kind: 'note', aliases: [], links: [] }] });
  expect(JSON.stringify(await vault.refresh())).not.toContain('private fixture content');
  await expect(vault.read(note)).resolves.toMatchObject({ path: note, text: 'private fixture content' });
  await expect(vault.read(outside)).rejects.toThrow(/outside/);
  await expect(vault.open(root)).resolves.toMatchObject({ root });
  vault.close();
  await expect(vault.read(note)).rejects.toThrow(/Open a vault/);
});

it('collects YAML and inline references with fragments, escaped aliases, and source lines; skips code and remote links', () => {
  const text = [
    '---', 'aliases: ["Alternate, Name", Other]', 'related: "[[Bare alias#Heading]]"', '---',
    '| ![[Folder/Note#^block\\|Shown in table]] |', '[Title](<Folder/File name.md#Details>)',
    '![Image](Image%20folder/picture.png)', '[External](https://example.test/)',
    '    [[Indented]]', '\x60[[Inline code]]\x60', '~~~md', '[[Fenced]]', '~~~',
  ].join('\r\n');
  const data = vaultModule.metadata(text);
  expect(data.aliases).toEqual(['Alternate, Name', 'Other']);
  expect(data.links.map(({target, embed, line}) => [target, embed, line])).toEqual([
    ['Bare alias#Heading', false, 3], ['Folder/Note#^block', true, 5],
    ['Folder/File name.md#Details', false, 6], ['Image%20folder/picture.png', true, 7],
  ]);
});

it('skips hidden and private subtrees, reports bad note encodings and bounds previews', async () => {
  for (const name of ['.obsidian', '.drafts', 'Private']) {
    await fs.mkdir(path.join(root, name));
    await fs.writeFile(path.join(root, name, 'Hidden.md'), 'ignored');
  }
  const large = path.join(root, 'Long.md');
  await fs.writeFile(large, 'x'.repeat(7_000));
  await fs.writeFile(path.join(root, 'Bad.md'), Buffer.from([0xff, 0xae]));
  const vault = vaultModule.createVault(async () => root);
  const result = await vault.open();
  expect(result.files.map(file => file.relative)).toEqual(['Long.md']);
  expect(result.failures).toEqual([{ path: path.join(root, 'Bad.md'), message: expect.stringMatching(/ENCODING/) }]);
  expect(await vault.preview(large)).toBe('x'.repeat(6000) + '\n…');
  await expect(vault.read(path.join(root, 'Private', 'Hidden.md'))).rejects.toThrow(/outside/);
});

it('retains depth-first failure order and every good note across read batches', async () => {
  const folder = path.join(root, 'Group');
  await fs.mkdir(folder);
  for (const dir of [root, folder]) {
    for (let i = 0; i < 19; i++) {
      await fs.writeFile(path.join(dir, 'Entry '+i+'.md'), i%2 ? Buffer.from([0xff,0xae]) : '[[Book]]');
    }
  }
  const expected = [];
  for (const name of await fs.readdir(root, {withFileTypes:true})) {
    if (name.isDirectory()) {
      for (const sub of await fs.readdir(folder, {withFileTypes:true})) expected.push(path.join(folder,sub.name));
    } else expected.push(path.join(root,name.name));
  }
  const vault = vaultModule.createVault(async () => root);
  const result = await vault.open();
  expect(result.failures.map(f=>f.path)).toEqual(expected.filter(file=>/[13579]\.md$/.test(file)));
  expect(result.files).toHaveLength(20);
  expect(result.files.every(f=>f.links.length===1 && f.links[0].target==='Book')).toBe(true);
});

it.skipIf(process.platform === 'win32')('does not follow file or folder symlinks and returns bounded raster images', async () => {
  await fs.symlink(outside, path.join(root, 'Link.md'));
  await fs.symlink(fixture, path.join(root, 'FolderLink'));
  const image = path.join(root, 'Image.png');
  await fs.writeFile(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9XjXQAAAAASUVORK5CYII=', 'base64'));
  const vault = vaultModule.createVault(async () => root);
  expect((await vault.open()).files.map(file => file.relative)).toEqual(['Image.png']);
  await expect(vault.read(path.join(root, 'Link.md'))).rejects.toThrow(/regular/);
  await expect(vault.read(path.join(root, 'FolderLink', 'Sibling.md'))).rejects.toThrow(/regular/);
  await expect(vault.image(image)).resolves.toMatch(/^data:image\/png;base64,/);
});

it('searches saved lines and properties inside the selected vault only and pages plain mentions', async () => {
  const vault = vaultModule.createVault(async () => root);
  const home = path.join(root,'Home.md');
  await fs.writeFile(home, '---\naliases: [Base]\n---\nHome');
  await fs.writeFile(path.join(root, 'Other.md'), '---\ntags: [ship]\nstate: open\n---\n[[Home]]\n[Home](Home.md)\nHomeward\nMoonlight #sky\nBase\n' + 'Home\n'.repeat(60));
  await vault.open();
  for (const term of ['moonlight', 'tag:sky','property:state=open moonlight','tag:ship Moonlight']) {
    const result = await vault.search(root,term);
    expect(result.hits.map(hit => hit.line)).toEqual([8]);
  }
  expect((await vault.search(root,'property:state=closed')).hits).toEqual([]);
  expect((await vault.search(root,'outside')).hits).toEqual([]);
  const mentions = await vault.search(root,'',home);
  expect(mentions.hits[0].line).toBe(9);
  expect(mentions.more).toBe(true);
  expect((await vault.search(root,'',home,60)).hits).toHaveLength(1);
  await expect(vault.search(fixture,'outside')).rejects.toThrow();
  vault.close();
  await expect(vault.search(root,'moonlight')).rejects.toThrow();
});

it('matches trigrams at either boundary and across Unicode code units',async()=>{
  const vault=vaultModule.createVault(async()=>root)
  const content='A💡ZÜrich 茶庭の春 xyz'
  await fs.writeFile(path.join(root,'First.md'),content)
  await vault.open()
  for(const term of ['a💡','💡z','zürich','茶庭の春','xyz']){
    expect((await vault.search(root,term)).hits.map(hit=>hit.line)).toEqual([1])
  }
  vault.close()
})

it('discovers only indexed eligible paths, with distinct literal text and frontmatter property reasons', async () => {
  for (const folder of ['A', 'B', 'Private', '.hidden']) await fs.mkdir(path.join(root, folder));
  const first = path.join(root, 'A', 'Note.md');
  const second = path.join(root, 'B', 'Note.md');
  await fs.writeFile(first, '---\nstate: open\n---\nMoonlit crane\nMoonlit crane again');
  await fs.writeFile(second, '---\nstate: closed\n---\nMoonlit crane\nstate: open\ntag:sky');
  for (const folder of ['Private', '.hidden']) {
    await fs.writeFile(path.join(root, folder, 'Note.md'), '---\nstate: open\n---\nMoonlit crane');
  }
  const vault = vaultModule.createVault(async () => root);
  await vault.open();
  await fs.writeFile(path.join(root, 'New.md'), '---\nstate: open\n---\nMoonlit crane');
  expect(await vault.discover(root, 'moonlit crane')).toEqual({
    hits:[{path:first,reason:'Text'}, {path:second,reason:'Text'}], more:false, skipped:0,
  });
  expect(await vault.discover(root, 'property:state=open')).toEqual({
    hits:[{path:first,reason:'Property'}], more:false, skipped:0,
  });
  expect(await vault.discover(root, 'tag:sky')).toEqual({
    hits:[{path:second,reason:'Text'}], more:false, skipped:0,
  });
  for (const invalid of [null, {}, '', '  ', 'x'.repeat(513), 'property:state', 'property:state=', 'property:state=open closed', 'property:state=open=closed']) {
    await expect(vault.discover(root, invalid)).rejects.toThrow();
  }
  await expect(vault.discover(fixture, 'moonlit crane')).rejects.toThrow();
  vault.close();
  await expect(vault.discover(root, 'moonlit crane')).rejects.toThrow(/Open a vault/);
});

it('skips changed, replaced, unavailable, oversized and failed notes during source discovery', async () => {
  const changed = path.join(root, 'Changed.md');
  const replaced = path.join(root, 'Replaced.md');
  const blocked = path.join(root, 'Blocked.md');
  const current = path.join(root, 'Current.md');
  await fs.writeFile(changed, 'needle original');
  await fs.writeFile(replaced, 'needle same');
  await fs.writeFile(blocked, 'needle blocked');
  await fs.writeFile(current, 'needle current');
  await fs.writeFile(path.join(root, 'Large.md'), 'needle\n' + 'x'.repeat(131072));
  await fs.writeFile(path.join(root, 'Bad.md'), Buffer.from([0xff, 0xae]));
  const vault = vaultModule.createVault(async () => root);
  await vault.open();
  await fs.writeFile(changed, 'needle modified');
  await fs.rename(replaced, path.join(fixture, 'Retired.md'));
  await fs.writeFile(replaced, 'needle same');
  const verifyAvailable = file => { if (file === blocked) throw new Error('Move recovery required.'); };
  expect(await vault.discover(root, 'needle', verifyAvailable)).toEqual({
    hits:[{path:current,reason:'Text'}], more:false, skipped:5,
  });
});

it('bounds source discovery by distinct indexed paths rather than matching lines', async () => {
  const paths = Array.from({length:62}, (_,i) => path.join(root, String(i).padStart(2, '0') + '.md'));
  await Promise.all(paths.map(file => fs.writeFile(file, 'needle\nneedle\nneedle')));
  const vault = vaultModule.createVault(async () => root);
  await vault.open();
  expect(await vault.discover(root, 'needle')).toEqual({
    hits:paths.slice(0,60).map(path => ({path,reason:'Text'})), more:true, skipped:0,
  });
});

it('cancels discovery independently of Files search and invalidates it on refresh and close', async () => {
  const file = path.join(root, 'Note.md');
  await fs.writeFile(file, 'needle');
  const vault = vaultModule.createVault(async () => root);
  await vault.open();
  const cancelled = vault.discover(root, 'needle');
  const search = vault.search(root, 'needle');
  vault.cancelDiscovery();
  await expect(cancelled).rejects.toThrow(/superseded/);
  await expect(search).resolves.toEqual({hits:[{path:file,line:1,context:'needle'}],more:false,skipped:0});
  const superseded = vault.discover(root, 'needle');
  const latest = vault.discover(root, 'needle');
  const independent = vault.search(root, 'needle');
  await expect(superseded).rejects.toThrow(/superseded/);
  await expect(latest).resolves.toEqual({hits:[{path:file,reason:'Text'}],more:false,skipped:0});
  await expect(independent).resolves.toEqual({hits:[{path:file,line:1,context:'needle'}],more:false,skipped:0});
  const refreshing = vault.discover(root, 'needle');
  const refresh = vault.refresh();
  await expect(refreshing).rejects.toThrow(/superseded/);
  await refresh;
  const closing = vault.discover(root, 'needle');
  vault.close();
  await expect(closing).rejects.toThrow(/superseded/);
});

it('refuses discovery after the indexed vault folder has been replaced', async () => {
  const vault = vaultModule.createVault(async () => root);
  await fs.writeFile(path.join(root, 'Note.md'), 'needle');
  await vault.open();
  await fs.rename(root, path.join(fixture, 'RetiredVault'));
  await fs.mkdir(root);
  await fs.writeFile(path.join(root, 'Note.md'), 'needle');
  await expect(vault.discover(root, 'needle')).rejects.toThrow(/vault folder changed/);
});
