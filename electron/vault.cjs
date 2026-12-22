const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const files = require('./files.cjs');
const { createHash } = require('node:crypto');
const excluded = name => name.startsWith('.') || /^(private|trash|node_modules)$/i.test(name);
const kindOf = name => /\.(?:png|jpe?g|gif|webp)$/i.test(name) ? 'image'
  : /\.(?:md|markdown)$/i.test(name) ? 'note' : null;

function metadata(text) {
  const aliases = [];
  const links = [];
  let fence = '';
  let yaml = false;
  let aliasField = false;
  for (const [index, line] of text.split(/\r\n|\r|\n/).entries()) {
    if (!index && line.trim() === '---') { yaml = true; continue; }
    if (yaml && /^(---|\.\.\.)\s*$/.test(line)) { yaml = false; continue; }
    const marker = line.match(/^ {0,3}([\x60]{3,}|~{3,})(.*)$/);
    if (!yaml && marker) {
      if (!fence) fence = marker[1];
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = '';
      continue;
    }
    if (fence || (!yaml && /^(?: {4}|\t)/.test(line))) continue;
    if (yaml) {
      const field = line.match(/^([\w-]+):\s*(.*)$/);
      if (field) aliasField = /^aliases?$/i.test(field[1]);
      const value = aliasField && (field ? field[2] : line.match(/^\s*-\s+(.+)$/)?.[1]);
      if (value) {
        const values = value.startsWith('[') && value.endsWith(']')
          ? value.slice(1, -1).match(/"[^"]*"|'[^']*'|[^,]+/g) ?? [] : [value];
        aliases.push(...values.map(item => item.trim().replace(/^(["'])(.*)\1$/, '$2')).filter(Boolean));
      }
    }

    const readable = yaml ? line : line.replace(/([\x60]+)[^\x60]*?\1/g, match => ' '.repeat(match.length));
    const add = (target, embed, offset, syntax, column) => {
      if (target && !/^(?:[a-z][\w+.-]*:|\/\/)/i.test(target)) {
        const start = Math.max(0, offset - 48);
        links.push({ target, embed, syntax, column, line: index + 1, context: line.slice(start, start + 180).trim() });
      }
    };
    for (const match of readable.matchAll(/(?<!\\)(!?)\[\[((?:\\.|[^\]\\])+)\]\]/g)) {
      const target = match[2].split(/\\?\|/, 1)[0].replace(/\\([\[\]\\])/g, '$1').trim();
      add(target, !!match[1], match.index, 'wiki', match.index + match[1].length + 2);
    }
    for (const match of readable.matchAll(/(?<![\\\[])(!?)\[[^\]]*\]\(\s*(?:<([^>]+)>|((?:\\.|[^\s()\\])+(?:\([^()]*\)(?:\\.|[^\s()\\])*)*))(?=\s|\))/gd)) {
      add((match[2] ?? match[3]).replace(/\\([() ])/g, '$1'), !!match[1], match.index, 'markdown', (match.indices[2] ?? match.indices[3])[0]);
    }
  }
  return { aliases: [...new Set(aliases)], links, digest: createHash('sha256').update(text).digest('hex') };
}

async function vetted(file, base, kind) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw new Error('Select an indexed vault file.');
  const relative = path.relative(base, file);
  const parts = relative.split(path.sep);
  if (!relative || path.isAbsolute(relative) || parts[0] === '..' || parts.some(excluded) || kindOf(file) !== kind)
    throw new Error('This path is outside the allowed vault files.');
  let candidate = base;
  for (const [index, part] of parts.entries()) {
    candidate = path.join(candidate, part);
    const stat = await fs.lstat(candidate);
    if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory()))
      throw new Error('Vault access only supports regular files and directories.');
  }
  if (await fs.realpath(candidate) !== candidate) throw new Error('The vault path changed.');
  return candidate;
}

// Bind saved source choices to the indexed file, even after a byte-identical replacement.
const identities = new WeakMap();
const directories = new WeakMap();
const revisions = new WeakMap();
const identity = stat => [stat.dev,stat.ino,stat.birthtimeNs].join(':');
const revisionStamp = stat => [identity(stat),stat.mtimeNs,stat.ctimeNs,stat.size].join(':');

async function noteText(file, base, indexed, expected) {
  const candidate = await vetted(file, base, 'note');
  const fd = await fs.open(candidate, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await fd.stat({bigint:true});
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('Note exceeds the vault indexing and preview limit.');
    if (expected && identity(stat)!==expected) throw Error('The selected note changed. Refresh the vault.');
    if (indexed) {
      identities.set(indexed,identity(stat));
      revisions.set(indexed,revisionStamp(stat));
    }
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('Note changed during the read.');
      offset += bytesRead;
    }
    // An in-place edit during the read can preserve the original file identity.
    if (expected && revisionStamp(await fs.lstat(candidate,{bigint:true}))!==revisionStamp(stat))
      throw Error('The selected note changed. Refresh the vault.');
    return files.decode(bytes).text;
  } finally { await fd.close(); }
}

// A bounded, disposable filter for the last saved index. This stays in the
// main process. Re-read matching files through the vault guard before display.
const searchKeys = new WeakMap()
function hash3(a,b,c){
  return ((a*257+b)*257+c)&32767
}
function indexTerms(note,text) {
  const bits=new Uint32Array(1024)
  const normalized=text.toLowerCase()
  let a=normalized.charCodeAt(0),b=normalized.charCodeAt(1)
  for(let i=2;i<normalized.length;i++){
    const c=normalized.charCodeAt(i),h=hash3(a,b,c)
    a=b;b=c
    bits[h>>>5]|=1<<(h&31)
  }
  searchKeys.set(note,bits)
}
function candidateFilter(query){
  const term=query.toLowerCase()
  if(term.length<3 || /^(tag|property):/.test(term))return ()=>true
  const hashes=Array.from({length:Math.min(term.length-2,48)},(_,i)=>hash3(term.charCodeAt(i),term.charCodeAt(i+1),term.charCodeAt(i+2)))
  return file=>{
    const bits=searchKeys.get(file)
    return !bits || hashes.every(h=>bits[h>>>5]&(1<<(h&31)))
  }
}

async function index(base) {
  const files = [];
  const failures = [];
  const stamps = new Map();
  const fail = (file, error) => failures.push({ path: file, message: error.code ?? error.message });
  // Read ahead by at most eight entries. Consume in traversal order so failures
  // and the search coverage limit are independent of filesystem scheduling.
  const pending = [];
  async function consume() {
    const {item,text,error} = await pending.shift();
    if (error) { fail(item.path,error); return; }
    try {
      const entry=text===null?{aliases:[],links:[]}:metadata(text);
      files.push(Object.assign(item,entry));
      if(text!==null && files.length<=16384)indexTerms(item,text);
    } catch (error) { fail(item.path,error); }
  }
  async function flush() {
    while (pending.length) await consume();
  }
  async function walk(directory) {
    try {
      if (await fs.realpath(directory) !== directory) throw new Error('Directory changed while indexing.');
      const stat = await fs.lstat(directory,{bigint:true});
      stamps.set(directory,identity(stat)+':'+stat.mtimeNs);
      for (const child of await fs.readdir(directory, { withFileTypes: true })) {
        if (excluded(child.name) || child.isSymbolicLink()) continue;
        const file = path.join(directory, child.name);
        if (child.isDirectory()) { await flush(); await walk(file); continue; }
        const kind = child.isFile() && kindOf(file);
        if (!kind) continue;
        const item={ path:file, relative:path.relative(base,file).split(path.sep).join('/'), name:child.name, kind };
        const read=kind==='note'?noteText(file,base,item):Promise.resolve(null);
        pending.push(read.then(text=>({item,text}),error=>({item,error})));
        if (pending.length === 8) await consume();
      }
      await flush();
    } catch (error) { if (directory === base) throw error; fail(directory, error); }
  }
  await walk(base);
  files.sort((a, b) => a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0);
  const result={ root:base, files, failures };
  directories.set(result,stamps);
  return result;
}

function searchLines(text, query, names, visit, literal = false) {
  const filter = !literal && query.match(/^(tag|property):(\S+)(?:\s+(.*))?$/i);
  const needle = (filter ? filter[3] ?? '' : query).toLowerCase();
  const lines = text.split(/\r\n|\n|\r/);
  const end = lines[0]?.trim() === '---' ? lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line)) : -1;
  let matchLine = -1;
  let fence = '';
  let field = '';
  const mentions = names?.filter(Boolean).map(name => new RegExp('(?<![\\p{L}\\p{N}_])' + name.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_])', 'iu'));
  if (filter) {
    const tag = filter[1].toLowerCase() === 'tag';
    const [key, value] = filter[2].toLowerCase().split('=');
    const target = key.replace(/^#/, '');
    matchLine = lines.findIndex((line, i) => {
      const lower = line.toLowerCase();
      if (i > 0 && i < end) {
        const pair = lower.match(/^([\w-]+):\s*(.*)$/);
        if (pair) field = pair[1];
        if (pair || /^\s*-\s/.test(line)) {
          const values = (pair ? pair[2] : lower.replace(/^\s*-\s*/, '')).split(',').map(v => v.replace(/[\[\]"']/g, '').trim());
          return tag ? /^tags?$/.test(field) && values.some(v => v.replace(/^#/, '') === target)
            : field === key && (!value || values.includes(value));
        }
      }
      return tag && i > end && (lower.match(/(?:^|\s)#[\p{L}\p{N}_/-]+/gu) ?? []).some(v => v.trim() === '#' + target);
    });
    if (matchLine < 0) return;
  }
  for (const [i, line] of lines.entries()) {
    let pos;
    if (mentions) {
      if (i <= end) continue;
      const marker = line.match(/^ {0,3}(\x60{3,}|~{3,})/);
      if (marker) {
        if (!fence) fence = marker[1];
        else if (marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = '';
        continue;
      }
      if (fence || /^(?: {4}|\t)/.test(line)) continue;
      const plain = line.replace(/\x60[^\x60]*\x60|!?\[\[[^\]]*\]\]|!?\[[^\]]*\]\([^)]*\)/g, m => ' '.repeat(m.length));
      pos = -1;
      for (const name of mentions) {
        pos = plain.search(name);
        if (pos >= 0) break;
      }
    } else pos = needle ? line.toLowerCase().indexOf(needle) : i === matchLine ? 0 : -1;
    if (pos < 0) continue;
    const from = Math.max(pos - 38, 0);
    if (!visit(i + 1, (from ? '…' : '') + line.slice(from, from + 150).trim() + (line.length > from + 150 ? '…' : ''))) break;
  }
}

function createVault(chooseRoot) {
  let root;
  let generation = 0;
  let searchVersion = 0;
  let discoveryVersion = 0;
  let inventory = [];
  let stamps, rootIdentity, failures;
  function cancelDiscovery() { discoveryVersion++; }
  function remember(result) {
    stamps = directories.get(result);
    failures = result.failures;
    inventory = result.files.filter(file => file.kind === 'note');
    searchVersion++;
    cancelDiscovery();
    return result;
  }
  async function guard(operation) {
    if (!root) throw new Error('Open a vault first.');
    const current = generation;
    const result = await operation(root);
    if (current !== generation) throw new Error('The open vault changed.');
    return result;
  }

  return {
    hasRoot:()=>!!root,
    // Main process only, never registered as a renderer method.
    projectContext() {
      if (!root) throw Error('Open a vault first.');
      const notes=inventory, revision=generation, folders=stamps;
      return {
        root,notes,failures,rootIdentity,
        current:()=>revision===generation && inventory===notes,
        async sameFile(note) {
          return identities.get(note)===identity(await fs.lstat(note.path,{bigint:true}));
        },
        async inventoryChanged(cancelled=()=>false) {
          // Directory timestamps miss in-place edits. Inspect metadata only,
          // bounded to 32 outstanding stats, and yield between batches.
          const stale=()=>revision!==generation || inventory!==notes || cancelled();
          const stat=file=>fs.lstat(file,{bigint:true}).catch(()=>null);
          for (const [dir,stamp] of folders) {
            if(stale()) return true;
            const current=await stat(dir);
            if(!current || identity(current)+':'+current.mtimeNs!==stamp)return true;
          }
          for(let i=0;i<notes.length;i+=32){
            if(stale())return true;
            const batch=notes.slice(i,i+32);
            const stats=await Promise.all(batch.map(note=>stat(note.path)));
            if(stats.some((s,j)=>!s || revisions.get(batch[j])!==revisionStamp(s)))return true;
          }
          return false;
        },
      };
    },
    async open(authorizedRoot) {
      if (authorizedRoot !== undefined) {
        if (!root || authorizedRoot !== root) throw new Error('Choose this vault through the native folder picker.');
        cancelDiscovery();
        return guard(index).then(remember);
      }
      cancelDiscovery();
      const current = ++generation;
      const selected = await chooseRoot();
      if (!selected) return null;
      const stat = await fs.lstat(selected);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Choose a regular vault folder.');
      const base = await fs.realpath(selected);
      const chosenIdentity=identity(await fs.lstat(base,{bigint:true}));
      const result = await index(base);
      if (current !== generation) throw new Error('The open vault changed.');
      rootIdentity = chosenIdentity;
      root = base;
      return remember(result);
    },
    refresh() {
      cancelDiscovery();
      return guard(index).then(remember);
    },
    search: (expectedRoot, query, unlinkedPath, offset = 0) => guard(async base => {
      if (base !== expectedRoot || typeof query !== 'string' || (!query.trim() && !unlinkedPath)
          || !Number.isSafeInteger(offset) || offset < 0) throw new Error('Check the vault and search terms.');
      const source = unlinkedPath ? inventory.find(file => file.path === unlinkedPath) : null;
      if (unlinkedPath && !source) throw new Error('Refresh the vault to search for mentions.');
      const names = source ? [source.name.replace(/\.(?:md|markdown)$/i, ''), ...source.aliases] : null;
      const version = ++searchVersion;
      const hits = [];
      let skipped = 0;
      let cursor = 0;
      const couldMatch=candidateFilter(query.trim());
      for (const file of inventory) {
        if(!source&&!couldMatch(file))continue;
        if (file === source) continue;
        if (version !== searchVersion) throw new Error('Search superseded.');
        let text;
        try { text = await noteText(file.path, base); }
        catch { skipped++; continue; }
        searchLines(text, query.trim(), names, (line, context) => {
          if (cursor++ >= offset) hits.push({path:file.path, line, context});
          return hits.length <= 60;
        });
        if (hits.length > 60) break;
      }
      return { hits: hits.slice(0,60), more: hits.length > 60, skipped };
    }),
    discover: (expectedRoot, query, verifyAvailable = () => {}) => guard(async base => {
      if (base !== expectedRoot || typeof query !== 'string' || query.length > 512 || !query.trim())
        throw new Error('Check the vault and search terms.');
      const term = query.trim();
      const property = /^property:/i.test(term);
      if (property && !/^property:[\w-]+=[^\s=]+$/i.test(term))
        throw new Error('Use property:key=value to search note properties.');
      const version = ++discoveryVersion;
      const notes = inventory;
      const chosenIdentity = rootIdentity;
      const checkCurrent = () => {
        if (version !== discoveryVersion || notes !== inventory || chosenIdentity !== rootIdentity)
          throw new Error('Discovery superseded.');
      };
      const checkRoot = async () => {
        const stat = await fs.lstat(base, {bigint:true});
        checkCurrent();
        if (!stat.isDirectory() || identity(stat) !== chosenIdentity)
          throw new Error('The vault folder changed. Open the vault again.');
      };
      await checkRoot();
      checkCurrent();
      const couldMatch = candidateFilter(term);
      const hits = [];
      let skipped = failures.length;
      for (const file of notes) {
        if (!couldMatch(file)) continue;
        checkCurrent();
        let text;
        try {
          verifyAvailable(file.path);
          const expected = identities.get(file);
          if (!expected || !file.digest) throw new Error('Refresh the vault.');
          text = await noteText(file.path, base, undefined, expected);
          verifyAvailable(file.path);
          if (text.length > 131072 || createHash('sha256').update(text).digest('hex') !== file.digest)
            throw new Error('The note changed or exceeds the comparison limit.');
        } catch {
          checkCurrent();
          skipped++;
          continue;
        }
        checkCurrent();
        searchLines(text, term, null, () => {
          hits.push({path:file.path, reason:property ? 'Property' : 'Text'});
          return false;
        }, !property);
        if (hits.length > 60) break;
      }
      await checkRoot();
      checkCurrent();
      return {hits:hits.slice(0,60), more:hits.length > 60, skipped};
    }),
    cancelDiscovery,
    close() { stamps=failures=rootIdentity=undefined; inventory = []; searchVersion++; cancelDiscovery(); root = undefined; generation++; },
    read: file => guard(async base => {
      const candidate = await vetted(file, base, 'note');
      const { bytes, token, linkIdentity } = await files.inspect(candidate);
      await vetted(candidate, base, 'note');
      return { path: candidate, token, linkIdentity, ...files.decode(bytes) };
    }),
    evidence: (expectedRoot,file,digest) => guard(async base=>{
      const source=inventory.find(item=>item.path===file)
      if(base!==expectedRoot||!source||!digest||source.digest!==digest)
        throw Error('Vault selection changed. Refresh the vault and choose sources again.')
      const expected=identities.get(source)
      if(!expected)throw Error('Vault selection changed. Refresh the vault.')
      const text=await noteText(file,base,undefined,expected)
      if(text.length>131072)throw Error('Choose a smaller note (up to 131,072 characters).')
      if(!inventory.includes(source)||createHash('sha256').update(text).digest('hex')!==digest)
        throw Error('A selected note changed. Refresh the vault and choose sources again.')
      return text
    }),
    preview: file => guard(async base => {
      const text = await noteText(file, base);
      return text.length > 6000 ? text.slice(0, 6000) + '\n…' : text;
    }),
    image: file => guard(async base => {
      const candidate = await vetted(file, base, 'image');
      const relative = path.relative(base, candidate).split(path.sep).map(encodeURIComponent).join('/');
      const preview = await files.localImage(path.join(base, 'preview.md'), relative);
      await vetted(candidate, base, 'image');
      return preview;
    }),
  };
}

module.exports = { createVault, metadata };
