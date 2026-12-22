const test=require('node:test')
const assert=require('node:assert/strict')
const {PassThrough,Duplex}=require('node:stream')
const {EventEmitter}=require('node:events')
const {serveWorkspace}=require('../scripts/murage-stdio.cjs')

// Disposable transport with the production first-contact policy. Simulate a
// host that ends its turn as soon as its first tool reply arrives.
function fixture(t,tool='studio_status'){
  t.mock.timers.enable({apis:['setTimeout']})
  const input=new PassThrough(),output=new PassThrough()
  const replies=[],sent=[]
  let dismissed=false
  const socket=new Duplex({read(){},write(buf,_,done){sent.push(JSON.parse(buf));done()}})
  output.on('data',line=>replies.push(JSON.parse(line)))
  const waves=['A','B','C','D']
  const stop=serveWorkspace(input,output,{
    identity:()=>({prove:()=>''}),waitForSetup:true,label:'Test',
    resolve:()=>({waves,endpoint:'test'}),connect:()=>socket,
    show:()=>Object.assign(new EventEmitter(),{kill(){dismissed=true}})
  })
  t.after(stop)
  const request=(id,method,params)=>input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  const push=frame=>socket.emit('data',Buffer.from(JSON.stringify(frame)+'\n'))
  request(1,'initialize',{protocolVersion:'2025-06-18'})
  const init=replies.shift().result
  request(2,'tools/call',{name:tool,arguments:{}})
  socket.emit('connect')
  push({type:'nonce'})
  const challenge=()=>push({type:'challenge',code:'000000'})
  const pair=()=>{
    push({type:'paired',id:'local'})
    const id=sent.at(-1).id
    push({jsonrpc:'2.0',id,result:init})
  }
  const calls=()=>sent.filter(frame=>frame.method==='tools/call')
  const probe=status=>push({jsonrpc:'2.0',id:calls().at(-1).id,
    result:{content:[{type:'text',text:JSON.stringify({status})}]}})
  return {replies,challenge,pair,calls,probe,socket,request,input,dismissed:()=>dismissed}
}

test('first status keeps a turn open through challenge and folder approval',t=>{
  const f=fixture(t)
  f.challenge()
  t.mock.timers.tick(15100)
  assert.deepEqual(f.replies,[])
  f.pair()
  assert.equal(f.dismissed(),true)
  f.probe('needs_access')
  t.mock.timers.tick(1200)
  assert.equal(f.calls().length,2)
  assert.deepEqual(f.replies,[])
  f.probe('ready')
  assert.equal(f.replies.length,1)
  assert.equal(f.replies[0].id,2)
  assert.equal(JSON.parse(f.replies[0].result.content[0].text).status,'ready')
  f.input.end()
})
test('a challenged mutation is discarded, with no automatic replay',t=>{
  const f=fixture(t,'studio_apply')
  f.challenge()
  f.pair()
  f.probe('ready')
  assert.deepEqual(f.calls().map(r=>r.params.name),['studio_status'])
  assert.equal(f.replies[0].result.structuredContent.status,'resubmit_required')
})
test('a trusted session executes its first call exactly once',t=>{
  const f=fixture(t,'studio_list')
  f.pair()
  assert.deepEqual(f.calls().map(r=>r.params.name),['studio_list'])
  assert.equal(f.calls()[0].id,2)
})
test('challenge expiry and denial close the popup without any call',t=>{
  const f=fixture(t)
  f.challenge()
  t.mock.timers.tick(60000)
  assert.equal(f.dismissed(),true)
  assert.equal(f.replies[0].result.structuredContent.status,'interrupted')
  assert.deepEqual(f.calls(),[])
})
test('denial before pairing sends no request',t=>{
  const f=fixture(t)
  f.challenge()
  f.socket.emit('end')
  assert.ok(f.dismissed()&&f.socket.destroyed)
  assert.equal(f.replies.length,1)
  assert.equal(f.replies[0].result.structuredContent.status,'interrupted')
  assert.deepEqual(f.calls(),[])
})
test('host closes early and leaves no setup process or popup',t=>{
  const f=fixture(t)
  f.challenge()
  f.input.emit('end')
  assert.ok(f.dismissed()&&f.socket.destroyed)
  assert.deepEqual(f.replies,[])
})
test('cancellation while waiting for folders stops further probes',t=>{
  const f=fixture(t)
  f.challenge()
  f.pair()
  f.probe('needs_access')
  f.request(undefined,'notifications/cancelled',{requestId:2})
  t.mock.timers.tick(95000)
  assert.equal(f.replies.length,1)
  assert.equal(f.replies[0].result.structuredContent.status,'cancelled')
  assert.equal(f.calls().length,1)
  assert.ok(f.socket.destroyed)
})
test('folder wait timeout reports needs_access and ignores late internal response',t=>{
  const f=fixture(t)
  f.challenge()
  f.pair()
  t.mock.timers.tick(90000)
  f.probe('ready')
  assert.equal(f.replies.length,1)
  assert.equal(f.replies[0].result.structuredContent.status,'needs_access')
  assert.ok(!f.socket.destroyed)
  f.request(3,'tools/call',{name:'studio_status',arguments:{}})
  assert.equal(f.calls().at(-1).id,3)
})

// The compiled stdio entry point talks to a real temporary Unix socket. Only
// the popup and owner decisions are simulated. No renderer or real profile.
test('standalone --studio-v2 holds one status request until folder approval',{timeout:30000},async t=>{
  const fs=require('node:fs'),path=require('node:path')
  const {spawn}=require('node:child_process')
  const {once}=require('node:events')
  const {createInterface}=require('node:readline')
  const {randomUUID}=require('node:crypto')
  const {createTransport}=require('../electron/agent-transport.cjs')
  const {publish}=require('../electron/agent-profile.cjs')
  const root=fs.mkdtempSync(path.resolve('.test-first-contact-'))
  const entry=path.join(root,'studio.cjs')
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}))
  require('esbuild').buildSync({entryPoints:['scripts/murage-stdio.cjs'],bundle:true,platform:'node',format:'cjs',outfile:entry})
  fs.writeFileSync(path.join(root,'murage-pairing'),'#!/bin/sh\ncat >/dev/null\n',{mode:0o700})
  let probes=0
  const transport=createTransport({
    onResume:()=>false,
    onPair:req=>setImmediate(()=>transport.confirm(req.id,req.code)),
    onDisconnect:()=>{},
    onRequest:async(id,rpc)=>{
      if(rpc.method==='initialize')return {
        protocolVersion:rpc.params.protocolVersion,
        capabilities:{tools:{},experimental:rpc.params.capabilities.experimental},
        serverInfo:{name:'Hearth Studio',version:require('../package.json').version}}
      if(rpc.method==='notifications/initialized')return {}
      assert.equal(rpc.params.name,'studio_status')
      const status=++probes===1?'needs_access':'ready'
      return {content:[{type:'text',text:JSON.stringify({status})}]}
    }
  })
  const endpoint=await transport.start()
  t.after(()=>transport.stop())
  const descriptor=publish(root,endpoint,['A','B','C','D'])
  const child=spawn(process.execPath,[entry,'--studio-v2',randomUUID()],{
    env:{HEARTH_AGENT_PROFILE:descriptor,PATH:'/usr/bin:/bin'},stdio:['pipe','pipe','ignore']})
  t.after(()=>{if(child.exitCode===null)child.kill()})
  const lines=createInterface({input:child.stdout})
  async function send(id,method,params){
    const reply=once(lines,'line',{signal:AbortSignal.timeout(10000)})
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const frame=JSON.parse((await reply)[0])
    assert.equal(frame.id,id)
    return frame.result
  }
  await send(1,'initialize',{protocolVersion:'2025-06-18'})
  const reply=await send(2,'tools/call',{name:'studio_status',arguments:{}})
  assert.equal(JSON.parse(reply.content[0].text).status,'ready')
  assert.equal(probes,2)
  const exit=once(child,'exit')
  child.stdin.end()
  assert.equal((await exit)[0],0)
})
