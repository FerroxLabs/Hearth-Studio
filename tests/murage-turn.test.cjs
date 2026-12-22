const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {PassThrough}=require('node:stream')
const {EventEmitter}=require('node:events')
const {createInterface}=require('node:readline')
const {setTimeout:delay}=require('node:timers/promises')
const {createAgent}=require('../electron/agent.cjs')
const {serveTurn}=require('../scripts/murage-stdio.cjs')
const {protocols,tools}=require('../electron/mcp-contract.json')

async function until(predicate,message){
  for(let i=0;i<100;i++){
    if(predicate())return
    await delay(50)
  }
  throw Error(message)
}

function turn(studio){
  const input=new PassThrough(),output=new PassThrough()
  const socket=net.createConnection(studio.config('Synthetic turn').env.HEARTH_AGENT_SOCKET)
  const popup=new EventEmitter()
  popup.kill=()=>{}
  const events=[]
  let challenge,seq=0
  const messages=new Map()
  const lines=createInterface({input:output})
  lines.on('line',line=>{
    const response=JSON.parse(line)
    if(!messages.has(response.id))messages.set(response.id,[])
    messages.get(response.id).push(response)
  })
  const stop=serveTurn(input,output,socket,code=>{
    challenge=code
    return popup
  },event=>events.push(event))
  const send=(method,params={})=>{
    const id=++seq
    input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    return id
  }
  async function response(id){
    await until(()=>messages.has(id),'Synthetic turn response timed out')
    assert.equal(messages.get(id).length,1,'Duplicate synthetic turn response')
    return messages.get(id)[0]
  }
  const rpc=(method,params)=>response(send(method,params))
  const tool=(name,args={})=>rpc('tools/call',{name,arguments:args})
  async function open(){
    await until(()=>typeof challenge==='string','Synthetic turn prompt timed out')
    assert.ok(/^\d{6}$/.test(challenge))
    const protocolVersion=protocols.at(-1)
    const hello=await rpc('initialize',{protocolVersion})
    assert.equal(hello.result.protocolVersion,protocolVersion)
    assert.ok(!JSON.stringify(hello).includes(challenge),'Synthetic pairing challenge disclosed')
    input.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
    assert.deepEqual((await rpc('tools/list')).result.tools,tools)
  }
  async function approve(){
    const pending=studio.status().pending
    assert.equal(pending.length,1)
    const peer=pending[0].id
    studio.confirm(peer,challenge)
    challenge=undefined
    await until(()=>events.includes('ready'),'Real backend initialization timed out')
    return peer
  }
  async function close(){
    input.end()
    await until(()=>socket.destroyed,'Turn socket survived input closure')
    await until(()=>studio.status().clients.length===0&&studio.status().pending.length===0,'Turn remained paired after input closure')
  }
  function cleanup(){
    stop()
    socket.destroy()
    input.destroy()
    output.destroy()
  }
  return {open,approve,close,cleanup,send,response,tool,messages}
}

const payload=response=>JSON.parse(response.result.content[0].text)

test('turn discovery waits for explicit selection then reads only the new grant', {timeout:20000},async t=>{
  const revoked=[]
  let mutations=0
  const studio=createAgent({send:()=>{mutations++},revoked:id=>revoked.push(id)})
  const sessions=[]
  t.after(async()=>{
    for(const session of sessions)session.cleanup()
    await studio.stop()
  })
  await studio.start()
  assert.equal(studio.status().clients.length,0)
  assert.deepEqual(studio.status().grants,[])
  const first=turn(studio)
  sessions.push(first)
  await first.open()
  const listId=first.send('tools/call',{name:'list_shared_documents',arguments:{}})
  const earlyRead=await first.tool('read_range',{grantId:'synthetic-ungranted'})
  assert.ok(earlyRead.error,'Early read unexpectedly succeeded')
  const earlyProposal=await first.tool('propose_edit',{
    operationId:'synthetic-early-proposal',grantId:'synthetic-ungranted',revision:0,
    start:0,end:1,expected:'a',replacement:'b',
  })
  assert.ok(earlyProposal.error,'Early proposal unexpectedly succeeded')
  assert.ok(!first.messages.has(listId),'Early list returned before approval')
  const peer=await first.approve()
  await delay(400)
  assert.ok(!first.messages.has(listId),'List returned before an explicit selection grant')
  assert.deepEqual(studio.status().grants,[])

  const selection='selected synthetic passage'
  const control='unshared synthetic control'
  const document=`${selection}\n${control}`
  const {shareUntil}=studio.status().clients[0]
  assert.ok(shareUntil>Date.now()+85000 && shareUntil<=Date.now()+90000)
  const access={client:peer,docId:'synthetic-document',name:'synthetic.md',revision:0,
    start:0,end:selection.length,text:document.slice(0,selection.length),actions:['list','read'],expiresAt:Date.now()+60000,shareUntil}
  assert.throws(()=>studio.grant({...access,shareUntil:shareUntil-1}),/ended/)
  assert.throws(()=>studio.grant({...access,actions:['list','read','draft']}),/ended/)
  const grant=studio.grant(access)
  const list=await first.response(listId)
  assert.deepEqual(payload(list),[grant])
  await until(()=>studio.status().clients[0].shareUntil===undefined,'Grant did not clear wait')
  assert.throws(()=>studio.grant(access),/ended/)
  assert.ok(!JSON.stringify(list).includes(selection),'List contained selected text instead of metadata')
  assert.ok(!JSON.stringify(list).includes(control),'List disclosed the unshared control')
  const read=await first.tool('read_range',{grantId:grant.id})
  assert.equal(payload(read).text,selection)
  assert.ok(!JSON.stringify(read).includes(control),'Read disclosed the unshared control')
  assert.equal(first.messages.get(listId).length,1)
  assert.equal(mutations,0,'Early proposal reached the native mutation handler')

  studio.revoke(grant.id)
  assert.ok((await first.tool('read_range',{grantId:grant.id})).error,'Revoked grant was readable')
  const nextGrant=studio.grant({client:peer,docId:'synthetic-document',name:'synthetic.md',revision:0,
    start:0,end:selection.length,text:selection,actions:['list','read'],expiresAt:Date.now()+60000})
  await first.close()
  assert.deepEqual(studio.status().grants,[])
  assert.deepEqual(revoked,[grant.id,nextGrant.id])

  const second=turn(studio)
  sessions.push(second)
  await second.open()
  assert.deepEqual(studio.status().clients,[])
  assert.deepEqual(studio.status().grants,[])
  assert.ok((await second.tool('read_range',{grantId:nextGrant.id})).error,'Fresh unpaired turn inherited access')
  const secondPeer=await second.approve()
  assert.notEqual(secondPeer,peer)
  assert.deepEqual(studio.status().grants,[])
  assert.ok((await second.tool('read_range',{grantId:nextGrant.id})).error,'Fresh paired turn inherited access')
  await second.close()
  assert.deepEqual(studio.status().grants,[])
  assert.equal(mutations,0)
})
