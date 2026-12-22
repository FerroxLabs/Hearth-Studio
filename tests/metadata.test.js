import {afterEach, beforeEach, expect, test} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile as execute} from 'node:child_process';
import {promisify} from 'node:util';
import files from '../electron/files.cjs';

const execFile = promisify(execute);
let directory, file, target;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(),'hearth-metadata-'));
  file = path.join(directory,'A file.md');
  target = path.join(directory,'new.md');
  await fs.writeFile(file,'original',{mode:0o640});
});
afterEach(async () => fs.rm(directory,{recursive:true,force:true}));

async function refused() {
  const doc = await files.read(file);
  await expect(files.save({...doc,text:'modified'})).rejects.toThrow(/Save a Copy/);
  await expect(files.relocate(file,target,doc.token,true)).rejects.toThrow(/Save a Copy/);
  expect(await fs.readFile(file,'utf8')).toBe('original');
  await expect(fs.stat(target)).rejects.toMatchObject({code:'ENOENT'});
}

test('Save and Move preserve both hard links, while an explicit separate copy succeeds',async()=>{
  const sibling = path.join(directory,'other.md');
  await fs.link(file,sibling);
  await refused();
  expect((await fs.stat(file)).ino).toBe((await fs.stat(sibling)).ino);
  await files.save({path:target,copy:true,text:'separate'});
  expect(await fs.readFile(target,'utf8')).toBe('separate');
});

test.runIf(process.platform==='darwin')('custom extended attributes are never silently discarded',async()=>{
  const key = 'com.example.HearthMetadataFixture';
  await execFile('/usr/bin/xattr',['-w',key,'synthetic-value',file]);
  await refused();
  expect((await execFile('/usr/bin/xattr',['-p',key,file])).stdout.trim()).toBe('synthetic-value');
});

test.runIf(process.platform==='darwin')('ACL entries prevent unsafe replacement',async()=>{
  await execFile('/bin/chmod',['+a','everyone deny delete',file]);
  try {
    await refused();
    expect((await execFile('/bin/ls',['-le',file])).stdout).toContain('deny delete');
  } finally { await execFile('/bin/chmod',['-N',file]); }
});

test.runIf(process.platform==='darwin')('ordinary local edits and moves preserve metadata and exact UTF-8',async()=>{
  const metadata = async location => {
    const {uid,gid,mode} = await fs.stat(location);
    return {uid,gid,mode,xattrs:(await execFile('/usr/bin/xattr',['-lx',location])).stdout};
  };
  const before = await metadata(file);
  const text = 'North ☃\r\nSouth\n';
  const saved = await files.save({...await files.read(file),text});
  expect(await fs.readFile(file)).toEqual(Buffer.from(text));
  expect(await metadata(file)).toEqual(before);
  await files.relocate(file,target,saved.token,true);
  expect(await fs.readFile(target)).toEqual(Buffer.from(text));
  expect(await metadata(target)).toEqual(before);
});

test.runIf(process.platform==='win32')('Windows local descriptor check protects alternate streams',async()=>{
  const original=await files.read(file)
  await files.save({...original,text:'saved'})
  expect(await fs.readFile(file,'utf8')).toBe('saved')
  await fs.writeFile(file+':HearthFixture','preserve')
  const current=await files.read(file)
  await expect(files.save({...current,text:'new'})).rejects.toThrow(/Save a Copy/)
  expect(await fs.readFile(file+':HearthFixture','utf8')).toBe('preserve')
  expect(await fs.readFile(file,'utf8')).toBe('saved')
})
