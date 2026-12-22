const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { createHash, randomUUID } = require('node:crypto');
const files = require('./files.cjs');
const { withVaultMetadata } = require('./windows-metadata.cjs');

const PURPOSE = 'vault-move-v1';
const LIMIT = 24 * 1024 * 1024;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = stat => stat.dev + ':' + stat.ino;
const conflict = () => Error('VAULT_MOVE_CONFLICT: A file changed. Recovery records and remaining versions were preserved.');
function absent(error) { if (error.code === 'ENOENT') return null; throw error; }
const stat = name => fs.lstat(name, { bigint: true }).catch(absent);

async function snapshot(name) {
  const before = await stat(name);
  if (!before) return null;
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(LIMIT)) throw conflict();
  const item = await files.inspect(name);
  const metadata = await files.replacementMetadata(name);
  const after = await stat(name);
  if (!after || identity(before) !== identity(after) || before.ctimeNs !== after.ctimeNs || after.nlink !== 1n) throw conflict();
  return { ...item, metadata, identity: identity(after), hash: hash(item.bytes) };
}
async function inside(root, name, device) {
  if (typeof name !== 'string' || !path.isAbsolute(name) || path.normalize(name) !== name ||
      !/\.(?:md|markdown)$/i.test(name)) throw Error('Choose a Markdown path within the vault.');
  const relative = path.relative(root, name);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).some(part =>
    !part || part.startsWith('.') || /^(private|trash|node_modules)$/i.test(part))) throw Error('Invalid vault move path.');
  const parent = path.dirname(name);
  if (await fs.realpath(parent) !== parent || (await fs.stat(parent,{bigint:true})).dev !== device) {
    throw Error('Move on the same local vault volume, without path aliases.');
  }
  await files.requireLocal(parent);
}
const equivalent = (a,b) => a && b && a.identity === b.identity && a.hash === b.hash && a.metadata === b.metadata;
const backup = ({bytes,...rest}) => ({...rest,bytes:bytes.toString('base64')});

function createVaultMover({directory,protection,interrupt = async () => {}}) {
  const journal = path.join(directory,'vault-move-v1.sealed');
  async function load() {
    const handle = await fs.open(journal,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(absent);
    if (!handle) return null;
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > LIMIT * 3) throw Error('Invalid vault move record.');
      const value = JSON.parse(protection.open(PURPOSE,await handle.readFile('utf8')));
      if (value?.version !== 1 || typeof value.root !== 'string' || !Array.isArray(value.rows)) throw Error('Invalid vault move record.');
      return value;
    } finally { await handle.close(); }
  }
  async function persist(manifest, replace = true) {
    const text = JSON.stringify(manifest);
    const sealed = protection.seal(PURPOSE,text);
    if (!sealed.startsWith('H1:') || protection.open(PURPOSE,sealed) !== text) throw Error('Protected vault storage unavailable.');
    await files.atomicWrite(journal,sealed,{replace});
  }
  const stageBase = (manifest,row,index) => path.join(path.dirname(row.path),'.hearth-vault-move-' + manifest.id + '-' + index);
  const temporary = (manifest,row,index) => stageBase(manifest,row,index) + (row.tempSuffix ? '-' + row.tempSuffix : '');
  const displaced = (manifest,row,index) => stageBase(manifest,row,index) + '-original';

  async function classify(manifest,row,index) {
    const old = await snapshot(displaced(manifest,row,index));
    const live = await snapshot(row.path);
    if (old && (!row.displacing || !equivalent(old,row.before))) throw conflict();
    if (equivalent(live,row.afterFile)) {
      if (row.before && !old && !manifest.cleaning) throw conflict();
      return 'new';
    }
    if (row.displacing && !live && (old || row.remove && manifest.cleaning)) return 'displaced';
    if (!old && (row.before ? live?.token === row.before.token && equivalent(live,row.before) : !live)) return 'old';
    throw conflict();
  }

  async function displace(manifest,row,index) {
    const original = displaced(manifest,row,index);
    row.displacing = true;
    await persist(manifest);
    if (await classify(manifest,row,index) !== 'old' || await stat(original)) throw conflict();
    await interrupt('before-displace',index);
    // Rename preserves the inode that occupied the public path at this exact
    // instant. Verify that displaced inode before installing anything.
    await fs.rename(row.path,original);
    await files.syncDirectory(path.dirname(row.path));
    await interrupt('displaced',index);
    if (await classify(manifest,row,index) !== 'displaced') throw conflict();
  }

  async function stage(manifest,row,index) {
    let tmp = temporary(manifest,row,index);
    const prior = await stat(tmp);
    if (prior && identity(prior) === row.temp) await fs.unlink(tmp);
    else if (prior) {
      // A process may die between exclusive creation and journaling the new
      // inode. An unregistered name is never removed or reused. Reserve a
      // new generation in the protected manifest before trying again.
      row.tempSuffix = randomUUID();
      delete row.temp;
      delete row.afterFile;
      await persist(manifest);
      tmp = temporary(manifest,row,index);
    }
    const bytes = Buffer.from(row.after,'base64');
    const handle = await fs.open(tmp,'wx',0o600);
    try {
      await interrupt('temp-open',index);
      row.temp = identity(await handle.stat({bigint:true}));
      await persist(manifest);
      await interrupt('temp-identity',index);
      await handle.writeFile(bytes);
      await handle.chmod(row.mode);
      await handle.sync();
      await interrupt('temp-synced',index);
    } finally { await handle.close(); }
    await files.syncDirectory(path.dirname(tmp));
    await files.verifyReplacement(row.metadataSource,tmp);
    const staged = await snapshot(tmp);
    if (staged.identity !== row.temp || staged.hash !== hash(bytes)) throw conflict();
    const { identity: id, hash: digest, metadata } = staged;
    row.afterFile = { identity:id, hash:digest, metadata };
    await persist(manifest);
    await interrupt('staged',index);
    return tmp;
  }
  async function recoverHardlink(manifest,row,index) {
    const live = await stat(row.path);
    if (!live || live.nlink === 1n) return;
    const tmp = temporary(manifest,row,index);
    const staging = await stat(tmp);
    if (live.nlink !== 2n || identity(live) !== row.afterFile?.identity ||
        !staging || identity(staging) !== row.afterFile.identity ||
        hash((await files.inspect(row.path)).bytes) !== row.afterFile.hash) throw conflict();
    await files.syncDirectory(path.dirname(row.path));
    await fs.unlink(tmp);
    await files.syncDirectory(path.dirname(row.path));
  }
  async function finish(manifest, closeProbe) {
    const device = (await fs.stat(manifest.root,{bigint:true})).dev;
    if (await fs.realpath(manifest.root) !== manifest.root || device.toString() !== manifest.device) throw conflict();
    const indexed = manifest.rows.map((row,index)=>({row,index}));
    for (const {row} of indexed) await inside(manifest.root,row.path,device);
    for (const {row,index} of indexed) await recoverHardlink(manifest,row,index);
    for (const {row,index} of indexed) await classify(manifest,row,index);
    const ready = [];
    for (const {row,index} of indexed) {
      const state = await classify(manifest,row,index);
      if (row.remove || state === 'new') continue;
      let tmp = temporary(manifest,row,index);
      const candidate = await stat(tmp);
      if (!candidate || identity(candidate) !== row.temp || !equivalent(await snapshot(tmp),row.afterFile)) {
        if (state !== 'old') throw conflict();
        tmp = await stage(manifest,row,index);
      }
      ready.push({index,row,tmp});
    }
    for (const {row,index} of indexed) await classify(manifest,row,index);
    for (const {index,row,tmp} of ready) {
      const state = await classify(manifest,row,index);
      if (!equivalent(await snapshot(tmp),row.afterFile)) throw conflict();
      if (state === 'old') {
        await files.verifyReplacement(row.metadataSource,tmp);
        if (row.before) await displace(manifest,row,index);
      }
      if (await classify(manifest,row,index) !== (row.before ? 'displaced' : 'old')) throw conflict();
      // Exclusive link cannot overwrite a file created after displacement.
      await interrupt('before-install',index);
      await fs.link(tmp,row.path).catch(error => { if (error.code === 'EEXIST') throw conflict(); throw error; });
      await interrupt('linked',index);
      await files.syncDirectory(path.dirname(row.path));
      await fs.unlink(tmp);
      await files.syncDirectory(path.dirname(row.path));
      if (await classify(manifest,row,index) !== 'new') throw conflict();
      await interrupt('written',index);
    }
    const sourceIndex = manifest.rows.length-1;
    const source = manifest.rows[sourceIndex];
    async function verifyAfter() {
      for (const {row,index} of indexed.slice(0,-1)) if (await classify(manifest,row,index) !== 'new') throw conflict();
    }
    await verifyAfter();
    if (await classify(manifest,source,sourceIndex) !== 'displaced') {
      await interrupt('before-remove',sourceIndex);
      await displace(manifest,source,sourceIndex);
      await interrupt('removed',sourceIndex);
    }
    await verifyAfter();
    if (await classify(manifest,source,sourceIndex) !== 'displaced') throw conflict();
    if (!manifest.cleaning) {
      manifest.cleaning = true;
      await persist(manifest);
      await interrupt('before-cleanup',sourceIndex);
    }
    for (const {row,index} of indexed) {
      if (!row.before) continue;
      const oldPath = displaced(manifest,row,index);
      const old = await snapshot(oldPath);
      if (!old) continue;
      if (!equivalent(old,row.before)) throw conflict();
      await fs.unlink(oldPath);
      await files.syncDirectory(path.dirname(oldPath));
      await interrupt('cleaned',index);
    }
    await verifyAfter();
    // Keep the recovery record until the worker has confirmed a clean exit.
    if (closeProbe) await closeProbe();
    await fs.unlink(journal);
    await files.syncDirectory(directory);
    return {id:manifest.id,destination:manifest.rows[0].path};
  }

  async function readRecoveryVersion(file) {
    const handle = await fs.open(file,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(absent);
    if (!handle) return null;
    try {
      const a = await handle.stat({bigint:true});
      if (!a.isFile() || a.size > BigInt(LIMIT)) throw conflict();
      const data = await handle.readFile();
      const b = await handle.stat({bigint:true});
      if (a.ctimeNs !== b.ctimeNs || a.size !== b.size || data.length !== Number(a.size)) throw conflict();
      return data;
    } finally { await handle.close(); }
  }
  async function exportConflict(root,chosenDirectory) {
    return files.serialize(journal,async () => {
      const manifest = await load();
      if (!manifest || manifest.root !== root) throw Error('No pending move for this vault.');
      const isWithin = (parent,child) => {
        const relative = path.relative(parent,child);
        return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..'+path.sep));
      };
      const profileDirectory = await fs.realpath(directory);
      if (!path.isAbsolute(chosenDirectory) || await fs.realpath(chosenDirectory) !== chosenDirectory ||
          isWithin(root,chosenDirectory) || isWithin(profileDirectory,chosenDirectory) ||
          (await fs.readdir(chosenDirectory)).length) throw Error('Choose an empty folder outside the vault and protected profile.');
      await files.requireLocal(chosenDirectory);
      const entries = [], outputs = [];
      let total = 0;
      for (const [index,row] of manifest.rows.entries()) {
        const versions = [
          ['reviewed',row.before && Buffer.from(row.before.bytes,'base64')],
          ['proposed',row.after && Buffer.from(row.after,'base64')],
        ];
        const liveVersions = [['current',row.path],['displaced',displaced(manifest,row,index)],['staged',temporary(manifest,row,index)]];
        const parent = path.dirname(row.path);
        const accessible = await fs.realpath(parent).catch(() => null) === parent;
        const unavailable = [];
        for (const [kind,file] of liveVersions) {
          if (!accessible) { unavailable.push(kind); continue; }
          try { versions.push([kind,await readRecoveryVersion(file)]); }
          catch { unavailable.push(kind); }
        }
        const exported = [];
        for (const [kind,bytes] of versions) {
          if (!bytes) continue;
          total += bytes.length;
          if (total > LIMIT * 4) throw Error('The recovery export exceeds its size limit.');
          const filename = String(index+1).padStart(3,'0') + '-' + kind + '.md';
          outputs.push({filename,bytes});
          exported.push({kind,filename,sha256:hash(bytes)});
        }
        entries.push({path:path.relative(root,row.path),versions:exported,unavailable});
      }
      for (const {filename,bytes} of outputs) {
        await files.atomicWrite(path.join(chosenDirectory,filename),bytes,{mode:0o600,replace:false});
      }
      await files.atomicWrite(path.join(chosenDirectory,'recovery.json'),JSON.stringify({version:1,id:manifest.id,entries},null,2),{mode:0o600,replace:false});
      return {id:manifest.id,files:outputs.length+1};
    });
  }

  function move({root,source,destination,repairs}) {
    return files.serialize(journal,() => withVaultMetadata(async closeProbe => {
      if (await load()) throw Error('Resolve the pending vault move first.');
      if (await fs.realpath(root) !== root) throw Error('Open the canonical vault folder first.');
      const device = (await fs.stat(root,{bigint:true})).dev;
      if (!Array.isArray(repairs) || repairs.length > 100) throw Error('Review at most 100 dependent notes per move.');
      const nameKey = value => value.normalize().toLowerCase();
      const paths = [destination,source.path,...repairs.filter(item => item.snapshot.path !== source.path).map(item => item.snapshot.path)];
      if (new Set(paths.map(nameKey)).size !== paths.length ||
          new Set(repairs.map(item => nameKey(item.snapshot.path))).size !== repairs.length) throw Error('Vault move paths overlap.');
      for (const name of paths) await inside(root,name,device);
      const checked = async item => {
        const live = await snapshot(item.path);
        if (!live || live.token !== item.token || !(live.mode & 0o222)) throw conflict();
        return live;
      };
      const original = await checked(source);
      if (await snapshot(destination)) throw conflict();
      const replacements = [];
      let moved = original.bytes;
      for (const {snapshot: reviewed,text} of repairs) {
        const old = await checked(reviewed);
        if (typeof text !== 'string' || Buffer.byteLength(text) > LIMIT) throw Error('A repair exceeds the recovery limit.');
        const after = files.encode(text,reviewed.encoding);
        if (reviewed.path === source.path) moved = after;
        else if (!old.bytes.equals(after)) replacements.push({
          path:reviewed.path,metadataSource:reviewed.path,mode:old.mode,before:backup(old),after:after.toString('base64'),
        });
      }
      const rows = [
        {path:destination,metadataSource:source.path,mode:original.mode,after:moved.toString('base64')},
        ...replacements,{path:source.path,before:backup(original),remove:true},
      ];
      const total = rows.reduce((n,r) => n + Buffer.byteLength(r.before?.bytes || '', 'base64') +
        Buffer.byteLength(r.after || '', 'base64'),0);
      if (total > LIMIT) throw Error('This vault move exceeds the recovery limit.');
      const manifest = {version:1,id:randomUUID(),device:device.toString(),root,rows,removing:false};
      await persist(manifest,false);
      await interrupt('prepared',0);
      return finish(manifest, closeProbe);
    }));
  }

  return {
    move,exportConflict,
    recover: root => files.serialize(journal,async () => {
      const manifest = await load();
      return manifest?.root === root ? withVaultMetadata(closeProbe => finish(manifest, closeProbe)) : null;
    }),
    pending: root => files.serialize(journal,async () => (await load())?.root === root),
    blockedPaths: () => files.serialize(journal,async () => (await load())?.rows.map(row => row.path) ?? []),
  };
}

module.exports = {createVaultMover};
