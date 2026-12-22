// A real synthetic filesystem and the native request coordinator, with only
// the window and renderer IPC replaced. No Electron installation is touched.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {EventEmitter}=require('node:events')
const {createHash}=require('node:crypto')
const path=require('node:path')
const fs=require('node:fs/promises')
const files=require('../electron/files.cjs')
const {createStudioOpen}=require('../electron/studio-open.cjs')

async function setup(t,timeout=10000){
  const root=await fs.mkdtemp(path.resolve('.test-studio-open-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  const file=path.join(root,'Report.md')
  await fs.writeFile(file,'# Synthetic report')
  const {token}=await files.read(file)
  const revision=createHash('sha256').update(token).digest('hex')
  const webContents=new EventEmitter(),requests=[],paths=[]
  webContents.send=(channel,req)=>{
    assert.equal(channel,'hearth:studio-open')
    requests.push(req)
  }
  const window={webContents,isDestroyed:()=>false,isMinimized:()=>false,isVisible:()=>true}
  const controller=new AbortController()
  const api=createStudioOpen({windowFor:()=>window,checkFile:f=>assert.equal(f,file),register:f=>paths.push(f),timeout})
  const open=()=>api.open(file,revision,controller.signal)
  return {api,open,controller,webContents,requests,paths,revision,file,token}
}

test('a queued request requires the selected editor acknowledgement and matching revision',async t=>{
  const {api,open,requests,paths,revision,file,token}=await setup(t)
  const result=open()
  const {id}=requests[0]
  assert.equal(api.isOpening(file),true)
  assert.throws(open,/busy/)
  assert.equal(await api.read('unknown'),null)
  assert.equal(await api.ack('unknown','opened',token),false)
  assert.equal((await api.read(id)).token,token)
  assert.deepEqual(paths,[file])
  assert.equal(await api.read(id),null)
  assert.equal(await api.ack(id,'opened',token),true)
  assert.deepEqual(await result,{status:'opened',revision})
  assert.equal(await api.ack(id,'opened',token),false)
  assert.equal(api.isOpening(file),false)
  assert.equal(await fs.readFile(file,'utf8'),'# Synthetic report')
})

test('stale disk contents before renderer fetch or after selection never report success',async t=>{
  for(const stage of ['before','after']){
    const {api,open,requests,file,token}=await setup(t)
    const result=assert.rejects(open(),/file changed/)
    const {id}=requests[0]
    if(stage==='after')await api.read(id)
    await fs.writeFile(file,'# Changed')
    if(stage==='before')assert.equal(await api.read(id),null)
    else assert.equal(await api.ack(id,'opened',token),false)
    await result
    assert.equal(await fs.readFile(file,'utf8'),'# Changed')
  }
})

test('renderer refusal, stale acknowledgements and early acknowledgements fail closed',async t=>{
  const {api,open,requests,token}=await setup(t)
  for(const status of ['early','conflict','unavailable','wrong-token']){
    const result=assert.rejects(open(),/STUDIO:/)
    const {id}=requests.at(-1)
    if(status!=='early')await api.read(id)
    assert.equal(await api.ack(id,status==='early'||status==='wrong-token'?'opened':status,status==='wrong-token'?'wrong':token),false)
    await result
  }
})

test('cancel, window loss, navigation and timeout release every request and ignore late replies',async t=>{
  for(const stage of ['cancel','destroyed','render-process-gone','did-start-navigation','timeout']){
    const {api,open,controller,webContents,requests,file,token}=await setup(t,stage==='timeout'?30:10000)
    const result=assert.rejects(open(),/could not confirm/)
    const {id}=requests[0]
    if(stage==='cancel')controller.abort()
    else if(stage!=='timeout')webContents.emit(stage)
    await result
    assert.equal(api.isOpening(file),false)
    assert.deepEqual(webContents.eventNames(),[])
    assert.equal(await api.read(id),null)
    assert.equal(await api.ack(id,'opened',token),false)
  }
})
