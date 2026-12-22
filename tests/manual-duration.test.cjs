// Only the fixture's own listener and peers. Advance the grant clock without
// altering transport, review or test timeouts or touching the open app.
const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')
const {createInterface} = require('node:readline')
const {createAgent} = require('../electron/agent.cjs')

const waves = ['A','B','C','D']
const manual = {duration:'manual',expiresAt:Number.MAX_SAFE_INTEGER}
const wire = grant => ({...grant,expiresAt:null})
const decode = reply => JSON.parse(reply.result.content[0].text)

async function fixture(t) {
  const studio = createAgent({candidateC:true,send:()=>assert.fail('Unexpected change request')})
  const sockets = []
  t.after(async()=>{
    for (const socket of sockets) socket.destroy()
    await studio.stop()
  })
  await studio.start({waves})
  async function connect() {
    const socket = net.createConnection(studio.config('Synthetic peer').env.HEARTH_AGENT_SOCKET)
    sockets.push(socket)
    const lines = createInterface({input:socket})[Symbol.asyncIterator]()
    const receive = async()=>JSON.parse((await lines.next()).value)
    const send = frame=>socket.write(JSON.stringify(frame)+'\n')
    send({type:'pair',name:'Synthetic peer'})
    const challenge = await receive()
    const client = studio.status().pending[0].id
    studio.confirm(client,challenge.code)
    assert.equal((await receive()).type,'paired')
    let seq = 0
    async function rpc(method,params) {
      send({jsonrpc:'2.0',id:++seq,method,params})
      return receive()
    }
    const hello = await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{
      experimental:{hearth:{version:'3.0',waves,job:true}},
    }})
    assert.equal(hello.result.capabilities.experimental.hearth.version,'3.0')
    const shareUntil = Date.now()+30000
    send({jsonrpc:'2.0',method:'notifications/hearth/share_wait',params:{until:shareUntil}})
    await rpc('ping',{})
    const tool = (name,args={})=>rpc('tools/call',{name,arguments:args})
    return {
      client,shareUntil,
      list:async()=>decode(await tool('list_shared_documents')),
      read:id=>tool('read_range',{grantId:id}),
      start:()=>studio.finishSharing(client,shareUntil),
    }
  }
  return {studio,connect}
}

function passage(peer,docId) {
  const text = 'Synthetic café'
  return {client:peer.client,shareUntil:peer.shareUntil,docId,name:'Synthetic.md',
    revision:3,text,start:0,end:text.length,actions:['list','read']}
}

test('only explicit manual grants outlive the timed limit and revoke immediately',{timeout:10000},async t=>{
  const {studio,connect} = await fixture(t)
  const peer = await connect()
  const now = Date.now()
  const source = passage(peer,'note')
  for (const expiresAt of [now-1,now+3600000,Number.MAX_SAFE_INTEGER]) {
    assert.throws(()=>studio.grant({...source,expiresAt}))
  }
  assert.throws(()=>studio.grant({...source,duration:'manual',expiresAt:now+60000}))
  assert.throws(()=>studio.grant({...source,duration:'unknown',expiresAt:now+60000}))
  assert.throws(()=>studio.stageDraft(peer.client,peer.shareUntil,Number.MAX_SAFE_INTEGER))
  const timed = studio.grant({...passage(peer,'short'),expiresAt:now+900000})
  const persistent = studio.grant({...source,...manual})
  peer.start()
  assert.deepEqual(await peer.list(),[timed,wire(persistent)])
  t.mock.method(Date,'now',()=>now+16*60000)
  const remaining = studio.status().grants
  assert.equal(remaining.length,1)
  assert.equal(remaining[0].duration,'manual')
  assert.equal(remaining[0].expiresAt,Number.MAX_SAFE_INTEGER)
  assert.deepEqual(await peer.list(),[wire(persistent)])
  assert.match((await peer.read(timed.id)).error.message,/No active grant/)
  assert.deepEqual(decode(await peer.read(persistent.id)),{...wire(persistent),text:source.text})
  studio.revoke(persistent.id)
  assert.match((await peer.read(persistent.id)).error.message,/No active grant/)
  assert.deepEqual(await peer.list(),[])
})

test('manual passage and creation-only grants remain revision and connection scoped',{timeout:10000},async t=>{
  const {studio,connect} = await fixture(t)
  const peer = await connect()
  const note = studio.grant({...passage(peer,'edited'),...manual})
  const other = studio.grant({...passage(peer,'other'),...manual})
  const draft = studio.stageDraft(peer.client,peer.shareUntil,'manual')
  peer.start()
  const later = Date.now()+16*60000
  t.mock.method(Date,'now',()=>later)
  assert.equal(draft.grantType,'draft')
  assert.equal(draft.duration,'manual')
  assert.equal(draft.expiresAt,Number.MAX_SAFE_INTEGER)
  assert.deepEqual(await peer.list(),[note,other,draft].map(wire))
  assert.match((await peer.read(draft.id)).error.message,/No active grant/)
  studio.invalidate('edited',4)
  assert.match((await peer.read(note.id)).error.message,/No active grant/)
  assert.deepEqual(await peer.list(),[other,draft].map(wire))
  studio.disconnect(peer.client)
  assert.deepEqual(studio.status().grants,[])
  const replacement = await connect()
  assert.notEqual(replacement.client,peer.client)
  const fresh = studio.grant({...passage(replacement,'new'),...manual})
  replacement.start()
  assert.deepEqual(await replacement.list(),[wire(fresh)])
  assert.match((await replacement.read(other.id)).error.message,/No active grant/)
  await studio.stop()
  assert.deepEqual(studio.status().grants,[])
})
