const { createCipheriv, createDecipheriv, randomBytes, createHash } = require('node:crypto');

// Test-only authenticated encryption, using a synthetic key and no native keystore.
function protectionFor(key = Buffer.alloc(32, 0x57)) {
  return {
    seal(purpose, text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(purpose));
      const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
      return 'H1:' + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64');
    },
    open(purpose, sealed) {
      if (!sealed.startsWith('H1:')) throw Error('Invalid test envelope');
      const bytes = Buffer.from(sealed.slice(3), 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAAD(Buffer.from(purpose));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
    },
  };
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const storageError = code => Object.assign(new Error('Synthetic storage error: ' + code), { code });

module.exports = { protectionFor, digest, storageError };
