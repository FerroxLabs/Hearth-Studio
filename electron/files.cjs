const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const iconv = require('iconv-lite');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const { assertReadable, assertSaveFormat, assertRelocation } = require('./format-policy.cjs');

const boms = {
  'utf8-bom': Buffer.from([0xef, 0xbb, 0xbf]),
  utf16le: Buffer.from([0xff, 0xfe]),
  utf16be: Buffer.from([0xfe, 0xff]),
};

function decode(bytes, selected, file) {
  assertReadable(bytes, file);
  const bom = Object.keys(boms).find(key => bytes.subarray(0, boms[key].length).equals(boms[key]));
  const encoding = bom || selected || 'utf8';
  const body = bom ? bytes.subarray(boms[bom].length) : bytes;
  try {
    const decoder = { utf8: 'utf-8', 'utf8-bom': 'utf-8', utf16le: 'utf-16le', utf16be: 'utf-16be' }[encoding];
    if (!decoder && encoding !== 'windows1252') throw new Error('Unsupported encoding');
    const text = decoder ? new TextDecoder(decoder, { fatal: true, ignoreBOM: true }).decode(body) : iconv.decode(body, encoding);
    if (text.includes('\0') || (encoding === 'windows1252' && !iconv.encode(text, encoding).equals(body))) throw new Error('Invalid text');
    return { encoding, text };
  } catch {
    throw new Error('ENCODING: Cannot decode as ' + encoding + '. Reopen with the correct encoding.');
  }
}

function encode(text, encoding = 'utf8') {
  if (!['utf8', 'utf8-bom', 'utf16le', 'utf16be', 'windows1252'].includes(encoding))
    throw new Error('ENCODING: Unsupported output encoding');
  const body = iconv.encode(text, encoding === 'utf8-bom' ? 'utf8' : encoding);
  const bytes = boms[encoding] ? Buffer.concat([boms[encoding], body]) : body;
  if (decode(bytes, encoding).text !== text)
    throw new Error('ENCODING: Some characters cannot be saved in this encoding. Save a converted copy.');
  return bytes;
}

function signature(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.mode].join(':');
}

async function inspect(file) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw new Error('This path is not a regular file.');
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (signature(before) !== signature(after)) throw new Error('CONFLICT: File changed during read.');
    // Only an in-place update may keep a linked source or report attached.
    const linkIdentity = after.ino>0n && after.dev>0n && after.birthtimeNs>0n && after.nlink===1n
      ? createHash('sha256').update([after.dev,after.ino,after.birthtimeNs].join(':')).digest('hex')
      : undefined;
    return { bytes, linkIdentity, mode: Number(after.mode) & 0o777, token: signature(after) + ':' + createHash('sha256').update(bytes).digest('hex') };
  } finally {
    await handle.close();
  }
}

async function read(file, encoding) {
  const canonical = await fs.realpath(file);
  const { bytes, token, linkIdentity } = await inspect(canonical);
  return { path: canonical, token, linkIdentity, ...decode(bytes, encoding, canonical) };
}

const writes = new Map();
async function serialize(file, execute) {
  const key = process.platform === 'linux' ? file : file.toLowerCase();
  const task = (writes.get(key) || Promise.resolve()).catch(() => {}).then(execute);
  writes.set(key, task);
  try { return await task; }
  finally { if (writes.get(key) === task) writes.delete(key); }
}

async function syncDirectory(directory) {
  if (process.platform === 'win32') return;
  const handle = await fs.open(directory, 'r');
  try { await handle.sync(); }
  finally { await handle.close(); }
}

async function atomicWrite(file, bytes, { mode, replace = true, verify } = {}) {
  const directory = path.dirname(file);
  const temporary = path.join(directory, '.hearth-' + randomUUID() + '.tmp');
  const handle = await fs.open(temporary, 'wx', mode ?? 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      if (mode !== undefined) await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await verify?.(temporary);
    if (replace) await fs.rename(temporary, file);
    else await fs.link(temporary, file);
    await syncDirectory(directory);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function canonicalTarget(file) {
  if (!path.isAbsolute(file)) throw new Error('An absolute destination is required.');
  return path.join(await fs.realpath(path.dirname(file)), path.basename(file));
}

async function checked(file, token) {
  if (typeof token !== 'string' || !token) throw new Error('CONFLICT: Reopen the source before modifying it.');
  const current = await inspect(file).catch(error => {
    if (error.code === 'ENOENT') throw new Error('MISSING: The original file could not be found.');
    if (error.code === 'ELOOP') throw new Error('CONFLICT: File changed type.');
    throw error;
  });
  if (current.token !== token) throw new Error('CONFLICT: File changed on disk.');
  return current;
}

function cannotPreserve(reason) {
  return new Error(reason + ' Choose Save a Copy with a new name in a local folder.');
}

async function metadataProbe(binary, args) {
  try {
    const {stdout, stderr} = await execFile(binary, args, {
      timeout: 4000, maxBuffer: 256 * 1024, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin' },
    });
    if (stderr) throw new Error();
    return stdout;
  } catch {
    throw cannotPreserve('File permissions and metadata could not be verified.');
  }
}

async function requireLocal(directory) {
  if (process.platform === 'darwin') {
    const volumes = await metadataProbe('/bin/df', ['-lP', directory]);
    if (!volumes.split('\n')[1]?.startsWith('/dev/disk'))
      throw cannotPreserve('This location is not a verified local disk.');
  } else if (process.platform === 'linux') {
    // ext, XFS, Btrfs, tmpfs, overlayfs, ZFS.
    const { type } = await fs.statfs(directory);
    if (![0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630, 0x2fc12fc1].includes(type >>> 0))
      throw cannotPreserve('This filesystem cannot guarantee safe replacement.');
  } else if (process.platform === 'win32') {
    try { await require('./windows-metadata.cjs').windowsMetadata(directory,true); }
    catch { throw cannotPreserve('This destination could not be verified as local NTFS.'); }
  }
}

async function replacementMetadata(file) {
  const stat = await fs.lstat(file, {bigint:true});
  if (!stat.isFile() || stat.nlink !== 1n)
    throw cannotPreserve('This file has multiple hard links or is no longer a regular file.');
  if (stat.mode & 0o7000n) throw cannotPreserve('This file has special permissions.');
  let extended;
  if (process.platform === 'darwin') {
    const [details, attrs] = await Promise.all([
      metadataProbe('/bin/ls', ['-lndeOb', file]),
      metadataProbe('/usr/bin/xattr', ['-lx', file]),
    ]);
    // ls -b escapes filename newlines. Extra lines are ACL entries. BSD
    // flags include immutable, compressed, and dataless placeholders.
    if (details.trimEnd().includes('\n') || details.split(/\s+/)[4] !== '-')
      throw cannotPreserve('This file has an access list or special filesystem flags.');
    extended = attrs;
  } else if (process.platform === 'linux') {
    // Include POSIX ACLs and security labels, not just user.* attributes.
    extended = (await metadataProbe('/usr/bin/getfattr', ['-d', '-m', '-', '-e', 'hex', '--absolute-names', '--', file]))
      .replace(/^# file: .*\n/, '');
  } else if (process.platform === 'win32') {
    try { extended = await require('./windows-metadata.cjs').windowsMetadata(file); }
    catch { throw cannotPreserve('Security descriptors or alternate streams could not be preserved.'); }
  } else {
    throw cannotPreserve('File metadata could not be verified on this platform.');
  }
  return [stat.uid,stat.gid,stat.mode,createHash('sha256').update(extended).digest('hex')].join(':');
}

async function verifyReplacement(source, temporary) {
  const [before, after] = await Promise.all([replacementMetadata(source), replacementMetadata(temporary)]);
  if (before !== after) throw cannotPreserve('Replacing this file would change its owner, permissions or extended attributes.');
}

async function save(request, { destinationToken } = {}) {
  const { id, revision, path: file, text, token, encoding = 'utf8', as, copy } = request;
  const target = await canonicalTarget(file).catch(error => {
    if (!as && !copy && token && error.code === 'ENOENT') throw new Error('MISSING: The original folder could not be found.');
    throw error;
  });
  return serialize(target, async () => {
    const overwriteToken = as && !copy ? destinationToken : !copy ? token : undefined;
    const replace = !!overwriteToken;
    const current = replace ? await checked(target, overwriteToken) : null;
    assertSaveFormat(request, current?.bytes);
    const unchanged = current && !as && decode(current.bytes, encoding).text === text;
    const bytes = unchanged ? current.bytes : encode(text, encoding);
    if (!current || !bytes.equals(current.bytes)) {
      if (current && (current.mode & 0o222) === 0)
        throw new Error('The original file is read-only. Save a copy to a writable location.');
      await requireLocal(path.dirname(target));
      await atomicWrite(target, bytes, {
        mode: current?.mode, replace,
        verify: current ? async temporary => {
          await verifyReplacement(target, temporary);
          await checked(target, overwriteToken);
          await fs.access(target, constants.W_OK);
        } : undefined,
      }).catch(error => {
        if (error.code === 'EEXIST') throw new Error('COLLISION: Choose a destination that does not exist.');
        throw error;
      });
    }
    const saved = await inspect(target);
    if (!bytes.equals(saved.bytes)) throw new Error('CONFLICT: File changed during save confirmation.');
    return { path: target, token: saved.token, linkIdentity:saved.linkIdentity, ...decode(saved.bytes, encoding), id, revision };
  });
}

async function relocate(file, destination, token, move) {
  const target = await canonicalTarget(destination);
  return serialize(file, async () => {
    const source = token === undefined ? await inspect(file) : await checked(file, token);
    assertRelocation(file, target, source.bytes);
    await requireLocal(path.dirname(target));
    if (move) await requireLocal(path.dirname(file));
    await atomicWrite(target, source.bytes, {
      mode: source.mode, replace: false,
      verify: move ? async temporary => {
        await verifyReplacement(file, temporary);
        await checked(file, source.token);
      } : undefined,
    });
    const saved = await inspect(target);
    if (!saved.bytes.equals(source.bytes)) throw new Error('CONFLICT: Destination changed. The original is still in place.');
    if (move) {
      try {
        await checked(file, source.token);
        await checked(target, saved.token);
        await fs.unlink(file);
      } catch (error) {
        throw new Error('MOVE: Destination copy created. The original could not be removed. ' + error.message);
      }
    }
    return { path: target, token: saved.token };
  });
}

async function list(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const result = [];
  for (let offset = 0; offset < entries.length; offset += 128) {
    const batch = await Promise.all(entries.slice(offset, offset + 128).map(async entry => {
      if (!entry.isDirectory() && !entry.isFile()) return null;
      const file = path.join(directory, entry.name);
      const stat = await fs.stat(file).catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      return stat && { path: file, name: entry.name, kind: entry.isDirectory() ? 'folder' : 'file', size: stat.size, mtime: stat.mtimeMs };
    }));
    result.push(...batch.filter(Boolean));
  }
  return result;
}

async function search(directory, query, regex = false, matchCase = false) {
  if (!query.trim()) return [];
  const pattern = regex ? new RegExp(query, matchCase ? 'u' : 'iu') : null;
  const needle = matchCase ? query : query.toLowerCase();
  const find = text => pattern ? text.search(pattern) : (matchCase ? text : text.toLowerCase()).indexOf(needle);
  const found = [];
  const pending = [directory];
  while (pending.length) {
    for (const entry of await list(pending.pop())) {
      if (entry.kind === 'folder') pending.push(entry.path);
      else {
        try {
          const lines = (await read(entry.path)).text.split(/\r\n?|\n/);
          const previous = found.length;
          for (const [index, line] of lines.entries()) {
            const offset = find(line);
            if (offset < 0) continue;
            found.push({...entry, line:index+1, excerpt:line.slice(Math.max(0,offset-35),offset+120)});
            if (found.length >= 1000) return found;
          }
          if (found.length === previous && find(entry.name) >= 0) found.push(entry);
        } catch (error) {
          if (!/^(ENCODING|FORMAT):/.test(error.message) && error.code !== 'ENOENT') throw error;
        }
      }
    }
  }
  return found;
}

async function localDocument(docPath, href) {
  if (typeof href !== 'string' || !href || /[?#]/.test(href)) {
    throw new Error('Choose a relative Markdown or text file link.');
  }
  const decoded = decodeURIComponent(href);
  if (/^[\/\\]|[:\\\x00-\x1f]/.test(decoded) || decoded.split('/').includes('..') ||
      !/\.(?:md|markdown|txt)$/i.test(decoded)) {
    throw new Error('Choose a Markdown or text file inside the document folder.');
  }
  const document = await fs.realpath(docPath);
  if (path.relative(path.resolve(docPath), document)) throw new Error('The source document moved. Reopen it before following links.');
  const directory = path.dirname(document);
  const file = await fs.realpath(path.resolve(directory, decoded));
  const relative = path.relative(directory, file);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..' ||
      !/\.(?:md|markdown|txt)$/i.test(file)) {
    throw new Error('The linked text file is outside the document folder or has an unsupported format.');
  }
  const { bytes, token, linkIdentity } = await inspect(file);
  return { path: file, token, linkIdentity, ...decode(bytes) };
}

async function localImage(docPath, relativePath, chartImage) {
  if (typeof relativePath !== 'string' || /^[a-z]+:|^[/\\]/i.test(relativePath)) throw new Error('Only relative local image paths are allowed.');
  const directory = await fs.realpath(path.dirname(docPath));
  const file = await fs.realpath(path.resolve(directory, decodeURIComponent(relativePath)));
  const relative = path.relative(directory, file);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') throw new Error('The image is outside the document folder.');
  if (chartImage && /\.svg$/i.test(file)) {
    if (path.resolve(directory,decodeURIComponent(relativePath)) !== file) throw new Error('Chart links cannot follow aliases.');
    return chartImage(file);
  }
  const type = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.webp': 'webp' }[path.extname(file).toLowerCase()];
  if (!type) throw new Error('Unsupported local image format.');
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 20 * 1024 * 1024) throw new Error('The image exceeds the local preview limit.');
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < stat.size) {
      const { bytesRead } = await handle.read(bytes, offset);
      if (!bytesRead) throw new Error('The image changed during preview.');
      offset += bytesRead;
    }
    const signatures = {
      png: () => bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      jpeg: () => bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
      gif: () => /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString('ascii')),
      webp: () => bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP',
    };
    if (!signatures[type]()) throw new Error('The image data does not match its file type.');
    return 'data:image/' + type + ';base64,' + bytes.toString('base64');
  } finally {
    await handle.close();
  }
}

async function writeArtifact(file,bytes,verify) {
  const target = await canonicalTarget(file);
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('Empty export.');
  return serialize(target, async () => {
    await requireLocal(path.dirname(target));
    await atomicWrite(target,bytes,{replace:false,mode:0o600,verify});
    if (!(await inspect(target)).bytes.equals(bytes)) throw new Error('Export verification failed.');
  });
}

module.exports = { requireLocal, replacementMetadata, verifyReplacement, writeArtifact, read, save, assertSaveFormat, checked, serialize, relocate, list, search, atomicWrite, decode, encode, syncDirectory, localImage, localDocument, inspect };
