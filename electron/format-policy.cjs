const path = require('node:path');

// Native editing always writes encoded text. Conversion belongs to Export.
const containers = new Map();
for (const [kind, extensions] of Object.entries({
  SQLite: 'sqlite sqlite3 db', PDF: 'pdf', Word: 'docx docm dotx dotm', Excel: 'xlsx xlsm xlsb xltx xltm',
  PowerPoint: 'pptx pptm ppsx ppsm potx potm', Office: 'doc xls ppt',
  OpenDocument: 'odt ods odp', EPUB: 'epub', Parquet: 'parquet pq pqt',
  ZIP: 'zip', PNG: 'png', JPEG: 'jpg jpeg jpe', GIF: 'gif', WebP: 'webp',
  image: 'bmp tif tiff heic heif avif ico psd', archive: 'gz tgz bz2 xz 7z rar tar',
})) {
  for (const ext of extensions.split(' ')) containers.set('.' + ext, kind);
}

const suffix = file => path.extname((file || '').replace(/[. ]+$/, '')).toLowerCase();
function refuse(message) { throw new Error('FORMAT: ' + message); }

function identify(bytes) {
  // Look at the BOM before screening NULs. UTF-16 text commonly contains them.
  if (bytes.length >= 2 && [0xfffe, 0xfeff].includes(bytes.readUInt16BE(0))) return null;
  const body = bytes.subarray(bytes.subarray(0, 3).toString('hex') === 'efbbbf' ? 3 : 0);
  const header = body.subarray(0, 16).toString('latin1');
  const magic = body.subarray(0, 8).toString('hex');
  if (/^%PDF-\d\.\d/.test(header)) {
    if (body.subarray(-65536).includes('/Encrypt ')) return 'encrypted PDF';
    return 'PDF';
  }
  if (/^504b(0304|0506|0708)/.test(magic)) {
    if (magic.startsWith('504b0304') && body.length >= 8 && (body.readUInt16LE(6) & 1)) return 'encrypted ZIP';
    // Inspect package names without extracting or executing any entries.
    if (body.includes('[Content_Types].xml')) {
      if (body.includes('word/document.xml')) return 'Word';
      if (body.includes('xl/workbook.xml') || body.includes('xl/workbook.bin')) return 'Excel';
      if (body.includes('ppt/presentation.xml')) return 'PowerPoint';
    }
    if (body.includes('application/vnd.oasis.opendocument.')) return 'OpenDocument';
    if (body.includes('application/epub+zip')) return 'EPUB';
    return 'ZIP';
  }
  if (magic === 'd0cf11e0a1b11ae1') {
    return body.includes(Buffer.from('EncryptedPackage', 'utf16le')) ? 'encrypted Office' : 'Office';
  }
  if (/^PAR[1E]/.test(header) && body.length >= 12 && body.subarray(-4).toString('latin1') === header.slice(0,4))
    return header.startsWith('PARE') ? 'encrypted Parquet' : 'Parquet';
  if (magic === '89504e470d0a1a0a') return 'PNG';
  if (magic.startsWith('ffd8ff')) return 'JPEG';
  if (/^GIF8[79]a/.test(header)) return 'GIF';
  if (header.startsWith('RIFF') && header.slice(8,12) === 'WEBP') return 'WebP';
  if (magic.startsWith('1f8b08') || magic.startsWith('377abcaf271c')) return 'archive';
  if (body.includes(0)) return 'binary';
  return null;
}

function assertReadable(bytes, file) {
  const actual = identify(bytes);
  const expected = containers.get(suffix(file));
  if (actual?.startsWith('encrypted ')) refuse('This file appears encrypted. Open an unlocked copy in its original application.');
  if (actual && actual !== 'binary') {
    const mismatch = expected && expected !== actual ? 'The extension does not match the detected format. ' : '';
    refuse(mismatch + actual + ' content cannot be edited as text. Open it in the original application.');
  }
  if (expected) refuse('This ' + suffix(file) + ' file is damaged, unsupported or incorrectly named. Check the original format.');
  if (actual) refuse('Binary content cannot be opened as text. Choose a text file.');
}

function checkDelimiter(sourcePath, dest, text) {
  if (dest !== '.csv' && dest !== '.tsv') return;
  const source = suffix(sourcePath);
  if (source === dest) return;
  const other = dest === '.tsv' ? '.csv' : '.tsv';
  const header = text?.split(/[\r\n]/, 1)[0].replace(/"(?:[^"]|"")*"/g, '');
  if (source === other || (header && header.includes(dest === '.tsv' ? ',' : '\t') &&
      !header.includes(dest === '.tsv' ? '\t' : ','))) {
    refuse('Changing the filename does not convert delimiters. Use ' + other + ' or convert the table first.');
  }
}

function assertSaveFormat(request, destinationBytes) {
  const ext = suffix(request.path);
  if (containers.has(ext)) refuse('Saving text cannot create ' + ext + '. Choose a text filename or convert separately.');
  if (destinationBytes) assertReadable(destinationBytes, request.path);
  if (request.as || request.copy || !request.token) checkDelimiter(request.sourcePath, ext, request.text);
}

function assertRelocation(file, target, bytes) {
  const from = suffix(file), to = suffix(target);
  // Moving a file without changing its type is a byte copy, not a text save.
  if (from === to) return;
  const actual = identify(bytes);
  if (actual && (!containers.has(to) || containers.get(to) !== actual)) {
    refuse('Renaming cannot convert this ' + actual + ' file. Keep its original extension.');
  }
  if (!actual && containers.has(to)) refuse('Renaming text cannot create ' + to + '. Choose a text filename.');
  checkDelimiter(file, to);
}

module.exports = { assertReadable, assertSaveFormat, assertRelocation };
