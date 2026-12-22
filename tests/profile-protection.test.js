import { test, expect, afterEach } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, createCipheriv, createDecipheriv } from 'node:crypto';
import protection from '../electron/profile-protection.cjs';

const {openProtection} = protection;
const scratch = [];
afterEach(async () => {
  for (const dir of scratch.splice(0)) await fs.rm(dir,{recursive:true,force:true});
});

// Synthetic per-test OS credential store. No Electron app, native keychain,
// existing profile, user key, network or model calls.
async function fixture() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'hearth-protection-'));
  scratch.push(profile);
  const secret = randomBytes(32);
  const safeStorage = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString(value) {
      const nonce = randomBytes(12);
      const c = createCipheriv('aes-256-gcm',secret,nonce);
      return Buffer.concat([nonce,c.update(value,'utf8'),c.final(),c.getAuthTag()]);
    },
    decryptString(bytes) {
      const c = createDecipheriv('aes-256-gcm',secret,bytes.subarray(0,12));
      c.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([c.update(bytes.subarray(12,-16)),c.final()]).toString('utf8');
    },
  };
  return {profile,safeStorage,platform:'linux'};
}

test('independent opens, distinct nonces, old keys after rotation, private disk canary',async () => {
  const opts = await fixture();
  const [a,b] = await Promise.all([openProtection(opts),openProtection(opts)]);
  const canary = 'PRIVATE-MARKER-Δ-🌌\u0000\r\n';
  const first = a.seal('journal/1',canary);
  expect(first.startsWith('H1:')).toBe(true);
  expect(b.open('journal/1',first)).toBe(canary);
  expect(a.seal('journal/1',canary)).not.toBe(first);
  await b.rotate();
  const next = b.seal('journal/1',canary);
  expect(next.slice(0,36)).not.toBe(first.slice(0,36));
  await a.rotate();
  const latest = a.seal('journal/1','');
  const fresh = await openProtection(opts);
  expect([first,next,latest].map(value=>fresh.open('journal/1',value))).toEqual([canary,canary,'']);
  await fs.writeFile(path.join(opts.profile,'studio-journal.json'),next,{mode:0o600});
  const names = (await fs.readdir(opts.profile)).sort();
  expect(names).toEqual(['studio-journal.json','studio-profile.key','studio-protected']);
  for (const name of names) {
    const file = path.join(opts.profile,name);
    expect((await fs.readFile(file)).includes(Buffer.from('PRIVATE-MARKER'))).toBe(false);
    if (process.platform !== 'win32') expect((await fs.stat(file)).mode & 0o077).toBe(0);
  }
});

test('rejects swapped purpose, profile, altered bytes, truncation, malformed encoding and plaintext',async () => {
  const opts = await fixture();
  const a = await openProtection(opts);
  const other = await openProtection({...await fixture(),safeStorage:opts.safeStorage});
  const data = a.seal('session','sample');
  expect(()=>other.open('session',data)).toThrow();
  expect(()=>a.open('recent',data)).toThrow();
  const altered = data.slice(0,55)+(data[55]==='A'?'B':'A')+data.slice(56);
  for(const value of [altered, data.slice(0,-1), data+' ', 'sample', '', 'H1:']) {
    expect(()=>a.open('session',value)).toThrow(/authenticated/);
  }
});

test('refuses initialization without secure storage and refuses continued access after lock',async () => {
  const opts = await fixture();
  opts.safeStorage.getSelectedStorageBackend = () => 'basic_text';
  await expect(openProtection(opts)).rejects.toThrow(/Unlock/);
  expect(await fs.readdir(opts.profile)).toEqual([]);
  opts.safeStorage.getSelectedStorageBackend = () => 'kwallet6';
  const api = await openProtection(opts);
  const data = api.seal('session','sample');
  opts.safeStorage.isEncryptionAvailable = () => false;
  expect(()=>api.seal('session','sample')).toThrow(/Unlock/);
  expect(()=>api.open('session',data)).toThrow(/Unlock/);
  await expect(api.rotate()).rejects.toThrow(/Unlock/);
  await expect(openProtection(opts)).rejects.toThrow(/Unlock/);
});

test('damaged or missing profile key never initializes over protected content',async () => {
  const opts = await fixture();
  const api = await openProtection(opts);
  const file = path.join(opts.profile,'studio-profile.key');
  const payload = api.seal('session','private');
  await fs.writeFile(path.join(opts.profile,'studio-session.sqlite'),Buffer.from('SQLite fixture\0'+payload));
  await fs.writeFile(file,'corrupt');
  await expect(openProtection(opts)).rejects.toThrow(/Unlock/);
  expect(await fs.readFile(file,'utf8')).toBe('corrupt');
  await fs.unlink(file);
  await expect(openProtection(opts)).rejects.toThrow(/Unlock/);
  await fs.unlink(path.join(opts.profile,'studio-protected'));
  await expect(openProtection(opts)).rejects.toThrow(/Unlock/);
  await expect(fs.stat(file)).rejects.toMatchObject({code:'ENOENT'});
});

test('failed rewrap leaves old ring intact and does not disclose storage exceptions',async () => {
  const opts = await fixture();
  const api = await openProtection(opts);
  const payload = api.seal('notes','draft');
  const file = path.join(opts.profile,'studio-profile.key');
  const before = await fs.readFile(file);
  opts.safeStorage.encryptString = () => {throw new Error('simulated storage exception')};
  await expect(api.rotate()).rejects.toThrow(/Unlock/);
  expect(await fs.readFile(file)).toEqual(before);
  expect((await openProtection(opts)).open('notes',payload)).toBe('draft');
});


test('wrong synthetic OS identity and credential timeout refuse reopen and preserve exact protected bytes', async () => {
  const opts = await fixture();
  const api = await openProtection(opts);
  const text = 'fixture-Δ-🌌\u0000\r\n';
  const payload = api.seal('session', text);
  const encrypted = Buffer.from(payload);
  const keyFile = path.join(opts.profile, 'studio-profile.key');
  const marker = path.join(opts.profile, 'studio-protected');
  const data = path.join(opts.profile, 'studio-journal.json');
  await fs.writeFile(data, encrypted, {mode:0o600});
  const before = await Promise.all([keyFile, marker, data].map(file => fs.readFile(file)));
  const wrongIdentity = (await fixture()).safeStorage;
  await expect(openProtection({...opts, safeStorage:wrongIdentity})).rejects.toThrow(/Unlock/);
  const timeout = {...opts.safeStorage, decryptString() { throw Error('synthetic credential store timeout'); }};
  await expect(openProtection({...opts, safeStorage:timeout})).rejects.toThrow(/Unlock/);
  expect(await Promise.all([keyFile, marker, data].map(file => fs.readFile(file)))).toEqual(before);
  const restored = await openProtection(opts);
  const restoredText = restored.open('session', (await fs.readFile(data)).toString('utf8'));
  expect(Buffer.from(restoredText)).toEqual(Buffer.from(text));
  expect(await Promise.all([keyFile, marker, data].map(file => fs.readFile(file)))).toEqual(before);
});
