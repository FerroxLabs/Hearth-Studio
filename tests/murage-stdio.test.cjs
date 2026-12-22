const test=require('node:test')
const assert=require('node:assert/strict')
const {PassThrough,Duplex}=require('node:stream')
const {EventEmitter}=require('node:events')
const {serve,serveTurn}=require('../scripts/murage-stdio.cjs')
const {tools}=require('../electron/mcp-contract.json')
function setup(t,adapter=serve){
  const input=new PassThrough(),output=new PassThrough(),client=[],backend=[]
  const socket=new Duplex({read(){},write(bytes,enc,done){backend.push(JSON.parse(bytes));done()}})
  const popup=new EventEmitter()
  let closed=false
  popup.kill=()=>closed=true
  output.on('data',chunk=>client.push(JSON.parse(chunk)))
  const stop=adapter(input,output,socket,code=>{assert.equal(code,'000000');return popup})
  t.after(stop)
  socket.emit('connect')
  const send=(id,method,params={})=>input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  const push=value=>socket.emit('data',Buffer.from(JSON.stringify(value)+'\n'))
  const challenge=()=>push({type:'challenge',code:'000000'})
  const pair=()=>push({type:'paired',id:'synthetic-peer'})
  const initialize=()=>send(1,'initialize',{protocolVersion:'2025-06-18'})
  return {input,socket,send,push,challenge,pair,initialize,client,backend,closed:()=>closed}
}
test('public discovery responds before approval, never forwards or queues an early tool',async t=>{
  const s=setup(t)
  s.initialize()
  s.challenge()
  await new Promise(r=>setImmediate(r))
  assert.equal(s.client[0].result.serverInfo.version,require('../package.json').version)
  s.send(undefined,'notifications/initialized')
  s.send(2,'tools/list')
  assert.deepEqual(s.client[1].result.tools,tools)
  s.send(3,'tools/call',{name:'list_shared_documents'})
  assert.equal(s.client[2].error.code,-32000)
  assert.equal(s.backend.length,1)
  assert(!JSON.stringify(s.client).includes('000000'))
  s.pair()
  assert.ok(s.closed())
  assert.equal(s.backend[1].method,'initialize')
  s.send(4,'tools/call')
  assert.ok(s.client[3].error)
  s.push({jsonrpc:'2.0',id:s.backend[1].id,result:s.client[0].result})
  assert.deepEqual(s.backend.map(x=>x.method),[undefined,'initialize','notifications/initialized'])
  s.send(5,'tools/call',{name:'list_shared_documents'})
  assert.equal(s.backend[3].id,5)
  s.push({id:5,jsonrpc:'2.0',result:{content:[]}})
  assert.equal(s.client.at(-1).id,5)
})
test('declined or terminated client dismisses prompt and cannot forward calls',t=>{
  const s=setup(t)
  s.challenge()
  s.socket.emit('end')
  assert.ok(s.closed())
  assert.equal(s.backend.length,1)
})
test('early pairing still requires valid protocol and matching backend',t=>{
  const s=setup(t)
  s.challenge()
  s.pair()
  s.send(9,'initialize',{protocolVersion:'unknown'})
  assert.ok(s.client[0].error)
  s.initialize()
  s.push({jsonrpc:'2.0',id:s.backend[1].id,result:{protocolVersion:'wrong'}})
  assert.ok(s.socket.destroyed)
  assert.equal(s.backend.length,2)
})

test('real isolated agent sustains a paired client and revokes its grant on stdin close', {timeout:15000}, async t=>{
  const net=require('node:net')
  const {once}=require('node:events')
  const {setTimeout:delay}=require('node:timers/promises')
  const {createInterface}=require('node:readline')
  const {createAgent}=require('../electron/agent.cjs')
  const {protocols}=require('../electron/mcp-contract.json')
  const revoked=[],events=[]
  const studio=createAgent({send:()=>{throw Error('Unexpected fixture mutation')},revoked:id=>revoked.push(id)})
  const input=new PassThrough(),output=new PassThrough()
  let stop=()=>{}
  let socket
  t.after(async()=>{
    stop()
    socket?.destroy()
    input.destroy()
    output.destroy()
    await studio.stop()
  })
  await studio.start()
  // Resolve only the socket allocated by this test's new agent.
  assert.equal(studio.status().clients.length,0)
  assert.equal(studio.status().grants.length,0)
  const endpoint=studio.config('Synthetic client').env.HEARTH_AGENT_SOCKET
  const popup=new EventEmitter()
  let dismissed=false
  popup.kill=()=>dismissed=true
  let showChallenge
  const challenge=new Promise(resolve=>showChallenge=resolve)
  socket=net.createConnection(endpoint)
  stop=serve(input,output,socket,code=>{
    showChallenge(code)
    return popup
  },event=>events.push(event))
  const messages=createInterface({input:output})
  let seq=0
  async function rpc(method,params={}){
    const id=++seq
    const response=once(messages,'line',{signal:AbortSignal.timeout(2500)})
    input.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
    const [line]=await response
    const frame=JSON.parse(line)
    assert.equal(frame.id,id)
    return frame
  }
  const list=()=>rpc('tools/call',{name:'list_shared_documents',arguments:{}})
  const parse=response=>JSON.parse(response.result.content[0].text)
  const code=await Promise.race([challenge,delay(4000).then(()=>{throw Error('Synthetic pairing prompt timed out')})])
  assert.ok(typeof code==='string'&&/^\d{6}$/.test(code))
  const protocolVersion=protocols.at(-1)
  const hello=await rpc('initialize',{protocolVersion})
  assert.equal(hello.result.protocolVersion,protocolVersion)
  assert.ok(!JSON.stringify(hello).includes(code),'Discovery disclosed a synthetic challenge')
  input.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})+'\n')
  assert.deepEqual((await rpc('tools/list')).result.tools,tools)
  assert.equal((await list()).error.code,-32000)
  const pending=studio.status().pending
  assert.equal(pending.length,1)
  const peer=pending[0].id
  studio.confirm(peer,code)
  // The synthetic UI approval and backend initialize round trip are asynchronous.
  let first
  for(let i=0;i<15;i++){
    await delay(50)
    first=await list()
    if(!first.error)break
    assert.equal(first.error.message,'Pair Murage in Hearth Local MCP, grant a selection, then try again.')
  }
  assert.ok(first?.result,'Paired backend never accepted the list request')
  assert.deepEqual(parse(first),[])
  assert.ok(dismissed)
  assert.ok(events.includes('paired')&&events.includes('ready'))
  await delay(5500)
  for(let i=0;i<3;i++){
    await delay(400)
    assert.deepEqual(parse(await list()),[])
    assert.equal(studio.status().clients.length,1)
    assert.equal(studio.status().grants.length,0)
  }
  const grant=studio.grant({client:peer,docId:'synthetic-document',name:'synthetic.md',revision:0,
    start:0,end:9,text:'synthetic',actions:['list','read'],expiresAt:Date.now()+60000})
  assert.deepEqual(parse(await list()),[grant])
  input.end()
  for(let i=0;i<40&&studio.status().clients.length;i++)await delay(50)
  assert.equal(studio.status().clients.length,0)
  assert.equal(studio.status().grants.length,0)
  assert.deepEqual(revoked,[grant.id])
  assert.ok(socket.destroyed)
  assert.ok(events.includes('client-end'))
})

test('dismissing a real prompt subprocess does not terminate the serving bridge', {timeout:10000,skip:process.platform==='win32'}, async t=>{
  const {spawn}=require('node:child_process')
  const {once}=require('node:events')
  const {setTimeout:delay}=require('node:timers/promises')
  const {createInterface}=require('node:readline')
  // Run the actual serve implementation in its own Node process. The dummy
  // backend is entirely in-memory and the prompt only holds an event loop.
  const script=String.raw`
    const {Duplex}=require('node:stream')
    const {spawn}=require('node:child_process')
    const {serve}=require(process.argv[1])
    const send=label=>process.send(label)
    const socket=new Duplex({read(){},write(bytes,encoding,done){
      const frame=JSON.parse(bytes.toString())
      if(frame.type==='pair')queueMicrotask(()=>emit({type:'challenge',code:'000000'}))
      if(frame.method==='initialize')queueMicrotask(()=>emit({jsonrpc:'2.0',id:frame.id,result:{
        protocolVersion:frame.params.protocolVersion,
        serverInfo:{name:'Hearth Studio',version:require(process.argv[2]).version},capabilities:{tools:{}}
      }}))
      done()
    }})
    const emit=frame=>socket.push(JSON.stringify(frame)+'\n')
    const stop=serve(process.stdin,process.stdout,socket,()=>{
      const prompt=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})
      prompt.once('spawn',()=>send('prompt-started'))
      prompt.once('exit',(code,signal)=>send(signal==='SIGTERM'?'prompt-terminated':'prompt-other-exit'))
      return prompt
    },send)
    process.once('SIGTERM',()=>{
      stop('terminated')
      process.disconnect()
    })
    process.on('message',message=>{
      if(message==='approve-fixture')emit({type:'paired',id:'synthetic-peer'})
    })
    socket.emit('connect')
  `
  const bridge=spawn(process.execPath,['-e',script,require.resolve('../scripts/murage-stdio.cjs'),require.resolve('../package.json')],{
    stdio:['pipe','pipe','pipe','ipc'],
  })
  const events=[],responses=[]
  let launchError=false
  bridge.on('error',()=>{launchError=true})
  bridge.on('message',event=>events.push(event))
  bridge.stderr.resume()
  const lines=createInterface({input:bridge.stdout})
  lines.on('line',line=>responses.push(JSON.parse(line)))
  t.after(async()=>{
    if(bridge.exitCode===null&&bridge.signalCode===null&&!launchError){
      const exit=once(bridge,'exit',{signal:AbortSignal.timeout(3000)})
      bridge.kill('SIGTERM')
      await exit
    }
  })
  async function waitFor(predicate){
    for(let i=0;i<60;i++){
      if(predicate())return
      assert.ok(!launchError&&bridge.exitCode===null&&bridge.signalCode===null,'Serving probe exited unexpectedly')
      await delay(50)
    }
    throw Error('Serving probe did not reach expected state')
  }
  function send(id,method,params={}){
    bridge.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  }
  await waitFor(()=>events.includes('prompt-started'))
  send(1,'initialize',{protocolVersion:'2025-06-18'})
  await waitFor(()=>responses.some(response=>response.id===1))
  assert.equal(responses[0].result.protocolVersion,'2025-06-18')
  bridge.send('approve-fixture')
  await waitFor(()=>events.includes('ready')&&events.includes('prompt-terminated'))
  assert.ok(events.includes('paired'))
  send(2,'ping')
  await waitFor(()=>responses.some(response=>response.id===2))
  assert.deepEqual(responses.find(response=>response.id===2).result,{})
  assert.equal(bridge.exitCode,null)
  assert.ok(!events.includes('terminated'))
  const exited=once(bridge,'exit',{signal:AbortSignal.timeout(3000)})
  bridge.kill('SIGTERM')
  const [exitCode,signal]=await exited
  assert.equal(exitCode,0)
  assert.equal(signal,null)
  assert.ok(events.includes('terminated'))
})

for(const end of ['cancel','timeout']){
  test('Murage list wait ignores late replies after '+end,t=>{
    t.mock.timers.enable({apis:['setTimeout']})
    const s=setup(t,serveTurn)
    s.challenge()
    s.initialize()
    s.send(0,'tools/call',{name:'list_shared_documents',arguments:{}})
    s.send(2,'ping')
    assert.deepEqual(s.client.map(r=>r.id),[1,2])
    t.mock.timers.tick(58000)
    assert.equal(s.client.length,2,'List consumed its wait before pairing')
    s.pair()
    s.push({jsonrpc:'2.0',id:s.backend[1].id,result:s.client[0].result})
    const check=s.backend.at(-1)
    assert.equal(check.params.name,'list_shared_documents')
    assert.notEqual(check.id,0)
    s.send(undefined,'notifications/cancelled',{requestId:7})
    t.mock.timers.tick(89999)
    assert.equal(s.client.length,2)
    if(end==='cancel')s.send(undefined,'notifications/cancelled',{requestId:0})
    t.mock.timers.tick(1)
    if(end==='timeout'){
      assert.equal(s.client.at(-1).id,0)
      assert.ok(s.client.at(-1).error)
    }
    s.push({jsonrpc:'2.0',id:check.id,result:{content:[{type:'text',text:'[]'}]}})
    t.mock.timers.tick(2000)
    assert.equal(s.backend.at(-1).method,'notifications/hearth/share_wait')
    assert.deepEqual(s.backend.at(-1).params,{until:0,expired:end==='timeout'})
    assert.equal(s.client.length,end==='cancel'?2:3)
    s.send(3,'tools/call',{name:'list_shared_documents'})
    if(end==='cancel'){
      assert.equal(s.backend.at(-1).id,3)
    }else{
      const retry=s.backend.at(-1)
      assert.notEqual(retry.id,check.id)
      assert.notEqual(retry.id,3)
      assert.equal(retry.params.name,'list_shared_documents')
      const metadata={content:[{type:'text',text:JSON.stringify([{id:'fixture',actions:['list','read']}])}]}
      s.push({jsonrpc:'2.0',id:check.id,result:metadata})
      t.mock.timers.tick(89999)
      assert.equal(s.client.length,3)
      s.push({jsonrpc:'2.0',id:retry.id,result:metadata})
      assert.deepEqual(s.client.at(-1),{jsonrpc:'2.0',id:3,result:metadata})
      assert.equal(s.backend.filter(frame=>frame.method==='initialize').length,1)
      s.send(4,'tools/call',{name:'list_shared_documents'})
      assert.equal(s.backend.at(-1).id,4)
    }
  })
}
test('Murage admits only an empty list wait and rejects duplicate IDs',t=>{
  const s=setup(t,serveTurn)
  s.challenge()
  s.initialize()
  for(const args of [null,[],{doc:'invalid'}]){
    s.send(2,'tools/call',{name:'list_shared_documents',arguments:args})
    assert.equal(s.client.at(-1).error.code,-32602)
  }
  s.send('wait','tools/call',{name:'list_shared_documents'})
  s.send('another','tools/call',{name:'list_shared_documents'})
  assert.equal(s.client.at(-1).id,'another')
  assert.ok(s.client.at(-1).error)
  s.send('wait','ping')
  assert.ok(s.socket.destroyed)
  assert.equal(s.backend.length,1)
})
test('second timeout ends the wait budget without claiming the user never granted access',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const s=setup(t,serveTurn)
  s.challenge()
  s.initialize()
  s.pair()
  s.push({jsonrpc:'2.0',id:s.backend[1].id,result:s.client[0].result})
  for(const id of [2,3]){
    s.send(id,'tools/call',{name:'list_shared_documents',arguments:{}})
    const probe=s.backend.at(-1)
    assert.notEqual(probe.id,id)
    t.mock.timers.tick(90000)
    assert.equal(s.client.at(-1).id,id)
    assert.ok(s.client.at(-1).error)
  }
  assert.match(s.client.at(-1).error.message,/Check active access/)
  s.send(4,'tools/call',{name:'list_shared_documents'})
  assert.equal(s.backend.at(-1).id,4)
  assert.equal(s.backend.filter(frame=>frame.method==='initialize').length,1)
})
