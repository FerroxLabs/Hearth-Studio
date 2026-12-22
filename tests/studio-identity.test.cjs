const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {once,EventEmitter}=require('node:events')
const {PassThrough}=require('node:stream')
const {createInterface}=require('node:readline')
const {randomUUID,randomBytes}=require('node:crypto')
const fs=require('node:fs')
const path=require('node:path')
const {bridgeIdentity,verifyBridge}=require('../electron/studio-identity.cjs')
const {createTransport}=require('../electron/agent-transport.cjs')
const {serveWorkspace}=require('../scripts/murage-stdio.cjs')

function fixture(t){
  const root=fs.mkdtempSync(path.join(process.cwd(),'.test-studio-'))
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}))
  const dir=path.join(root,'agent-connection')
  fs.mkdirSync(dir,{mode:0o700})
  const profile=path.join(dir,'profile.json')
  const configId=randomUUID()
  return {dir,profile,configId,identity:()=>bridgeIdentity(profile,configId)}
}
test('TrustRestart and WrongIdentity bind the signed nonce, label and configured bridge',t=>{
  const {identity,profile}=fixture(t)
  const first=identity()
  const nonce=randomBytes(32).toString('hex')
  const proof=first.prove('Client',nonce)
  assert.equal(identity().publicKey,first.publicKey)
  assert.equal(verifyBridge(first,'Client',nonce,proof).fingerprint.length,64)
  assert.throws(()=>verifyBridge(first,'Other',nonce,proof))
  assert.throws(()=>verifyBridge(first,'Client',randomBytes(32).toString('hex'),proof))
  assert.throws(()=>verifyBridge({...first,configId:randomUUID()},'Client',nonce,proof))
  assert.throws(()=>verifyBridge(bridgeIdentity(profile,randomUUID()),'Client',nonce,proof))
})
test('StorageFailure refuses damaged or overbroad key and directory modes',t=>{
  const {identity,dir,profile}=fixture(t)
  assert.throws(()=>bridgeIdentity(profile,'not-a-uuid'))
  identity()
  const file=path.join(dir,fs.readdirSync(dir)[0])
  assert.equal(fs.statSync(file).mode&0o777,0o600)
  fs.chmodSync(dir,0o755)
  assert.throws(identity)
  fs.chmodSync(dir,0o700)
  fs.chmodSync(file,0o644)
  assert.throws(identity)
  fs.chmodSync(file,0o600)
  fs.writeFileSync(file,'damaged')
  assert.throws(identity)
})
test('a late trust-store decision cannot restore a disconnected peer',{timeout:10000},async t=>{
  const {identity}=fixture(t)
  const signer=identity()
  const events=new EventEmitter()
  let release
  const transport=createTransport({
    onResume:()=>new Promise(resolve=>{release=resolve;events.emit('checking')}),
    onDisconnect:()=>events.emit('disconnect'),
    onPair:()=>assert.fail(),onRequest:()=>assert.fail()
  })
  const endpoint=await transport.start()
  t.after(()=>transport.stop())
  const socket=net.createConnection(endpoint)
  t.after(()=>socket.destroy())
  const challenge=once(createInterface({input:socket}),'line')
  socket.write(JSON.stringify({type:'pair',name:'Client',studio:signer})+'\n')
  const {nonce}=JSON.parse((await challenge)[0])
  const checking=once(events,'checking')
  socket.write(JSON.stringify({type:'proof',proof:signer.prove('Client',nonce)})+'\n')
  await checking
  const disconnected=once(events,'disconnect')
  socket.end()
  await disconnected
  release(true)
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(transport.clients(),[])
})
test('SameName and RevokeAndReconnect, no first-call replay across approval',{timeout:15000},async t=>{
  const {identity,profile}=fixture(t)
  const transportEvents=new EventEmitter()
  let trusted,invocations=0
  const transport=createTransport({
    onResume:async({studio})=>!!trusted&&trusted.configId===studio.configId&&trusted.fingerprint===studio.fingerprint,
    onDisconnect:()=>{},onPair:peer=>transportEvents.emit('request',peer),
    onRequest:async(id,rpc)=>{
      if(rpc.method==='initialize'){
        const {version,waves,studio}=rpc.params.capabilities.experimental.hearth
        assert.deepEqual({version,waves,studio},{version:'4.0',waves:['A','B','C','D'],studio:2})
        return {...rpc.params,capabilities:{...rpc.params.capabilities,tools:{}},serverInfo:{name:'Hearth Studio',version:require('../package.json').version}}
      }
      if(rpc.method==='tools/call')return {received:++invocations}
      return {}
    }
  })
  const endpoint=await transport.start()
  t.after(()=>transport.stop())
  async function launch(makeIdentity){
    const input=new PassThrough(),output=new PassThrough()
    const stop=serveWorkspace(input,output,{identity:makeIdentity,label:'Client',
      resolve:()=>({endpoint,waves:['A','B','C','D']}),connect:net.createConnection,
      show:()=>Object.assign(new EventEmitter(),{kill(){},})})
    t.after(stop)
    let id=0
    const call=async(method,params={})=>{
      const reply=once(output,'data')
      input.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
      return JSON.parse((await reply)[0]).result
    }
    await call('initialize',{protocolVersion:'2025-06-18'})
    const inventory=await call('tools/list')
    const {tools}=require('../electron/studio-tools.cjs')
    assert.deepEqual(inventory.tools.map(t=>t.name),tools.map(t=>t.name))
    return {stop,run:()=>call('tools/call',{name:tools[0].name,arguments:{}})}
  }
  const first=await launch(identity)
  const pending=once(transportEvents,'request')
  assert.equal((await first.run()).structuredContent.status,'pairing_required')
  const [peer]=await pending
  trusted=peer.studio
  assert.deepEqual(transport.pending()[0].studio,trusted)
  assert.ok(transport.confirm(peer.id,peer.code))
  first.stop()
  assert.equal(invocations,0)
  const second=await launch(identity)
  assert.deepEqual(await second.run(),{received:1})
  second.stop()
  const third=await launch(()=>bridgeIdentity(profile,randomUUID()))
  assert.equal((await third.run()).structuredContent.status,'pairing_required')
  third.stop()
  trusted=null
  const fourth=await launch(identity)
  assert.equal((await fourth.run()).structuredContent.status,'pairing_required')
  assert.equal(invocations,1)
})
test('cancellation before resume removes the original call',{timeout:10000},async t=>{
  const {identity}=fixture(t)
  const events=new EventEmitter()
  let release
  const transport=createTransport({
    onResume:()=>new Promise(resolve=>{release=resolve;events.emit('checking')}),
    onDisconnect:()=>events.emit('disconnected'),
    onPair:()=>assert.fail(),onRequest:()=>assert.fail()
  })
  const endpoint=await transport.start()
  t.after(()=>transport.stop())
  const input=new PassThrough(),output=new PassThrough(),replies=[]
  output.on('data',chunk=>replies.push(JSON.parse(chunk)))
  t.after(serveWorkspace(input,output,{identity,label:'Client',resolve:()=>({endpoint,waves:['A','B','C','D']}),
    connect:net.createConnection,show:()=>assert.fail()}))
  const rpc=(id,method,params)=>input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  rpc(1,'initialize',{protocolVersion:'2025-06-18'})
  const checking=once(events,'checking')
  rpc(2,'tools/call',{name:'studio_status',arguments:{}})
  await checking
  const disconnected=once(events,'disconnected')
  rpc(undefined,'notifications/cancelled',{requestId:2})
  await disconnected
  release(true)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(replies[1].result.structuredContent.status,'cancelled')
  assert.equal(replies.length,2)
})
