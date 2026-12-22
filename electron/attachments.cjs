const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

async function attachImage(win, docPath, bytes) {
  if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 20 * 1024 * 1024)
    throw new Error('Choose a local image up to 20 MiB.');
  const data = Buffer.from(bytes);
  const header = data.subarray(0, 12).toString('hex');
  const extension = header.startsWith('89504e470d0a1a0a') ? 'png'
    : header.startsWith('ffd8ff') ? 'jpg'
    : /^47494638(37|39)61/.test(header) ? 'gif'
    : /^52494646.{8}57454250/.test(header) ? 'webp' : null;
  if (!extension) throw new Error('Use a PNG, JPEG, GIF or WebP image.');
  const directory = await fs.realpath(path.dirname(docPath));
  const filename = 'image-' + randomUUID().slice(0, 12) + '.' + extension;
  const target = path.join(directory, filename);
  const { response } = await require('electron').dialog.showMessageBox(win, {
    type: 'question', buttons: ['Copy and insert', 'Cancel'], cancelId: 1, defaultId: 0,
    message: 'Save an image beside ' + path.basename(docPath) + '?',
    detail: target + '\n\nUndo removes the reference and leaves the image file in place.',
  });
  if (response !== 0) return null;
  const file = await fs.open(target, 'wx', 0o600);
  try {
    await file.writeFile(data);
    await file.sync();
  } finally { await file.close(); }
  return filename;
}
module.exports = { attachImage };
