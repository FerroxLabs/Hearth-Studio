const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const {publish,clear,resolveProfile} = require('../electron/agent-profile.cjs');

async function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'hp-')));
  const profile = path.join(root,'profile');
  fs.mkdirSync(profile);
  const servers = [];
  t.after(async () => {
    for (const server of servers) {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(root,{recursive:true,force:true});
  });
  async function socket(name) {
    const directory = path.join(root,name);
    fs.mkdirSync(directory,{mode:0o700});
    const endpoint = path.join(directory,'ipc');
    const server = net.createServer(peer => peer.end());
    servers.push(server);
    await new Promise((resolve,reject) => server.once('error',reject).listen(endpoint,resolve));
    fs.chmodSync(endpoint,0o600);
    return {endpoint,server};
  }
  return {root,profile,socket};
}

const options = {skip:process.platform==='win32'};

test('copy path survives listener replacement, stale stop and final stop',options,async t => {
  const {profile,socket} = await fixture(t);
  const old = await socket('old');
  const next = await socket('new');
  const file = publish(profile,old.endpoint,[]);
  assert.equal(path.isAbsolute(file),true);
  assert.equal(fs.statSync(file).mode & 0o777,0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777,0o700);
  assert.deepEqual(resolveProfile(file),{endpoint:old.endpoint,waves:[]});
  assert.equal(publish(profile,next.endpoint,['A','C']),file);
  assert.equal(clear(profile,old.endpoint),false);
  assert.deepEqual(resolveProfile(file),{endpoint:next.endpoint,waves:['A','C']});
  assert.deepEqual(JSON.parse(fs.readFileSync(file,'utf8')),{endpoint:next.endpoint,waves:['A','C']});
  assert.equal(clear(profile,next.endpoint),true);
  assert.equal(fs.existsSync(file),false);
  assert.throws(() => resolveProfile(file),/unavailable/);
  assert.equal(publish(profile,next.endpoint,['A','B','C']),file);
  await new Promise(resolve => next.server.close(resolve));
  assert.throws(() => resolveProfile(file),/unavailable/);
});

test('refuses loose modes, symlinks, regular endpoints and invalid descriptor contents',options,async t => {
  const {root,profile,socket} = await fixture(t);
  const {endpoint} = await socket('live');
  const file = publish(profile,endpoint,['B']);
  const directory = path.dirname(file);
  const valid = fs.readFileSync(file,'utf8');
  const reject = () => assert.throws(() => resolveProfile(file),/unavailable/);
  fs.chmodSync(file,0o644); reject();
  assert.throws(() => publish(profile,endpoint,[]));
  fs.chmodSync(file,0o600);
  fs.chmodSync(directory,0o755); reject();
  fs.chmodSync(directory,0o700);
  fs.chmodSync(endpoint,0o666); reject();
  fs.chmodSync(endpoint,0o600);
  fs.chmodSync(path.dirname(endpoint),0o755); reject();
  fs.chmodSync(path.dirname(endpoint),0o700);
  for (const waves of [['D'],['A','A'],false]) {
    assert.throws(() => publish(profile,endpoint,waves));
    fs.writeFileSync(file,JSON.stringify({endpoint,waves})); reject();
  }
  fs.writeFileSync(file,JSON.stringify({endpoint,waves:[],secret:'synthetic'})); reject();
  fs.writeFileSync(file,JSON.stringify({endpoint:file,waves:[]})); reject();
  const alias = path.join(path.dirname(endpoint),'alias');
  fs.symlinkSync(endpoint,alias);
  assert.throws(() => publish(profile,alias,[]));
  fs.writeFileSync(file,JSON.stringify({endpoint:alias,waves:[]})); reject();
  fs.writeFileSync(file,valid);
  const backup = path.join(root,'backup');
  fs.renameSync(file,backup);
  fs.symlinkSync(backup,file); reject();
  assert.throws(() => publish(profile,endpoint,[]));
  fs.unlinkSync(file);
  fs.renameSync(backup,file);
  const moved = path.join(root,'moved');
  fs.renameSync(directory,moved);
  fs.symlinkSync(moved,directory); reject();
  assert.throws(() => publish(profile,endpoint,[]));
});
