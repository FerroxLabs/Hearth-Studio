const test=require('node:test')
const assert=require('node:assert/strict')
const {PassThrough,Duplex}=require('node:stream')
const {EventEmitter}=require('node:events')
const {serveWorkspace}=require('../scripts/murage-stdio.cjs')

// A persistent stdio client with disposable native sockets. Pairing is simulated,
// and host requests only reach a socket after the exact workspace handshake.
function fixture(t){
  const input=new PassThrough(),output=new PassThrough(),replies=[],sessions=[]
  const waves=['A','B','C','D']
  let live
  output.on('data',chunk=>replies.push(JSON.parse(chunk)))
  t.after(serveWorkspace(input,output,{
    label:'Synthetic',
    resolve:()=>{if(!live)throw Error('Offline');return {waves:live,endpoint:'fixture'}},
    connect:()=>{
      const frames=[]
      const socket=new Duplex({read(){},write(line,encoding,done){frames.push(JSON.parse(line));done()}})
      const push=frame=>socket.emit('data',Buffer.from(JSON.stringify(frame)+'\n'))
      sessions.push({frames,socket,push})
      return socket
    },
    show:()=>Object.assign(new EventEmitter(),{kill(){}})
  }))
  let id=0
  const send=(method,params)=>input.write(JSON.stringify({jsonrpc:'2.0',id:++id,method,params})+'\n')
  send('initialize',{protocolVersion:'2025-06-18'})
  send('tools/list')
  const call=(name,args={})=>send('tools/call',{name,arguments:args})
  const status=()=>replies.at(-1).result.structuredContent.status
  function pair(workspace=1){
    const {socket,frames,push}=sessions.at(-1)
    socket.emit('connect')
    push({type:'challenge',code:'000000'})
    push({type:'paired',id:'synthetic'})
    const init=frames.at(-1)
    assert.equal(init.params.capabilities.experimental.hearth.workspace,1)
    const result=structuredClone(replies[0].result)
    result.capabilities.experimental.hearth.workspace=workspace
    push({jsonrpc:'2.0',id:init.id,result})
  }
  return {replies,sessions,call,status,pair,online:(value=waves)=>{live=value}}
}

test('workspace inventory remains available offline and refuses changed groups',t=>{
  const f=fixture(t)
  const names=f.replies[1].result.tools.map(tool=>tool.name)
  assert.equal(new Set(names).size,37)
  for(const name of ['job_status','end_job','request_job','create_draft'])assert.ok(names.includes(name))
  f.call('job_status')
  assert.equal(f.status(),'unavailable')
  f.online(['A'])
  f.call('list_shared_documents')
  assert.equal(f.status(),'configuration_changed')
  assert.equal(f.sessions.length,0)
  f.online()
  f.call('request_job')
  f.pair(0)
  assert.ok(f.sessions[0].socket.destroyed)
})

test('draft first prompts once, interruption clears pending calls, no replay on reconnect',t=>{
  const f=fixture(t)
  f.online()
  f.call('request_job',{kind:'draft'})
  assert.equal(f.status(),'pairing_required')
  f.call('job_status')
  assert.equal(f.sessions.length,1)
  f.pair()
  const first=f.sessions[0]
  assert.equal(first.frames.at(-1).method,'notifications/initialized')
  assert.ok(!first.frames.some(r=>r.method==='tools/call'))
  f.call('job_status')
  const id=first.frames.at(-1).id
  first.push({jsonrpc:'2.0',id,result:{content:[{type:'text',text:'idle'}]}})
  assert.equal(f.replies.at(-1).id,id)
  f.call('request_job')
  first.socket.emit('end')
  assert.equal(f.status(),'interrupted')
  f.call('list_shared_documents')
  assert.equal(f.status(),'pairing_required')
  f.pair()
  assert.equal(f.sessions.length,2)
  assert.ok(!f.sessions[1].frames.some(r=>r.method==='tools/call'))
  first.socket.emit('close')
  f.call('list_shared_documents')
  assert.equal(f.sessions[1].frames.at(-1).params.name,'list_shared_documents')
})

test('expired challenge permits a fresh pairing on the same stdio stream',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const f=fixture(t)
  f.online()
  f.call('request_job')
  f.sessions[0].socket.emit('connect')
  f.sessions[0].push({type:'challenge',code:'000000'})
  t.mock.timers.tick(60001)
  assert.ok(f.sessions[0].socket.destroyed)
  f.call('request_job')
  assert.equal(f.sessions.length,2)
  assert.equal(f.status(),'pairing_required')
})

test('packaged entry point accepts only the explicit workspace version offline',t=>{
  const {spawnSync}=require('node:child_process')
  const source=require('esbuild').buildSync({entryPoints:['scripts/murage-stdio.cjs'],bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text
  const fs=require('node:fs')
  const path=require('node:path')
  const dir=fs.mkdtempSync(path.join(process.cwd(),'.workspace-stdio-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const launcher=path.join(dir,'hearth-mcp.cjs')
  fs.writeFileSync(launcher,source)
  function run(selector){
    const requests=[{id:1,method:'initialize',params:{protocolVersion:'2025-06-18'}},{id:2,method:'tools/list'},
      {id:3,method:'tools/call',params:{name:'job_status',arguments:{}}}]
    return spawnSync(process.execPath,[launcher,selector],
      {input:requests.map(r=>JSON.stringify({...r,jsonrpc:'2.0'})+'\n').join(''),encoding:'utf8',timeout:5000,
       env:{HEARTH_AGENT_PROFILE:'/missing/profile.json'}})
  }
  const offline=run('--workspace-v1')
  assert.equal(offline.status,0,offline.stderr)
  const replies=offline.stdout.trim().split('\n').map(l=>JSON.parse(l))
  assert.equal(replies[1].result.tools.length,37)
  assert.equal(replies[2].result.structuredContent.status,'unavailable')
  assert.equal(run('--workspace-v2').status,1)
})
