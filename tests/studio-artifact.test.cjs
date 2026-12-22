// Synthetic owner, real Studio controller, journal, chart generator and image loader.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {setTimeout:delay}=require('node:timers/promises')
const {createStudioAccess}=require('../electron/studio-access.cjs')
const {createStudioFiles}=require('../electron/studio-files.cjs')
const {localImage}=require('../electron/files.cjs')
const {privateRecords}=require('../electron/private-records.cjs')
const {createStudioOpen}=require('../electron/studio-open.cjs')
const {EventEmitter}=require('node:events')
const csv='Category,Amount,Currency\nTravel,10.00,USD\nFood,20.00,USD\nTravel,30.00,USD'
async function fixture(t){
  const temp=await fs.mkdtemp(path.resolve('test-results/report-integrity-'))
  t.after(()=>fs.rm(temp,{recursive:true,force:true}))
  const root=path.join(temp,'Project'),profile=path.join(temp,'Profile')
  await fs.mkdir(root);await fs.mkdir(profile)
  let locked=false
  const protection={seal:(k,v)=>JSON.stringify([k,v]),open:(k,s)=>{
    if(locked)throw Error('Locked')
    const [key,value]=JSON.parse(s);assert.equal(k,key);return value
  }}
  const records=privateRecords(profile,protection)
  const sheet='Costs.csv',chart='Costs.svg',report='Report.md'
  const file=name=>path.join(root,name)
  await fs.writeFile(file(sheet),csv)
  let review=()=>true
  const webContents=new EventEmitter()
  const win={webContents,isVisible:()=>true,isDestroyed:()=>false,isMinimized:()=>false}
  const editor=createStudioOpen({windowFor:()=>win,checkFile:()=>{},register:()=>{}})
  let acknowledged
  webContents.send=(event,{id})=>{
    assert.equal(event,'hearth:studio-open')
    setImmediate(async()=>{
      const doc=await editor.read(id)
      acknowledged=doc.path
      await editor.ack(id,'opened',doc.token)
    })
  }
  const options={records,profile,isOpen:()=>false,open:editor.open,pick:async()=>root,confirm:async(title)=>title.startsWith('Review changes')?review():true}
  const engine=createStudioFiles(options)
  const connection=async(mode='full')=>{
    const a=createStudioAccess(options)
    await a.restore()
    a.attach({id:'local',name:'Synthetic',studio:{configId:'project',fingerprint:'test'}})
    const api=a.api(()=>{})
    const {id:folder}=await api.pickStudioFolder()
    await api.authorizeStudio('local',{mode,folderIds:[folder],remember:false,reconnect:false})
    const call=(name,args)=>a.run('local','studio_'+name,args,()=>{})
    const read=(name,revision)=>call('read',{folder,path:name,...(revision?{revision}:{})})
    const list=(args={})=>call('list',{folder,...args})
    const apply=async(operationId,changes,sources=[])=>{
      let result=await call('apply',{folder,operationId,changes,...(sources.length?{sources}:{})})
      for(let i=0;result.status==='running'&&i<150;i++){
        await delay(100)
        result=await call('operation',{operationId})
      }
      return result
    }
    return {apply,call,read,list,folder}
  }
  const owner=await connection()
  const sheetRevision=(await owner.read(sheet)).revision
  const chartInput={path:sheet,folder:owner.folder,revision:sheetRevision,measure:'Amount',group:'Category'}
  const saved=await owner.apply('render',[{kind:'chart',path:chart,chart:chartInput}])
  assert.equal(saved.status,'completed',saved.message)
  const image=(name=chart)=>localImage(file(report),name,engine.chartImage)
  return {...owner,file,connection,chart,report,saved,engine,image,records,lock:()=>{locked=true},
    setReview:fn=>{review=fn},opened:()=>acknowledged}
}
test('Generated chart is discoverable, readable, revision-pinned and loaded from the same bytes after restart',async t=>{
  const f=await fixture(t)
  const a=await f.connection('read-only')
  const entry=(await a.list()).entries.find(e=>e.path===f.chart)
  assert.equal(entry.format,'svg')
  assert.equal(entry.revision,f.saved.entries[0].revision)
  const svg=await a.read(f.chart,entry.revision)
  assert.match(svg.text,/Travel: 40 USD/)
  assert.equal(Buffer.byteLength(svg.text),entry.size)
  assert.equal(svg.nextCursor,null)
  const page=await a.call('read_many',{folder:a.folder,paths:[f.chart,'Costs.csv']})
  assert.deepEqual(page.entries[0],svg)
  const data=await f.image()
  assert.equal(data,'data:image/svg+xml;base64,'+Buffer.from(svg.text).toString('base64'))
  const md='![By category](Costs.svg)'
  const write=await f.apply('report',[{kind:'write',path:f.report,text:md}],[{folder:f.folder,path:f.chart,revision:svg.revision}])
  assert.equal(write.status,'completed',write.message)
  const rev=(await f.read(f.report)).revision
  const receipt=await f.call('open',{folder:f.folder,path:f.report,revision:rev})
  assert.deepEqual(receipt,{status:'opened',revision:rev})
  assert.equal(f.opened(),f.file(f.report))
  await assert.rejects(f.call('open',{folder:f.folder,path:f.chart}),/Markdown/)
  await assert.rejects(a.apply('bad',[{path:f.chart,kind:'delete',revision:svg.revision}]),/Read-only/)
  await f.engine.rollback(f.saved.id)
  await assert.rejects(f.image())
  assert.ok(!(await f.list()).entries.some(e=>e.path===f.chart))
})
test('Unverified, hidden, aliased, changed and locked charts never become readable images or ordinary writes',async t=>{
  const f=await fixture(t)
  const entry=await f.read(f.chart)
  await fs.copyFile(f.file(f.chart),f.file('copy.svg'))
  await fs.symlink('Costs.svg',f.file('link.svg'))
  for(const p of ['copy.svg','link.svg','.secret.svg','../Costs.svg']){
    await assert.rejects(f.read(p))
    await assert.rejects(f.image(p))
  }
  assert.deepEqual((await f.list()).entries.map(x=>x.path),['Costs.csv','Costs.svg'])
  await assert.rejects(f.apply('raw',[{kind:'write',path:'raw.svg',text:entry.text}]),/Raw SVG/)
  assert.equal((await f.apply('remove',[{kind:'delete',path:f.chart,revision:entry.revision}])).status,'failed')
  await fs.writeFile(f.file(f.chart),entry.text+' ')
  await assert.rejects(f.image())
  await assert.rejects(f.read(f.chart))
  assert.deepEqual((await f.list()).entries.map(x=>x.path),['Costs.csv'])
  f.lock()
  assert.equal((await f.read('Costs.csv')).text,csv)
  assert.deepEqual((await f.list()).entries.map(x=>x.path),['Costs.csv'])
  await assert.rejects(f.read(f.chart))
})
test('If the approved chart changes during review, a dependent report is never installed',async t=>{
  const f=await fixture(t)
  const a=await f.connection('supervised')
  const pinned=await a.read(f.chart)
  f.setReview(async()=>{await fs.appendFile(f.file(f.chart),' ');return true})
  const r=await a.apply('stale',[{kind:'write',path:f.report,text:'Changed'}],[{folder:a.folder,path:f.chart,revision:pinned.revision}])
  assert.equal(r.status,'failed')
  await assert.rejects(fs.access(f.file(f.report)))
})
