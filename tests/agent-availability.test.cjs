// Isolated native socket and protected record, with a synthetic OS key service.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {createInterface} = require('node:readline');
const {createAvailability} = require('../electron/agent-availability.cjs');
const {createAgent} = require('../electron/agent.cjs');
const {resolveProfile} = require('../electron/agent-profile.cjs');
const {privateRecords} = require('../electron/private-records.cjs');
const {openProtection} = require('../electron/profile-protection.cjs');

const record = 'local-agent-listener';
const waves = ['A','B','C','D'];
async function fixture(t){
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'ha-'));
  const safeStorage={
    isEncryptionAvailable:()=>true,
    encryptString:value=>Buffer.from(value),
    decryptString:buffer=>buffer.toString()
  };
  const protection=await openProtection({profile,safeStorage,platform:'darwin'});
  const records=privateRecords(profile,protection);
  const active=[];
  t.after(async()=>{
    for(const instance of active)await instance.interrupt();
    await fs.rm(profile,{recursive:true,force:true});
  });
  function make(store=records){
    const agent=createAgent({candidateC:true,send:()=>assert.fail('Unexpected agent request'),
      murage:{profile,command:process.execPath,adapter:path.resolve(__dirname,'../scripts/murage-stdio.cjs')}});
    const availability=createAvailability(agent,store);
    active.push(availability);
    return {agent,...availability};
  }
  return {profile,records,make};
}
test('listening opt-in restores only offered tools on a fresh private socket', {timeout:12000,skip:process.platform==='win32'}, async t=>{
  const {profile,records,make}=await fixture(t);
  const first=make();
  await first.restore();
  assert.equal(first.ipc.status().enabled,false);
  assert.equal(first.ipc.status().resumeListening,false);
  await first.ipc.start({waves});
  await first.interrupt();
  assert.equal(await records.load(record),null);
  await first.restore();
  assert.equal(first.ipc.status().enabled,false);
  await first.ipc.start({waves,resumeListening:true});
  assert.equal(await records.load(record),JSON.stringify(waves));
  assert.ok(!(await fs.readFile(path.join(profile,record+'.sealed'),'utf8')).includes(JSON.stringify(waves)));
  const file=first.agent.jobConfig('Fixture').env.HEARTH_AGENT_PROFILE;
  const {endpoint}=resolveProfile(file);
  const socket=net.createConnection(endpoint);
  socket.on('error',()=>{});
  t.after(()=>socket.destroy());
  const frames=createInterface({input:socket})[Symbol.asyncIterator]();
  socket.write(JSON.stringify({type:'pair',name:'Synthetic'})+'\n');
  const challenge=JSON.parse((await frames.next()).value);
  const peer=first.ipc.status().pending[0].id;
  first.agent.confirm(peer,challenge.code);
  assert.equal(JSON.parse((await frames.next()).value).type,'paired');
  first.agent.grant({client:peer,docId:'fixture',name:'Synthetic.md',start:0,end:4,
    actions:['list','read'],text:'test',revision:0,expiresAt:Date.now()+30000});
  assert.equal(first.ipc.status().grants.length,1);
  await first.interrupt();
  assert.throws(()=>resolveProfile(file));
  assert.equal(first.ipc.status().resumeListening,true);
  assert.equal(first.ipc.status().grants.length,0);
  assert.equal(first.ipc.status().enabled,false);
  assert.deepEqual(first.ipc.status().waves,[]);
  assert.deepEqual(first.ipc.status().rememberedWaves,waves);
  first.ipc.status().rememberedWaves.pop();
  assert.deepEqual(first.ipc.status().rememberedWaves,waves);
  const next=make();
  await next.restore();
  const status=next.ipc.status();
  assert.equal(status.enabled,true);
  assert.equal(status.resumeListening,true);
  assert.deepEqual(status.waves,waves);
  assert.deepEqual(status.rememberedWaves,waves);
  assert.deepEqual([status.pending,status.clients,status.grants],[[],[],[]]);
  assert.equal(next.agent.jobConfig('Fixture').env.HEARTH_AGENT_PROFILE,file);
  assert.notEqual(resolveProfile(file).endpoint,endpoint);
  await next.interrupt();
  await next.restore(); // Same-process Mac activation after the previous window closed.
  assert.equal(next.ipc.status().enabled,true);
  await next.ipc.setResumeListening(false);
  assert.equal(next.ipc.status().enabled,true);
  assert.equal(next.ipc.status().resumeListening,false);
  assert.deepEqual(next.ipc.status().rememberedWaves,[]);
  await next.ipc.setResumeListening(true);
  await next.ipc.stop();
  assert.equal(next.ipc.status().enabled,false);
  assert.equal(next.ipc.status().resumeListening,false);
  assert.deepEqual(next.ipc.status().rememberedWaves,[]);
  assert.equal(await records.load(record),'null');
  await next.restore();
  assert.equal(next.ipc.status().enabled,false);
});
test('malformed, unknown, partial and damaged choices never enable a listener',async t=>{
  const {profile,records,make}=await fixture(t);
  const instance=make();
  for(const raw of ['invalid','["C","C"]','["A","D"]','["D"]','["E"]','{"waves":["A"],"grants":[]}']){
    await records.store(record,raw);
    await instance.restore();
    assert.equal(instance.ipc.status().enabled,false);
    assert.equal(instance.ipc.status().resumeListening,false);
    assert.deepEqual(instance.ipc.status().rememberedWaves,[]);
    assert.match(instance.ipc.status().availabilityError,/unavailable/);
  }
  const file=path.join(profile,record+'.sealed');
  await fs.writeFile(file,'damaged');
  await instance.restore();
  assert.equal(instance.ipc.status().enabled,false);
  assert.match(instance.ipc.status().availabilityError,/unavailable/);
  assert.equal(await fs.readFile(file,'utf8'),'damaged');
});
test('a corrupt preference permits explicitly temporary use without rewriting it',{skip:process.platform==='win32'},async t=>{
  const {profile,make}=await fixture(t);
  const file=path.join(profile,record+'.sealed');
  await fs.writeFile(file,'damaged');
  const instance=make();
  await instance.restore();
  const active=await instance.ipc.start({waves:['B'],resumeListening:false});
  assert.equal(active.enabled,true);
  assert.equal(active.resumeListening,false);
  assert.deepEqual(active.rememberedWaves,[]);
  assert.deepEqual(active.waves,['B']);
  assert.match(active.availabilityError,/unavailable/);
  await instance.ipc.stop();
  assert.equal(instance.ipc.status().enabled,false);
  await instance.restore();
  assert.equal(instance.ipc.status().enabled,false);
  await assert.rejects(instance.ipc.start({waves,resumeListening:true}),/unavailable/);
  assert.equal(instance.ipc.status().enabled,false);
  assert.equal(await fs.readFile(file,'utf8'),'damaged');
});
test('failed opt-out closes current access and reports a settings failure until retried',{skip:process.platform==='win32'},async t=>{
  const {records,make}=await fixture(t);
  let readOnly=false;
  const instance=make({...records,store:async(...args)=>{
    if(readOnly)throw Error('synthetic private exception');
    await records.store(...args);
  }});
  await instance.ipc.start({waves:[],resumeListening:true});
  readOnly=true;
  await assert.rejects(instance.ipc.stop(),/previous startup setting/);
  assert.equal(instance.ipc.status().enabled,false);
  assert.equal(instance.ipc.status().resumeListening,true);
  assert.match(instance.ipc.status().availabilityError,/previous startup setting/);
  readOnly=false;
  await instance.ipc.setResumeListening(false);
  assert.equal(instance.ipc.status().availabilityError,undefined);
  assert.equal(await records.load(record),'null');
});
test('a lock during slow startup cannot reopen the listener afterward',async t=>{
  const {make}=await fixture(t);
  let release,notify;
  const pending=new Promise(resolve=>{release=resolve});
  const reading=new Promise(resolve=>{notify=resolve});
  const instance=make({load:()=>{notify();return pending}});
  const opening=instance.restore();
  await reading;
  const stopped=instance.interrupt();
  release(JSON.stringify(waves));
  await Promise.all([stopped,opening]);
  assert.deepEqual(instance.ipc.status().rememberedWaves,waves);
  assert.equal(instance.ipc.status().enabled,false);
});

test('manual re-enable after lock retains the selected subset and allows narrowing',{skip:process.platform==='win32'},async t=>{
  const {records,make}=await fixture(t);
  const instance=make();
  await instance.ipc.start({waves:['A','C'],resumeListening:true});
  const paused=await instance.interrupt();
  assert.equal(paused.enabled,false);
  assert.deepEqual(paused.waves,[]);
  assert.deepEqual(paused.rememberedWaves,['A','C']);
  const active=await instance.ipc.start({waves:paused.rememberedWaves,resumeListening:true});
  assert.deepEqual(active.waves,['A','C']);
  await instance.interrupt();
  await instance.ipc.start({waves:['C'],resumeListening:true});
  assert.deepEqual(instance.ipc.status().rememberedWaves,['C']);
  assert.equal(await records.load(record),'["C"]');
  await instance.ipc.stop();
  assert.deepEqual(instance.ipc.status().rememberedWaves,[]);
  await instance.restore();
  assert.equal(instance.ipc.status().enabled,false);
});
