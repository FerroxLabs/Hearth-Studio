const test=require('node:test')
const assert=require('node:assert/strict')
const {PassThrough,Duplex}=require('node:stream')
const {EventEmitter}=require('node:events')
const {serveTurn}=require('../scripts/murage-stdio.cjs')
const {tools}=require('../electron/mcp-contract.json')
const {m2Tools}=require('../electron/agent-m2.cjs')

// Protocol fixture: explicit challenge and pair frames, then a backend
// initialize result followed by controlled list probe replies.
function session(t,waves){
  const input=new PassThrough(),output=new PassThrough(),client=[],backend=[]
  const socket=new Duplex({read(){},write(bytes,encoding,done){backend.push(JSON.parse(bytes));done()}})
  const popup=new EventEmitter()
  popup.kill=()=>{}
  output.on('data',chunk=>client.push(JSON.parse(chunk)))
  t.after(serveTurn(input,output,socket,()=>popup,undefined,waves))
  const send=(id,method,params)=>input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  const push=value=>socket.emit('data',Buffer.from(JSON.stringify(value)+'\n'))
  socket.emit('connect')
  push({type:'challenge',code:'000000'})
  send(1,'initialize',{protocolVersion:'2025-06-18'})
  send(2,'tools/list')
  function pair(){push({type:'paired',id:'synthetic'})}
  function negotiate(hearth){
    const result={...client[0].result,capabilities:{tools:{},...(hearth?{experimental:{hearth}}:{})}}
    push({jsonrpc:'2.0',id:backend[1].id,result})
  }
  return {client,backend,send,push,pair,negotiate,socket}
}

for(const waves of [[],['A'],['B'],['A','C'],['A','B','C']]){
  test('product discovers exactly requested waves '+JSON.stringify(waves),t=>{
    const s=session(t,waves)
    assert.deepEqual(s.client[1].result.tools,[...tools,...m2Tools(waves)])
    assert.equal(s.backend.length,1)
    s.pair()
    const hearth=waves.length?{version:'2.0',waves,job:true}:undefined
    assert.deepEqual(s.backend[1].params.capabilities,hearth?{experimental:{hearth}}:{})
    assert.deepEqual(s.client[0].result.capabilities,hearth?{tools:{},experimental:{hearth}}:{tools:{}})
    s.negotiate(hearth)
    assert.equal(s.backend.at(-1).method,'notifications/initialized')
    if(waves.length&&!waves.includes('B')){
      s.send(3,'tools/call',{name:'aggregate_rows',arguments:{}})
      assert.equal(s.client.at(-1).error.code,-32602)
      assert.equal(s.backend.at(-1).method,'notifications/initialized')
    }
  })
}

for(const negotiation of [undefined,{version:'2.0',waves:['A'],job:true},
  {version:'2.0',waves:['A','B','C'],job:true},{version:'2.0',waves:['A','B']},
  {version:'wrong',waves:['A','B'],job:true}]){
  test('product refuses backend negotiation mismatch '+JSON.stringify(negotiation),t=>{
    const s=session(t,['A','B'])
    s.send(3,'tools/call',{name:'list_shared_documents',arguments:{}})
    s.pair()
    s.negotiate(negotiation)
    assert.ok(s.socket.destroyed)
    assert.equal(s.backend.length,2)
    assert.equal(s.client.length,2)
  })
}

test('product sharing wait reports factual timeout and allows one fresh bounded retry',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const s=session(t,['A','B','C'])
  s.send(3,'tools/call',{name:'list_shared_documents',arguments:{}})
  s.pair()
  s.negotiate({version:'2.0',waves:['A','B','C'],job:true})
  const probe=s.backend.at(-1)
  assert.notEqual(probe.id,3)
  s.push({jsonrpc:'2.0',id:probe.id,result:{content:[{type:'text',text:'[]'}]}})
  assert.equal(s.client.length,2)
  t.mock.timers.tick(90000)
  assert.equal(s.client.at(-1).id,3)
  assert.deepEqual(s.client.at(-1).error.data,{status:'sharing_timeout',elapsedMs:90000,retryAvailable:true})
  s.send(4,'tools/call',{name:'list_shared_documents',arguments:{}})
  assert.notEqual(s.backend.at(-1).id,4)
  t.mock.timers.tick(90000)
  assert.equal(s.client.at(-1).id,4)
  assert.equal(s.client.at(-1).error.data.status,'sharing_timeout')
  assert.equal(s.client.at(-1).error.data.retryAvailable,false)
  assert.ok(s.client.at(-1).error.data.elapsedMs>=90000)
})

test('product forwards only fresh calls and waits for backend approved list',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const s=session(t,['A','B','C'])
  s.send(3,'tools/call',{name:'list_shared_documents',arguments:{}})
  s.send(4,'tools/call',{name:'read_range',arguments:{grantId:'synthetic'}})
  assert.equal(s.client.at(-1).error.code,-32000)
  s.pair()
  s.negotiate({version:'2.0',waves:['A','B','C'],job:true})
  const first=s.backend.at(-1)
  s.push({jsonrpc:'2.0',id:first.id,result:{content:[{type:'text',text:'[]'}]}})
  assert.equal(s.client.at(-1).id,4)
  t.mock.timers.tick(500)
  const second=s.backend.at(-1)
  assert.notEqual(first.id,second.id)
  assert.equal(second.params.name,'list_shared_documents')
  const grants=[{id:'synthetic',actions:['list','read']},{id:'preview',grantType:'preview',actions:['list','preview_import']}]
  const result={content:[{type:'text',text:JSON.stringify(grants)}]}
  s.push({jsonrpc:'2.0',id:second.id,result})
  assert.deepEqual(s.client.at(-1),{jsonrpc:'2.0',id:3,result})
  assert.equal(s.backend.filter(frame=>frame.params?.name==='read_range').length,0)
  s.send(5,'tools/call',{name:'read_range',arguments:{grantId:'synthetic'}})
  assert.equal(s.backend.at(-1).id,5)
})

test('lazy client cancellation permits one replacement list and ignores the old probe',t=>{
  const {serve}=require('../scripts/murage-stdio.cjs')
  const input=new PassThrough(),output=new PassThrough(),client=[],backend=[]
  const socket=new Duplex({read(){},write(bytes,enc,done){backend.push(JSON.parse(bytes));done()}})
  const popup=new EventEmitter()
  popup.kill=()=>{}
  output.on('data',chunk=>client.push(JSON.parse(chunk)))
  let connects=0
  t.after(serve(input,output,socket,()=>popup,undefined,true,['A'],()=>{connects++;socket.emit('connect')}))
  const send=(id,method,params)=>input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  const push=value=>socket.emit('data',Buffer.from(JSON.stringify(value)+'\n'))
  const list={name:'list_shared_documents',arguments:{}}
  send(1,'initialize',{protocolVersion:'2025-06-18'})
  send(2,'tools/list')
  assert.equal(connects,0)
  send(3,'tools/call',list)
  push({type:'challenge',code:'000000'})
  push({type:'paired',id:'fixture'})
  push({jsonrpc:'2.0',id:backend[1].id,result:client[0].result})
  const previous=backend.at(-1).id
  send(undefined,'notifications/cancelled',{requestId:3})
  assert.equal(backend.at(-1).params.cancelled,true)
  send(4,'tools/call',list)
  const current=backend.at(-1).id
  assert.notEqual(current,previous)
  assert.equal(connects,1)
  const result={content:[{type:'text',text:JSON.stringify([{id:'draft-only',grantType:'draft',actions:['list','draft']}])}]}
  push({jsonrpc:'2.0',id:previous,result})
  assert.equal(client.length,2)
  push({jsonrpc:'2.0',id:current,result})
  assert.equal(client.at(-1).id,4)
  assert.equal(client.length,3)
})

test('command discovery before an app restart pairs only with the current listener',{timeout:12000,skip:process.platform!=='darwin'},async t=>{
  const fs=require('node:fs')
  const path=require('node:path')
  const os=require('node:os')
  const {once}=require('node:events')
  const {spawn}=require('node:child_process')
  const {createInterface}=require('node:readline')
  const {setTimeout:delay}=require('node:timers/promises')
  const {createAgent}=require('../electron/agent.cjs')
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'hearth-rotation-'))
  const adapter=path.join(profile,'hearth-mcp.cjs')
  const studio=createAgent({send:()=>assert.fail('no grant permitted'),candidateC:true,murage:{profile,command:process.execPath,adapter}})
  let host
  t.after(async()=>{
    host?.kill()
    await studio.stop()
    fs.rmSync(profile,{recursive:true,force:true})
  })
  fs.copyFileSync('mcp-runtime/hearth-mcp.cjs',adapter)
  fs.writeFileSync(path.join(profile,'murage-pairing'),'#!/bin/sh\n/bin/cat >/dev/null\n',{mode:0o700})
  const waves=['A','B','C','D']
  await studio.start({waves})
  const config=studio.jobConfig('Fixture')
  host=spawn(config.command,config.args,{cwd:profile,env:config.env,stdio:['pipe','pipe','ignore']})
  const lines=createInterface({input:host.stdout})[Symbol.asyncIterator]()
  const send=(id,method,params)=>host.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  send(1,'initialize',{protocolVersion:'2025-06-18'})
  assert.equal(JSON.parse((await lines.next()).value).id,1)
  send(2,'tools/list',{})
  assert.equal(JSON.parse((await lines.next()).value).result.tools.length,34)
  assert.equal(studio.status().pending.length,0)
  await studio.stop()
  await studio.start({waves})
  assert.deepEqual(studio.jobConfig('Fixture'),config)
  send(3,'tools/call',{name:'list_shared_documents',arguments:{}})
  for(let i=0;i<100&&!studio.status().pending.length;i++)await delay(30)
  assert.equal(studio.status().pending.length,1)
  assert.equal(studio.status().clients.length+studio.status().grants.length,0)
  const gone=once(host,'exit')
  host.stdin.end()
  await gone
  for(let i=0;i<100&&studio.status().pending.length;i++)await delay(30)
  assert.equal(studio.status().pending.length,0)
})
