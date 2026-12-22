// Disposable local peers only. Never log challenge payloads or socket settings.
const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {createInterface}=require('node:readline')
const {setTimeout:delay}=require('node:timers/promises')
const {createAgent}=require('../electron/agent.cjs')

async function session(t){
  const requests=[]
  const studio=createAgent({send:request=>{
    requests.push(request)
    queueMicrotask(()=>studio.reply(request.id,true))
  }})
  t.after(()=>studio.stop())
  await studio.start({waves:['A']})
  const socket=net.createConnection(studio.config('Fixture').env.HEARTH_AGENT_SOCKET)
  t.after(()=>socket.destroy())
  const lines=createInterface({input:socket})[Symbol.asyncIterator]()
  const receive=async()=>JSON.parse((await lines.next()).value)
  const write=value=>socket.write(JSON.stringify(value)+'\n')
  write({type:'pair',name:'PRIVATE_CLIENT'})
  const challenge=await receive()
  const client=studio.status().pending[0].id
  studio.confirm(client,challenge.code)
  assert.equal((await receive()).type,'paired')
  let seq=0
  const rpc=(method,params)=>{
    write({jsonrpc:'2.0',id:++seq,method,params})
    return receive()
  }
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{experimental:{hearth:{version:'2.0',waves:['A'],job:true}}}})
  const tool=(name,args={})=>rpc('tools/call',{name,arguments:args})
  const announce=params=>write({jsonrpc:'2.0',method:'notifications/hearth/share_wait',params})
  const labels=()=>studio.status().timings.map(item=>item.label)
  return {studio,client,requests,tool,announce,rpc,labels}
}

test('actual wait, staging, review and disconnect events exclude private metadata',{timeout:10000},async t=>{
  const {studio,client,requests,tool,announce,rpc,labels}=await session(t)
  const until=Date.now()+30000
  announce({until})
  await tool('list_shared_documents')
  await delay(20)
  await tool('list_shared_documents')
  assert.deepEqual(labels(),['Waiting for selections','Paired','Pairing requested'])
  const text='PRIVATE_DOCUMENT'
  const grant=studio.grant({client,shareUntil:until,docId:'PRIVATE_ID',name:'PRIVATE_TITLE.md',
    text,revision:0,start:0,end:text.length,expiresAt:Date.now()+60000,actions:['list','read','propose','get_operation_status']})
  assert.equal(labels()[0],'Selection staged')
  studio.finishSharing(client,until)
  assert.equal(labels()[0],'Job started')
  assert.ok(studio.status().timings[0].durationMs>=10)
  await tool('list_shared_documents')
  announce({until:0})
  await rpc('ping',{})
  assert.equal(labels()[0],'Shared items listed')
  // Let the native rolling request window drain before issuing more calls.
  await delay(1050)
  const grantId=grant.id
  await tool('read_range',{grantId})
  assert.equal(labels()[0],'Read range')
  await tool('PRIVATE_UNKNOWN')
  assert.equal(labels()[0],'Read range')
  assert.ok((await tool('read_range',{grantId:'PRIVATE_MISSING'})).error)
  assert.equal(labels()[0],'Read range failed')
  assert.ok((await tool('propose_edit',{grantId,operationId:'PRIVATE_OPERATION',revision:0,start:0,end:text.length,
    expected:text,replacement:'PRIVATE_CHANGE'})).result)
  assert.ok(labels().includes('Review queued'))
  assert.ok(!labels().includes('Review applied'))
  studio.decision(requests[0].id,'applied',1)
  assert.equal(labels()[0],'Review applied')
  studio.revoke(grantId)
  await studio.stop()
  assert.deepEqual(labels().slice(0,2),['Disconnected','Grant revoked'])
  const {timings}=studio.status()
  assert.ok(!JSON.stringify(timings).includes('PRIVATE'))
  for(const item of timings){
    assert.equal(item.client,client.slice(0,8))
    assert.ok(Number.isSafeInteger(item.at)&&item.at>0)
    if('durationMs' in item)assert.ok(Number.isSafeInteger(item.durationMs)&&item.durationMs>=0)
    assert.ok(Object.keys(item).every(key=>['label','at','durationMs','client'].includes(key)))
  }
  timings[0].label='PRIVATE'
  assert.equal(labels()[0],'Disconnected')
})

test('wait timeout, retry, cancellation and disconnect have distinct outcomes',{timeout:10000},async t=>{
  const {studio,client,announce,rpc,labels}=await session(t)
  announce({until:Date.now()+30000})
  announce({until:0,expired:true})
  announce({until:Date.now()+30000})
  announce({until:0,cancelled:true})
  announce({until:Date.now()+30000})
  await rpc('ping',{})
  studio.disconnect(client)
  assert.deepEqual(labels().slice(0,7),['Disconnected','Wait ended on disconnect','Waiting for selections',
    'Sharing cancelled','Waiting for selections again','Sharing timed out','Waiting for selections'])
})

test('timing history is limited to the most recent fifty events',{timeout:10000},async t=>{
  const {studio,client,announce,rpc}=await session(t)
  const until=Date.now()+30000
  announce({until})
  await rpc('ping',{})
  for(let i=0;i<30;i++){
    const grant=studio.grant({client,shareUntil:until,docId:'fixture',name:'fixture.md',
      text:'a',revision:0,start:0,end:1,expiresAt:Date.now()+60000,actions:['list','read']})
    studio.revoke(grant.id)
  }
  assert.equal(studio.status().timings.length,50)
  assert.equal(studio.status().timings[0].label,'Grant revoked')
})
