// Synthetic operator and receiver, real local single-job broker. No desktop or SDK.
const test = require('node:test')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const {readFileSync, existsSync} = require('node:fs')
const {createConnection} = require('node:net')
const {createInterface} = require('node:readline')
const {setTimeout: delay} = require('node:timers/promises')
const {unzipSync} = require('fflate')
const {createAgent} = require('../electron/agent.cjs')

test('rehearsal E shares one exact sentence until revoked on the same connection', {timeout:15000}, async t => {
  const kit = 'test-results/beta-rehearsal/Inputs.zip'
  const fromKit = existsSync(kit)
  const bytes = fromKit ? unzipSync(readFileSync(kit))['E/Meeting.md']
    : Buffer.from('# Meeting\n\nMaya will send the draft by 12 May. Leo will check the figures. The launch was not approved.')
  assert.equal(createHash('sha256').update(bytes).digest('hex'),
    'e7a9dfc73909a647da9c8ebfacaa244152717bae16cc33df21f1ddd1303295f9')
  t.diagnostic(fromKit ? 'Verified E/Meeting.md in Inputs.zip' : 'Verified embedded E fixture')
  const doc = Buffer.from(bytes).toString('utf8')
  const sentence = 'Leo will check the figures.'
  const start = doc.indexOf(sentence)
  const end = start + sentence.length
  assert.ok(start > 0 && end < doc.length && doc.lastIndexOf(sentence) === start)

  const broker = createAgent({send: () => assert.fail('Unexpected proposal')})
  t.after(() => broker.stop())
  await broker.start({waves:['A']})
  const socket = createConnection(broker.config('Rehearsal').env.HEARTH_AGENT_SOCKET)
  t.after(() => socket.destroy())
  const lines = createInterface({input:socket})[Symbol.asyncIterator]()
  const send = frame => socket.write(JSON.stringify(frame)+'\n')
  async function receive() {
    const line = await lines.next()
    assert.ok(!line.done, 'Receiver disconnected')
    return JSON.parse(line.value)
  }
  send({type:'pair', name:'Rehearsal'})
  const challenge = await receive()
  assert.equal(challenge.type,'challenge')
  const client = broker.status().pending[0].id
  broker.confirm(client,challenge.code)
  assert.equal((await receive()).type,'paired')
  let id = 0
  async function rpc(method, params) {
    send({jsonrpc:'2.0',id:++id,method,params})
    const reply = await receive()
    assert.equal(reply.id,id)
    return reply
  }
  const tool = (name,args = {}) => rpc('tools/call',{name,arguments:args})
  const decode = reply => JSON.parse(reply.result.content[0].text)
  const list = async () => decode(await tool('list_shared_documents'))
  const hearth = {version:'2.0',waves:['A'],job:true}
  const hello = await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{experimental:{hearth}}})
  assert.deepEqual(hello.result.capabilities.experimental.hearth,hearth)
  const until = Date.now()+90_000
  send({jsonrpc:'2.0',method:'notifications/hearth/share_wait',params:{until}})
  assert.deepEqual(await list(),[])
  const grant = broker.grant({
    client,shareUntil:until,docId:'meeting',name:'Meeting.md',revision:0,
    start,end,text:doc.slice(start,end),actions:['list','read'],expiresAt:Date.now()+60_000
  })
  const read = () => tool('read_range',{grantId:grant.id})
  assert.deepEqual(await list(),[])
  const staged = await read()
  assert.equal(staged.result,undefined)
  assert.match(staged.error.message,/^M2_SCOPE: Waiting for the user to start the job\.$/)
  broker.finishSharing(client,until)
  assert.deepEqual(await list(),[grant])
  const allowed = await read()
  assert.deepEqual(allowed.result.content,[{type:'text',text:JSON.stringify({...grant,text:sentence})}])
  assert.equal(decode(allowed).start,start)
  assert.equal(decode(allowed).end,end)
  broker.revoke(grant.id)
  await delay(1050) // Drain the rolling RPC limit while the grant would still be valid.
  assert.ok(Date.now() < grant.expiresAt)
  const denied = await read()
  assert.equal(denied.result,undefined)
  assert.equal(denied.error.message,'No active grant for this action.')
  assert.deepEqual(await list(),[])
  assert.deepEqual((await rpc('ping',{})).result,{})
})
