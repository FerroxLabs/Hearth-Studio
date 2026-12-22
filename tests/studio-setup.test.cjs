// Pair now starts the real compiled Studio command against a disposable local
// transport. Only the displayed popup, consent and saved policy are simulated.
const test=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter,once}=require('node:events')
const path=require('node:path')
const fs=require('node:fs')
const {randomUUID}=require('node:crypto')
const {createSetup}=require('../electron/studio-setup.cjs')
const {createTransport}=require('../electron/agent-transport.cjs')
const {publish}=require('../electron/agent-profile.cjs')

test('only the latest unexpired, unconsumed configuration is eligible',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000})
  const setup=createSetup()
  const config=()=>({command:'unused',args:['adapter','--studio-v2',randomUUID()]})
  const stale=setup.offer(config()).args[2]
  const current=setup.offer(config()).args[2]
  assert.throws(()=>setup.pair(stale),/Copy/)
  assert.throws(()=>setup.pair(randomUUID()),/Copy/)
  t.mock.timers.tick(300001)
  assert.throws(()=>setup.pair(current),/Copy/)
  const removed=setup.offer(config()).args[2]
  setup.stop()
  assert.throws(()=>setup.pair(removed),/Copy/)
})

test('Pair now holds one local pairing to completion, never submits a file operation and releases its connection',{timeout:60000},async t=>{
  const root=fs.mkdtempSync(path.resolve('.test-local-pair-'))
  const entry=path.join(root,'hearth-mcp.cjs')
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  require('esbuild').buildSync({entryPoints:['scripts/murage-stdio.cjs'],bundle:true,platform:'node',format:'cjs',outfile:entry})
  fs.writeFileSync(path.join(root,'murage-pairing'),'#!/bin/sh\ncat >/dev/null\n',{mode:0o700})
  const setup=createSetup(),events=new EventEmitter(),calls=[]
  const waves=['A','B','C','D']
  let authorized=false
  const transport=createTransport({
    onResume:()=>false,
    onPair:r=>events.emit('challenge',r),
    onDisconnect:id=>events.emit('disconnected',id),
    onRequest:async(id,rpc)=>{
      if(rpc.method==='initialize')return {
        protocolVersion:rpc.params.protocolVersion,
        capabilities:{tools:{},experimental:rpc.params.capabilities.experimental},
        serverInfo:{name:'Hearth Studio',version:require('../package.json').version}}
      if(rpc.method==='notifications/initialized')return {}
      calls.push(rpc.params.name)
      const status=authorized?'ready':'needs_access'
      events.emit('status')
      return {content:[{type:'text',text:JSON.stringify({status})}]}
    }
  })
  const descriptor=publish(root,await transport.start(),waves)
  t.after(()=>transport.stop())
  t.after(()=>setup.stop())
  for(const expected of ['remembered','temporary','denied','stopped']){
    authorized=false
    calls.length=0
    const id=randomUUID()
    const issued=setup.offer({command:process.execPath,args:[entry,'--studio-v2',id],
      env:{HEARTH_AGENT_NAME:'Setup test',HEARTH_AGENT_PROFILE:descriptor}})
    issued.args[2]=randomUUID() // A changed renderer copy must not affect what starts.
    const challenge=once(events,'challenge')
    const completed=setup.pair(id,key=>key===id&&expected==='remembered')
    assert.throws(()=>setup.pair(id),/Copy/)
    const [req]=await challenge
    assert.equal(req.studio.configId,id)
    const left=once(events,'disconnected')
    if(expected==='denied')transport.deny(req.id)
    else if(expected==='stopped')setup.stop()
    else{
      const polled=once(events,'status')
      assert.equal(transport.confirm(req.id,req.code),true)
      await polled
      authorized=true
    }
    const successful=['remembered','temporary'].includes(expected)
    assert.equal(await completed,successful?expected:'ended')
    assert.equal((await left)[0],req.id)
    assert.deepEqual(calls,successful?['studio_status','studio_status']:[])
    assert.equal(transport.clients().length,0)
    assert.equal(transport.pending().length,0)
    assert.throws(()=>setup.pair(id),/Copy/)
  }
})
