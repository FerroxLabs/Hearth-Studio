const fs = require('node:fs/promises');
const path = require('node:path');
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { atomicWrite, serialize } = require('./files.cjs');

const locked = () => new Error('Profile protection unavailable. Unlock the credential store or save elsewhere.');
const prefix = 'H1:';
const idOf = key => createHash('sha256').update(key).digest('hex').slice(0, 32);

async function readPrivate(file) {
  const stat = await fs.lstat(file).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 1024 * 1024) throw locked();
  return fs.readFile(file);
}

// Detect encrypted data even when a partial restore has lost both key and
// marker. Only scan Hearth's own storage on initial setup, never user files.
async function checkLegacy(directory, root = true) {
  for (const entry of await fs.readdir(directory, { withFileTypes:true })) {
    if (root && !entry.name.startsWith('studio-')) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) { await checkLegacy(file, false); continue; }
    if (!entry.isFile()) throw locked();
    const handle = await fs.open(file, 'r');
    try {
      let carry = '';
      for await (const chunk of handle.createReadStream({autoClose:false})) {
        const text = carry + chunk.toString('latin1');
        if (/H1:[a-f0-9]{32}:/.test(text)) throw locked();
        carry = text.slice(-36);
      }
    } finally { await handle.close(); }
  }
}

async function openProtection({profile, safeStorage, platform = process.platform}) {
  const file = path.join(profile, 'studio-profile.key');
  const marker = path.join(profile, 'studio-protected');
  function available() {
    try {
      if (safeStorage.isEncryptionAvailable() &&
          (platform !== 'linux' || !['basic_text','unknown',undefined].includes(safeStorage.getSelectedStorageBackend()))) return;
    } catch {}
    throw locked();
  }
  function unwrap(bytes) {
    try {
      const {version, keys} = JSON.parse(safeStorage.decryptString(bytes));
      if (version !== 1 || !Array.isArray(keys) || !keys.length) throw locked();
      return keys.map(({id, value}) => {
        const key = Buffer.from(value, 'base64');
        if (key.length !== 32 || key.toString('base64') !== value || idOf(key) !== id) throw locked();
        return {id,key};
      });
    } catch { throw locked(); }
  }

  async function append(previous, wrapped) {
    const key = randomBytes(32);
    const keys = [...previous, {id:idOf(key),key}].map(({id,key}) => ({id,value:key.toString('base64')}));
    let bytes;
    try {
      bytes = safeStorage.encryptString(JSON.stringify({version:1,keys}));
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 1024 * 1024) throw locked();
    } catch { throw locked(); }
    // Never replace working keys with an envelope the OS cannot reopen.
    const verified = unwrap(bytes);
    if (verified.length !== keys.length || verified.some(({id}, i) => id !== keys[i].id)) throw locked();
    await atomicWrite(file, bytes, {
      mode:0o600, replace:!!wrapped,
      verify: async () => {
        if (wrapped && !(await readPrivate(file))?.equals(wrapped)) throw locked();
      },
    });
    return verified;
  }

  let ring = await serialize(file, async () => {
    available();
    await fs.mkdir(profile, {recursive:true, mode:0o700});
    const [wrapped, identity] = await Promise.all([readPrivate(file), readPrivate(marker)]);
    if (!wrapped) {
      if (identity) throw locked();
      await checkLegacy(profile);
    }
    const keys = wrapped ? unwrap(wrapped) : await append([], null);
    const expected = Buffer.from(keys[0].id);
    if (!identity) await atomicWrite(marker, expected, {mode:0o600, replace:false});
    else if (!identity.equals(expected)) throw locked();
    return keys;
  });

  function context(id, purpose) {
    if (typeof purpose !== 'string' || !purpose) throw new Error('A profile storage purpose is required.');
    return Buffer.from(JSON.stringify(['H1',id,purpose]));
  }
  function seal(purpose, utf8Text) {
    available();
    if (typeof utf8Text !== 'string') throw new TypeError('Expected profile text.');
    const {id,key} = ring.at(-1);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm',key,nonce);
    cipher.setAAD(context(id,purpose));
    const payload = Buffer.concat([nonce,cipher.update(utf8Text,'utf8'),cipher.final(),cipher.getAuthTag()]);
    return prefix + id + ':' + payload.toString('base64');
  }
  function open(purpose, sealed) {
    available();
    try {
      if (typeof sealed !== 'string' || !sealed.startsWith(prefix) || sealed[35] !== ':') throw locked();
      const id = sealed.slice(3,35);
      const {key} = ring.find(entry => entry.id === id);
      const encoded = sealed.slice(36);
      const payload = Buffer.from(encoded,'base64');
      if (payload.length < 28 || payload.toString('base64') !== encoded) throw locked();
      const cipher = createDecipheriv('aes-256-gcm',key,payload.subarray(0,12));
      cipher.setAAD(context(id,purpose));
      cipher.setAuthTag(payload.subarray(-16));
      return Buffer.concat([cipher.update(payload.subarray(12,-16)),cipher.final()]).toString('utf8');
    } catch { throw new Error('Protected profile data could not be authenticated. Preserve the original and save elsewhere.'); }
  }
  async function rotate() {
    await serialize(file, async () => {
      available();
      const wrapped = await readPrivate(file);
      if (!wrapped) throw locked();
      const current = unwrap(wrapped);
      if (ring.some(({id},i) => current[i]?.id !== id)) throw locked();
      ring = await append(current, wrapped);
    });
  }
  return {seal,open,rotate};
}

module.exports = {openProtection};
