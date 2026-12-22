// Actual bridge, socket, authority controller and file operations. The desktop
// prompt, picker and decisions are simulated. Only synthetic directories exist.
const {test}=require('node:test')
const assert=require('node:assert/strict')
const {PassThrough}=require('node:stream')
const {EventEmitter,once}=require('node:events')
const net=require('node:net')
const path=require('node:path')
const fs=require('node:fs/promises')
const {setTimeout:delay}=require('node:timers/promises')
const {createAgent}=require('../electron/agent.cjs')
const {createStudioAccess}=require('../electron/studio-access.cjs')
const {serveWorkspace}=require('../scripts/murage-stdio.cjs')
const {bridgeIdentity}=require('../electron/studio-identity.cjs')
const {resolveProfile}=require('../electron/agent-profile.cjs')
async function readAll(client,folder,paths,expected){
  const entries=[]
  let cursor=0
  do{
    const page=await client.call('read_many',{folder,paths,cursor})
    assert.ok(page.entries.length>0&&cursor+page.entries.length<=paths.length)
    entries.push(...page.entries)
    assert.equal(page.nextCursor,entries.length===paths.length?null:entries.length)
    cursor=page.nextCursor
  }while(cursor!==null)
  assert.deepEqual(entries.map(e=>e.path),paths)
  for(const [i,entry] of entries.entries()){
    assert.equal(entry.text,expected(i))
    assert.ok(entry.revision&&!entry.requiresRead)
  }
  return {entries,nextCursor:cursor}
}
async function fixture(t){
  const dir=await fs.mkdtemp(path.resolve('.test-studio-direct-'))
  const profile=path.join(dir,'profile'),folder=path.join(dir,'notes')
  await fs.mkdir(profile,{mode:0o700})
  await fs.mkdir(folder)
  const storage=new Map(),review=[]
  const records={load:async k=>storage.get(k)??null,store:async(k,v)=>storage.set(k,v)}
  const opened=[]
  const options={profile,records,open:async(file,revision)=>{opened.push(file);return {status:'opened',revision}},isOpen:()=>false,pick:async()=>folder,confirm:async(title,detail)=>{
    review.push(title)
    return !title.startsWith('Review changes')
  }}
  let agent
  async function restart(){
    await agent?.stop()
    const studio=createStudioAccess(options)
    await studio.restore()
    agent=createAgent({studio,candidateC:true,murage:{profile,adapter:'test',jobAdapter:'test',command:process.execPath},send:()=>assert.fail('wrong review path')})
    await agent.start({waves:['A','B','C','D']})
    return agent
  }
  t.after(async()=>{await agent?.stop();await fs.rm(dir,{recursive:true,force:true})})
  await restart()
  async function connect(config=agent.studioConfig('Same name')){
    const file=config.env.HEARTH_AGENT_PROFILE
    const input=new PassThrough(),output=new PassThrough()
    let code,seq=0
    const stop=serveWorkspace(input,output,{
      label:'Same name',identity:()=>bridgeIdentity(file,config.args[2]),
      resolve:()=>resolveProfile(file),connect:endpoint=>net.createConnection(endpoint),
      show:value=>{code=value;return Object.assign(new EventEmitter(),{kill(){}})}
    })
    t.after(stop)
    async function rpc(method,params){
      const reply=once(output,'data',{signal:AbortSignal.timeout(15000)})
      input.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n')
      const frame=JSON.parse((await reply)[0])
      if(frame.error)throw Error(frame.error.message)
      return frame.result
    }
    const call=async(name,args={})=>JSON.parse((await rpc('tools/call',{name:'studio_'+name,arguments:args})).content[0].text)
    await rpc('initialize',{protocolVersion:'2025-06-18'})
    const list=(await rpc('tools/list')).tools
    assert.ok(list.every(t=>t.name.startsWith('studio_')))
    assert.ok(list.some(t=>t.name==='studio_apply'))
    async function pair(){
      assert.equal((await call('status')).status,'pairing_required')
      const req=agent.status().pending.find(r=>r.studio.configId===config.args[2])
      assert.ok(req&&!('code' in req))
      agent.confirm(req.id,code)
      for(let i=0;i<10;i++){
        await delay(60)
        if((await call('status')).status==='needs_access')return req.id
      }
      assert.fail('paired client failed to request access')
    }
    async function finish(operationId){
      let r
      for(let i=0;i<60;i++){
        await delay(160)
        r=await call('operation',{operationId})
        if(r.status!=='running')return r
      }
      assert.fail('no terminal result')
    }
    return {call,config,pair,stop,finish}
  }
  return {agent,connect,folder,restart,review,records,opened}
}
const policy=(folder,mode)=>({mode,folderIds:[folder],remember:true,reconnect:true})
test('full access, restart, identity separation, revision-bound analysis, report, rollback and stop',{timeout:60000},async t=>{
  const f=await fixture(t)
  const client=await f.connect()
  const id=await client.pair()
  const folder=(await f.agent.pickStudioFolder()).id
  await f.agent.authorizeStudio(id,policy(folder,'full'))
  assert.equal((await client.call('status')).mode,'full')
  const csv='Category,Cost,Currency\nTravel,10,USD\nTravel,15,USD\nOther,20,USD'
  const batch={folder,operationId:'generate',changes:[
    {kind:'mkdir',path:'Output'},{kind:'write',path:'Output/costs.csv',text:csv},
    {kind:'write',path:'Output/Brief.md',text:'# Summary\n\nTotal USD 20'}]}
  await client.call('apply',batch)
  const saved=await client.finish('generate')
  assert.equal(saved.status,'completed',saved.message)
  const a=await f.restart()
  const next=await f.connect(client.config)
  const table={folder,path:'Output/costs.csv'}
  const read=await next.call('read',table)
  assert.equal(read.text,csv)
  assert.equal((await next.call('list',{folder,path:'Output'})).entries.length,2)
  const input={...table,revision:read.revision,measure:'c2'}
  assert.equal(Number((await next.call('summarize_distribution',input)).data.median),15)
  assert.equal((await next.call('aggregate_rows',input)).data.value,45)
  const chart=await next.call('preview_chart',{...input,group:'c1'})
  assert.match(chart.data.svg,/<svg/)
  const report=await next.call('build_table_report',input)
  assert.match(report.data.markdown,/45/)
  const brief={folder,path:'Output/Brief.md'}
  assert.equal((await next.call('open',brief)).status,'opened')
  assert.deepEqual(f.opened,[path.join(f.folder,'Output','Brief.md')])
  assert.equal((await next.call('get_outline',brief)).data.headings[0].title,'Summary')
  const update={folder,operationId:'report',changes:[{kind:'write',path:brief.path,text:report.data.markdown,revision:(await next.call('read',brief)).revision}]}
  await delay(1100)
  await next.call('apply',update)
  const done=await next.finish('report')
  assert.equal(done.status,'completed',done.message)
  assert.equal(f.review.length,1)
  await a.rollbackStudio(done.id)
  assert.match((await next.call('read',brief)).text,/USD 20/)
  assert.equal((await (await f.connect()).call('status')).status,'pairing_required')
  await a.forgetStudio(client.config.args[2])
  await f.restart()
  assert.equal((await (await f.connect(client.config)).call('status')).status,'pairing_required')
})
test('300 notes, same connection read-only and supervised downgrade, refusal and protected store failure',{timeout:60000},async t=>{
  const f=await fixture(t)
  const client=await f.connect(),id=await client.pair()
  const folder=(await f.agent.pickStudioFolder()).id
  await f.agent.authorizeStudio(id,policy(folder,'read-only'))
  const paths=Array.from({length:300},(_,i)=>i+'.md')
  await Promise.all(paths.map((p,i)=>fs.writeFile(path.join(f.folder,p),'USD '+i)))
  const {entries,nextCursor}=await readAll(client,folder,paths,i=>'USD '+i)
  assert.equal(nextCursor,null)
  assert.equal(entries.length,300)
  assert.equal(entries.reduce((n,v)=>n+Number(v.text.slice(4)),0),44850)
  const input={folder,operationId:'output',changes:[{kind:'write',path:'report.md',text:'44850'}]}
  await assert.rejects(client.call('apply',input),/Read-only/)
  await f.agent.authorizeStudio(id,policy(folder,'supervised'))
  await client.call('apply',input)
  assert.equal((await client.finish('output')).status,'failed')
  await assert.rejects(fs.access(path.join(f.folder,'report.md')))
  f.records.store=async()=>{throw Error('locked')}
  await assert.rejects(f.agent.stopStudio(id))
  await f.restart()
  assert.equal((await (await f.connect(client.config)).call('status')).status,'pairing_required')
})
test('confirmed downgrade cannot silently restore Full after storage failure or disconnect',async t=>{
  for(const fault of ['locked','disconnect']){
    const f=await fixture(t)
    const client=await f.connect(),id=await client.pair()
    const folder=(await f.agent.pickStudioFolder()).id
    await f.agent.authorizeStudio(id,policy(folder,'full'))
    const store=f.records.store
    f.records.store=async(k,v)=>{
      if(fault==='locked')throw Error('locked')
      await store(k,v)
      f.agent.disconnect(id)
    }
    await assert.rejects(f.agent.authorizeStudio(id,policy(folder,'read-only')))
    f.records.store=store
    await f.restart()
    const other=await f.connect(client.config)
    assert.equal((await other.call('status')).status,'pairing_required')
  }
})
test('direct analytical report refuses stale source and succeeds after recalculation',async t=>{
  const f=await fixture(t)
  const client=await f.connect(),id=await client.pair()
  const folder=(await f.agent.pickStudioFolder()).id
  await f.agent.authorizeStudio(id,policy(folder,'full'))
  const file=path.join(f.folder,'Table.csv')
  const table={folder,path:'Table.csv',measure:'c2'}
  await fs.writeFile(file,'Name,Cost\nFerry,20')
  const old=await client.call('aggregate_rows',table)
  await fs.writeFile(file,'Name,Cost\nFerry,30')
  const submit=(value,operationId)=>client.call('apply',{folder,operationId,changes:[{path:'Report.md',kind:'write',text:String(value)}]})
  await client.call('describe_table',{folder,path:'Table.csv'})
  await assert.rejects(submit(old.data.value,'wrong-operation'),/Refresh the calculation/)
  await client.call('aggregate_rows',table)
  await fs.writeFile(file,'Name,Cost\nFerry,40')
  await submit(old.data.value,'stale')
  assert.equal((await client.finish('stale')).status,'failed')
  await assert.rejects(fs.access(path.join(f.folder,'Report.md')))
  await client.call('describe_table',{folder,path:'Table.csv'})
  await submit((await client.call('aggregate_rows',table)).data.value,'current')
  assert.equal((await client.finish('current')).status,'completed')
  assert.equal(await fs.readFile(path.join(f.folder,'Report.md'),'utf8'),'40')
})
test('remembered Full survives host turnover during a batch, checks status after restart and never replays', {timeout:60000}, async t=>{
  const f=await fixture(t)
  const a=await f.connect(),id=await a.pair()
  const folder=(await f.agent.pickStudioFolder()).id
  await f.agent.authorizeStudio(id,policy(folder,'full'))
  const input={operationId:'notes',folder,changes:Array.from({length:30},(_,i)=>({kind:'write',path:'Note-'+i+'.md',text:'Amount '+i}))}
  assert.equal((await a.call('apply',input)).status,'running')
  a.stop()
  const b=await f.connect(a.config)
  const receipt=await b.finish('notes')
  assert.equal(receipt.status,'completed',receipt.message)
  assert.equal((await fs.readdir(f.folder)).length,30)
  await f.restart()
  const c=await f.connect(a.config)
  assert.equal((await c.call('operation',{operationId:'notes'})).id,receipt.id)
  await c.call('apply',input)
  assert.equal((await c.finish('notes')).id,receipt.id)
  assert.equal(f.review.length,1)
})
test('300 Markdown notes to data, chart and report with no repeated consent, then owner undo',{timeout:120000},async t=>{
  const f=await fixture(t)
  const client=await f.connect(),id=await client.pair()
  const folder=(await f.agent.pickStudioFolder()).id
  await f.agent.authorizeStudio(id,policy(folder,'full'))
  const paths=Array.from({length:300},(_,i)=>i+'.md')
  await Promise.all(paths.map((p,i)=>fs.writeFile(path.join(f.folder,p),'# Note '+i+'\nUSD '+i)))
  const batch=await readAll(client,folder,paths,i=>'# Note '+i+'\nUSD '+i)
  assert.equal(batch.entries.length,300)
  const csv=['Category,Amount,Currency',...batch.entries.map(({text},i)=>[i%2?'A':'B',text.match(/USD (\d+)/)[1],'USD'].join(','))].join('\n')
  await client.call('apply',{folder,operationId:'dataset',changes:[
    {kind:'mkdir',path:'Summary'},{kind:'write',path:'Summary/data.csv',text:csv}]})
  const data=await client.finish('dataset')
  assert.equal(data.status,'completed',data.message)
  const input={folder,path:'Summary/data.csv',measure:'c2',group:'c1'}
  const report=await client.call('build_table_report',input)
  assert.match(report.data.markdown,/44850/)
  const chart={...input,revision:report.revision}
  const changes=[{kind:'chart',path:'Summary/chart.svg',chart},
    {kind:'write',path:'Summary/report.md',text:report.data.markdown+'\n\n![Totals](chart.svg)'}]
  await client.call('apply',{folder,operationId:'outputs',changes})
  const outputs=await client.finish('outputs')
  assert.equal(outputs.status,'completed',outputs.message)
  const svg=await fs.readFile(path.join(f.folder,'Summary/chart.svg'),'utf8')
  assert.match(svg,/^<svg /)
  assert.match(svg,/22500/)
  assert.match(svg,/22350/)
  assert.equal(f.review.length,1)
  await f.agent.rollbackStudio(outputs.id)
  assert.deepEqual(await fs.readdir(path.join(f.folder,'Summary')),['data.csv'])
})
test('conflicting input and target revisions cannot authorize a stale report',async t=>{
  const f=await fixture(t)
  const c=await f.connect(),id=await c.pair(),folder=(await f.agent.pickStudioFolder()).id
  await f.agent.authorizeStudio(id,policy(folder,'full'))
  const target={folder,path:'Source.md'},original=path.join(f.folder,target.path)
  await fs.writeFile(original,'A')
  const a=await c.call('read',target)
  await fs.writeFile(original,'B')
  const b=await c.call('read',target)
  await assert.rejects(c.call('apply',{folder,operationId:'mismatch',sources:[{...target,revision:a.revision}],
    changes:[{kind:'write',path:target.path,text:'C',revision:b.revision},{kind:'write',path:'Report.md',text:'A'}]}),/Conflicting/)
  assert.equal(await fs.readFile(original,'utf8'),'B')
  assert.deepEqual(await fs.readdir(f.folder),['Source.md'])
})
