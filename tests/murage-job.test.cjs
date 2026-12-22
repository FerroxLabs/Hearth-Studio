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
const {m2Tools}=require('../electron/agent-m2.cjs')
const {resolveProfile}=require('../electron/agent-profile.cjs')
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const waves=['A','B','C']

async function until(predicate,message){
  for(let i=0;i<100;i++){
    if(predicate())return
    await delay(50)
  }
  throw Error(message)
}

function turn(studio,config){
  const input=new PassThrough(),output=new PassThrough()
  const descriptor=resolveProfile(config.env.HEARTH_AGENT_PROFILE)
  const socket=net.createConnection(descriptor.endpoint)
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
  },event=>events.push(event),descriptor.waves)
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
    assert.deepEqual((await rpc('tools/list')).result.tools,[...tools,...m2Tools(waves)])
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

test('Murage product job stages explicit permissions, finishes once and drops access on restart', {timeout:20000},async t=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'hearth-murage-job-'))
  const revoked=[]
  const studio=createAgent({send:()=>assert.fail('Read-only job reached mutation handler'),candidateC:true,
    revoked:id=>revoked.push(id),murage:{profile,command:process.execPath,adapter:path.resolve(__dirname,'../scripts/murage-stdio.cjs')}})
  const sessions=[]
  t.after(async()=>{
    for(const session of sessions)session.cleanup()
    await studio.stop()
    fs.rmSync(profile,{recursive:true,force:true})
  })
  await studio.start({waves})
  const config=studio.config('Murage')
  assert.ok(path.isAbsolute(config.env.HEARTH_AGENT_PROFILE))
  assert.deepEqual(Object.keys(config.env),['HEARTH_AGENT_PROFILE'])
  const originalEndpoint=resolveProfile(config.env.HEARTH_AGENT_PROFILE).endpoint
  const first=turn(studio,config)
  sessions.push(first)
  await first.open()
  const listId=first.send('tools/call',{name:'list_shared_documents',arguments:{}})
  const peer=await first.approve()
  await until(()=>studio.status().clients[0]?.shareUntil>Date.now(),'Job sharing window not registered')
  const {shareUntil}=studio.status().clients[0]
  const expiresAt=Date.now()+60000
  const selection='Approved ferry café 🛰️'
  const hidden='Do not disclose this separate private synthetic line.'
  const document=`${selection}\n${hidden}`
  const noteArgs={client:peer,docId:'synthetic-note',name:'Ferry.md',revision:0,start:0,end:selection.length,
    text:document.slice(0,selection.length),actions:['list','read'],expiresAt,shareUntil}
  const note=studio.grant(noteArgs)
  const visibleRows='Category,Amount,Currency\nTravel,10,USD\nFood,20,USD'
  const allRows=visibleRows+'\nPrivate,999,USD'
  const table=studio.grant({client:peer,docId:'synthetic-costs',name:'Costs.csv',revision:0,start:0,end:visibleRows.length,
    text:allRows.slice(0,visibleRows.length),grantType:'rows',actions:['list','aggregate_rows'],expiresAt,shareUntil})
  const previewArgs={shareUntil,client:peer,format:'html',summary:'Synthetic import summary',preview:'Approved import text',expiresAt}
  const previewId=studio.approveImport(previewArgs)
  assert.equal(studio.status().clients[0].jobStarted,false)
  await delay(550)
  assert.ok(!first.messages.has(listId),'Staged grants were disclosed before Start job')
  assert.match((await first.tool('read_range',{grantId:note.id})).error.message,/M2_SCOPE/)
  assert.match((await first.tool('preview_import',{previewId})).error.message,/M2_SCOPE/)
  assert.throws(()=>studio.finishSharing(peer,shareUntil-1),/No current selection/)
  studio.finishSharing(peer,shareUntil)
  const listed=payload(await first.response(listId))
  assert.deepEqual(listed,[note,table,{id:previewId,grantType:'preview',actions:['list','preview_import'],expiresAt}])
  assert.ok(!JSON.stringify(listed).includes(selection))
  assert.ok(!JSON.stringify(listed).includes(previewArgs.preview))
  assert.throws(()=>studio.grant(noteArgs),/Wait for a new sharing request/)
  assert.throws(()=>studio.approveImport(previewArgs),/Wait for a new sharing request/)
  assert.throws(()=>studio.finishSharing(peer,shareUntil),/No current selection/)
  // Allow the real agent's rolling request rate window to drain before tool calls.
  await delay(1100)
  const read=await first.tool('read_range',{grantId:note.id})
  assert.equal(payload(read).text,selection)
  assert.ok(!JSON.stringify(read).includes(hidden))
  const total=payload(await first.tool('aggregate_rows',{grantId:table.id,measure:'c2'}))
  assert.equal(total.value,30)
  assert.equal(total.coverage,2)
  assert.equal(total.units,'USD')
  assert.deepEqual(payload(await first.tool('preview_import',{previewId})),{
    format:previewArgs.format,summary:previewArgs.summary,preview:previewArgs.preview})
  assert.match((await first.tool('read_range',{grantId:table.id})).error.message,/No active grant/)
  assert.match((await first.tool('aggregate_rows',{grantId:note.id,measure:'c2'})).error.message,/M2_SCOPE/)
  studio.revoke(note.id)
  assert.match((await first.tool('read_range',{grantId:note.id})).error.message,/No active grant/)
  await first.close()
  assert.deepEqual(studio.status().grants,[])
  assert.deepEqual(revoked,[note.id,table.id])
  await studio.stop()
  assert.throws(()=>resolveProfile(config.env.HEARTH_AGENT_PROFILE),/unavailable/)
  await studio.start({waves})
  assert.deepEqual(studio.config('Murage'),config)
  assert.notEqual(resolveProfile(config.env.HEARTH_AGENT_PROFILE).endpoint,originalEndpoint)
  const next=turn(studio,config)
  sessions.push(next)
  await next.open()
  assert.deepEqual(studio.status().grants,[])
  const nextPeer=await next.approve()
  assert.notEqual(nextPeer,peer)
  assert.equal(studio.status().clients[0].previews,0)
  assert.match((await next.tool('read_range',{grantId:note.id})).error.message,/M2_SCOPE/)
  assert.match((await next.tool('preview_import',{previewId})).error.message,/M2_SCOPE/)
  await next.close()
  assert.deepEqual(studio.status().grants,[])
})
