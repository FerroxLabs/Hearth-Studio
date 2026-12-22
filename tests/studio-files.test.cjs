const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {createStudioFiles,identifyRoot}=require('../electron/studio-files.cjs')

async function fixture(t){
  await fs.mkdir('test-results',{recursive:true})
  const dir=await fs.mkdtemp(path.resolve('test-results','studio-files-'))
  t.after(()=>fs.rm(dir,{recursive:true,force:true}))
  const profile=path.join(dir,'profile'),folder=path.join(dir,'docs')
  await Promise.all([profile,folder].map(d=>fs.mkdir(d)))
  const root={...await identifyRoot(folder,profile),id:'r'}
  const context={id:'synthetic',name:'Studio test',mode:'full',roots:[root],check(){},review:async()=>false}
  const records={data:null,load:async()=>records.data,store:async(k,v)=>{records.data=v}}
  const open=new Set()
  const options={records,isOpen:p=>open.has(p)}
  const engine=createStudioFiles(options)
  const run=(op,input={})=>engine.run('studio_'+op,{folder:'r',...input},context)
  const apply=(operationId,changes)=>run('apply',{operationId,changes})
  return {context,run,apply,records,open,options,engine,dir,profile,folder}
}
const write=(path,text,revision)=>({kind:'write',path,text,revision})

test('ModeMatrix, recoverable nested batch, history, delete and replay',async t=>{
  const {context,apply,run,engine,options,folder}=await fixture(t)
  const changes=[{kind:'mkdir',path:'nested'},write('nested/test.md','Hello'),write('nested/data.csv','Name,Count\nA,20')]
  context.mode='read-only'
  await assert.rejects(apply('test',changes),/Read-only/)
  context.mode='supervised'
  await assert.rejects(apply('test',changes),/declined/)
  assert.deepEqual(await fs.readdir(folder),[])
  context.review=async text=>text.includes('nested/data.csv')
  const first=await apply('test',changes)
  assert.deepEqual(await apply('test',changes),first)
  assert.equal((await run('list',{path:'nested'})).entries.length,2)
  context.mode='full'
  const file='nested/test.md',old=await run('read',{path:file})
  const replace=await apply('update',[write(file,'World',old.revision)])
  const read=()=>run('read',{path:file})
  assert.equal((await read()).text,'World')
  const removed=await apply('delete',[{kind:'delete',path:file,revision:(await read()).revision}])
  await assert.rejects(read())
  await createStudioFiles(options).rollback(removed.id)
  assert.equal((await read()).text,'World')
  assert.equal((await engine.history()).length,3)
  assert.ok(replace.id)
})

test('Bounds reject profile, parent, hidden names, links, open editor and folder replacement',async t=>{
  const {folder,dir,profile,run,apply,open}=await fixture(t)
  await assert.rejects(identifyRoot(profile,profile))
  await assert.rejects(identifyRoot(dir,profile))
  const original=path.join(dir,'other.md')
  await fs.writeFile(original,'excluded')
  await fs.symlink(original,path.join(folder,'link.md'))
  await fs.link(original,path.join(folder,'hard.md'))
  await fs.symlink(profile,path.join(folder,'jump'))
  for(const name of ['../other.md','link.md','hard.md','jump/new.md','.hidden.md','new.pdf','/other.md','foo\\bar.md'])
    await assert.rejects(apply('refuse',[write(name,'bad')]))
  assert.equal(await fs.readFile(original,'utf8'),'excluded')
  assert.deepEqual((await run('list')).entries,[])
  open.add(path.join(folder,'open.md'))
  await assert.rejects(apply('refuse',[write('open.md','bad')]),/editor/)
  await fs.rename(folder,folder+'-old')
  await fs.mkdir(folder)
  await assert.rejects(run('list'),/changed/)
})

test('Conflict and cancellation preserve originals, rollback refuses subsequent edits',async t=>{
  const {folder,run,apply,context,engine}=await fixture(t)
  const file=path.join(folder,'original.md')
  await fs.writeFile(file,'old')
  const revision=(await run('read',{path:'original.md'})).revision
  await assert.rejects(apply('stale',[write('original.md','new','stale')]),/changed/)
  const committed=await apply('update',[write('original.md','new',revision)])
  await engine.rollback(committed.id)
  assert.equal(await fs.readFile(file,'utf8'),'old')
  const controller=new AbortController()
  context.signal=controller.signal
  const temp=path.join(folder,'temp.md')
  context.check=()=>{ if(require('fs').existsSync(temp))controller.abort() }
  await assert.rejects(apply('cancel',[write('temp.md','one'),write('two.md','two')]),/cancelled/)
  assert.deepEqual(await fs.readdir(folder),['original.md'])
  context.check=()=>{}
  context.signal=undefined
  const last=await apply('last',[write('new.md','agent')])
  await fs.writeFile(path.join(folder,'new.md'),'external')
  await assert.rejects(engine.rollback(last.id),/changed/)
  assert.equal(await fs.readFile(path.join(folder,'new.md'),'utf8'),'external')
})

test('300 notes enumerate with stable pages and transform into a single CSV batch',async t=>{
  const {folder,run,apply}=await fixture(t)
  await Promise.all(Array.from({length:300},(_,i)=>fs.writeFile(path.join(folder,i+'.md'),'Cost '+i)))
  let cursor=0
  const rows=[]
  do{
    const page=await run('list',{cursor})
    for(const entry of page.entries)rows.push([entry.path,(await run('read',entry)).text.slice(5)])
    cursor=page.nextCursor
  }while(cursor!==null)
  assert.equal(new Set(rows.map(([name])=>name)).size,300)
  assert.equal(rows.reduce((sum,[,n])=>sum+Number(n),0),44850)
  await apply('report',[write('costs.csv','File,Cost\n'+rows.map(row=>row.join(',')).join('\n'))])
  assert.equal((await run('read',{path:'costs.csv'})).text.split('\n').length,301)
})

test('Protected journal refuses writes when locked, restores after a restart, and refuses corruption',async t=>{
  const {context,profile,folder}=await fixture(t)
  let locked=false
  const fakeStorage={isEncryptionAvailable:()=>!locked,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()}
  const make=async()=>{
    const protection=await require('../electron/profile-protection.cjs').openProtection({profile,safeStorage:fakeStorage,platform:'darwin'})
    const records=require('../electron/private-records.cjs').privateRecords(profile,protection)
    return createStudioFiles({records,isOpen:()=>false})
  }
  const engine=await make()
  const file=path.join(folder,'before.md')
  await fs.writeFile(file,'Earlier sample content')
  const {revision}=await engine.run('studio_read',{folder:'r',path:'before.md'},context)
  const args={folder:'r',operationId:'replace',changes:[write('before.md','Next version',revision)]}
  locked=true
  await assert.rejects(engine.run('studio_apply',args,context))
  assert.equal(await fs.readFile(file,'utf8'),'Earlier sample content')
  locked=false
  const result=await engine.run('studio_apply',args,context)
  const sealed=path.join(profile,'studio-history.sealed')
  const bytes=await fs.readFile(sealed)
  assert.ok(!bytes.includes('before.md'))
  await (await make()).rollback(result.id)
  assert.equal(await fs.readFile(file,'utf8'),'Earlier sample content')
  await fs.writeFile(sealed,'bad record')
  await assert.rejects(engine.run('studio_apply',{folder:'r',operationId:'more',changes:[write('another.md','more')]},context))
  assert.deepEqual(await fs.readdir(folder),['before.md'])
})

test('Supervision presents scope and excerpts, rejects conflicting later target and rolls back prior writes',async t=>{
  const {context,folder,apply,run,engine}=await fixture(t)
  const target=path.join(folder,'target.md')
  await fs.writeFile(target,'old words')
  const {revision}=await run('read',{path:'target.md'})
  context.mode='supervised'
  let prompt
  context.review=async summary=>{
    prompt=summary
    await fs.writeFile(target,'changed elsewhere')
    return true
  }
  await assert.rejects(apply('drift',[write('first.md','a'.repeat(10000)),write('target.md','new words',revision)]))
  assert.match(prompt,/first.md.*omitted.*target.md.*Before "old words".*After "new words"/s)
  assert.equal(await fs.readFile(target,'utf8'),'changed elsewhere')
  assert.deepEqual(await fs.readdir(folder),['target.md'])
  assert.equal((await engine.history())[0].status,'rolled_back')
})

test('A page cursor pins the revision and never splits a surrogate pair',async t=>{
  const {folder,run}=await fixture(t)
  const pathName='large.md'
  const file=path.join(folder,pathName)
  await fs.writeFile(file,'a'.repeat(124999)+'🚢')
  const page=await run('read',{path:pathName})
  assert.equal(page.nextCursor,124999)
  const next={path:pathName,cursor:page.nextCursor,revision:page.revision}
  assert.equal((await run('read',next)).text,'🚢')
  await fs.appendFile(file,'!')
  await assert.rejects(run('read',next),/changed/)
})

test('Source guards track approved roots and revisions through review and every commit',async t=>{
  const {dir,profile,folder,run,context,engine,records}=await fixture(t)
  const other=path.join(dir,'inputs')
  await fs.mkdir(other)
  context.roots.push({...await identifyRoot(other,profile),id:'input'})
  const source=path.join(other,'Costs.md')
  await fs.writeFile(source,'100')
  const capture=async()=>({folder:'input',path:'Costs.md',revision:(await run('read',{folder:'input',path:'Costs.md'})).revision})
  const changes=[write('one.md','100'),write('two.md','100')]
  const sources=[await capture()]
  const submit=(operationId,inputs=sources)=>run('apply',{changes,sources:inputs,operationId})
  await assert.rejects(submit('bad',[{...sources[0],folder:'unknown'}]),/authorized/)
  await assert.rejects(submit('dup',[{...sources[0],folder:'r',path:'one.md'}]),/Duplicate/)
  await assert.rejects(submit('count',Array(301).fill(sources[0])),/300/)
  context.mode='supervised'
  context.review=async()=>{await fs.writeFile(source,'101');return true}
  await assert.rejects(submit('review'),/changed/)
  assert.deepEqual(await fs.readdir(folder),[])
  context.mode='full'
  const store=records.store
  let edited=false
  records.store=async(k,v)=>{
    await store(k,v)
    if(!edited&&require('fs').existsSync(path.join(folder,'one.md'))){
      edited=true
      await fs.writeFile(source,'102')
    }
  }
  await assert.rejects(submit('during',[await capture()]),/changed/)
  assert.ok(edited)
  assert.deepEqual(await fs.readdir(folder),[])
  assert.equal((await engine.history())[0].status,'rolled_back')
  const latest=await capture()
  assert.equal((await submit('fresh',[latest])).status,'completed')
  await assert.rejects(submit('fresh',sources),/Operation ID/)
})

// Replay the last durable intent immediately before install. The file is
// installed on disk, but the process never recorded its new identity.
test('Owner recovery keeps unknown writes and saves sealed originals separately',async t=>{
  const {folder,records,options,apply,run,context}=await fixture(t)
  const target=path.join(folder,'report.md')
  await fs.writeFile(target,'prior')
  const {revision}=await run('read',{path:'report.md'})
  const store=records.store
  let intent
  records.store=async(k,v)=>{
    if(JSON.parse(v)[0].status==='pending')intent=v
    await store(k,v)
  }
  const result=await apply('change',[write('report.md','after',revision)])
  records.data=intent
  const restarted=createStudioFiles(options)
  assert.equal((await restarted.lookup(context,'change')).status,'pending')
  assert.equal(await restarted.lookup({...context,id:'other'},'change'),undefined)
  assert.equal(await restarted.lookup({...context,roots:[{...context.roots[0],id:'another'}]},'change'),undefined)
  await assert.rejects(apply('blocked',[write('other.md','later')]),/Recover/)
  await fs.writeFile(target,'subsequent user edit')
  const recovered=await restarted.rollback(result.id)
  assert.equal(recovered.status,'recovered')
  assert.deepEqual(recovered.preserved,['report.md'])
  assert.equal(recovered.copies.length,1)
  assert.match(recovered.copies[0],/^Recovered [a-f0-9-]+\.md$/)
  assert.equal(await fs.readFile(target,'utf8'),'subsequent user edit')
  assert.equal(await fs.readFile(path.join(folder,recovered.copies[0]),'utf8'),'prior')
  assert.deepEqual((await createStudioFiles(options).history())[0],recovered)
  assert.deepEqual(await createStudioFiles(options).lookup(context,'change'),
    {id:result.id,operationId:'change',status:'recovered',count:1,at:recovered.at})
  await assert.rejects(restarted.rollback(result.id))
  assert.equal((await apply('resume',[write('other.md','later')])).status,'completed')
})

test('Crash after mkdir or new file leaves ambiguous entries untouched even on byte match',async t=>{
  const {folder,records,options,apply}=await fixture(t)
  let intent
  const store=records.store
  records.store=async(k,v)=>{
    if(JSON.parse(v)[0].status==='pending')intent=v
    await store(k,v)
  }
  for(const changes of [[{kind:'mkdir',path:'unknown'}],[{kind:'mkdir',path:'series'},write('series/note.txt','agent')]]){
    const last=changes.at(-1).path
    const result=await apply(last,changes)
    records.data=intent
    const summary=await createStudioFiles(options).rollback(result.id)
    assert.equal(summary.status,'recovered')
    assert.ok(summary.preserved.includes(last))
    assert.deepEqual(summary.copies,[])
    await fs.access(path.join(folder,last))
  }
})

test('Rollback preserves later files and can resume after nested folder removal',async t=>{
  const {folder,records,options,engine,apply}=await fixture(t)
  const make=dir=>[{kind:'mkdir',path:dir},{kind:'mkdir',path:dir+'/sub'},write(dir+'/sub/note.md','example')]
  const result=await apply('make',make('output'))
  const later=path.join(folder,'output/sub/user.md')
  await fs.writeFile(later,'later')
  const recovered=await engine.rollback(result.id)
  assert.equal(recovered.status,'recovered')
  assert.ok(recovered.preserved.includes('output/sub'))
  assert.equal(await fs.readFile(later,'utf8'),'later')
  const fresh=await apply('more',make('another'))
  const store=records.store
  records.store=async(k,v)=>{
    if(JSON.parse(v)[0].status==='rolled_back')throw Error('Simulated last store failure')
    await store(k,v)
  }
  await assert.rejects(engine.rollback(fresh.id),/last store/)
  assert.equal(JSON.parse(records.data)[0].status,'restoring')
  records.store=store
  assert.equal((await createStudioFiles(options).rollback(fresh.id)).status,'rolled_back')
  assert.equal((await apply('resume',[write('again.md','after restart')])).status,'completed')
})

test('Interrupted batch preserves edited earlier target and checkpoints later backup before retry',async t=>{
  const {folder,records,options,apply,run,open}=await fixture(t)
  const first=path.join(folder,'first.md')
  const second=path.join(folder,'second.md')
  await fs.writeFile(first,'old A')
  await fs.writeFile(second,'old B')
  const changes=[]
  for(const name of ['first.md','second.md']){
    changes.push(write(name,'updated '+name,(await run('read',{path:name})).revision))
  }
  let intent
  const store=records.store
  records.store=async(k,v)=>{
    if(JSON.parse(v)[0].status==='pending')intent=v
    await store(k,v)
  }
  const result=await apply('interrupted',changes)
  records.data=intent
  const [a,b]=JSON.parse(intent)[0].steps
  assert.ok(a.touched&&a.after&&b.attempting&&!b.after)
  await fs.writeFile(first,'newer user edit')
  open.add(first)
  await assert.rejects(createStudioFiles(options).rollback(result.id),/editor/)
  const checkpoint=JSON.parse(records.data)[0].steps[1]
  assert.ok(checkpoint.restored&&checkpoint.copy)
  open.clear()
  const recovered=await createStudioFiles(options).rollback(result.id)
  assert.equal(recovered.status,'recovered')
  assert.deepEqual(recovered.preserved,['first.md','second.md'])
  assert.equal(recovered.copies[1],checkpoint.copy)
  assert.equal((await fs.readdir(folder)).length,4)
  assert.equal(await fs.readFile(first,'utf8'),'newer user edit')
  assert.equal(await fs.readFile(second,'utf8'),'updated second.md')
  assert.deepEqual(await Promise.all(recovered.copies.map(f=>fs.readFile(path.join(folder,f),'utf8'))),['old A','old B'])
  assert.equal((await apply('next',[write('next.md','ok')])).status,'completed')
})
