import {it,expect,afterEach,vi} from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import pilot from '../electron/kept-work.cjs'
import files from '../electron/files.cjs'
import protection from '../electron/profile-protection.cjs'
const scratch=[]
afterEach(async()=>{for(const root of scratch.splice(0))await fs.rm(root,{recursive:true,force:true})})
async function fixture(){
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hearth-pilot-')))
  scratch.push(root)
  const directory=path.join(root,'profile')
  const file=path.join(root,'Plan.md')
  const store=path.join(directory,'studio-kept-v1.sealed')
  const original='# Launch\nAwaiting approval.\n## Travel\nTake the train.'
  await fs.mkdir(directory)
  await fs.writeFile(file,original)
  let locked=false
  const opts={profile:directory,platform:'darwin',safeStorage:{
    isEncryptionAvailable:()=>!locked,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()}}
  const openedPaths=new Set([file])
  const attach=async()=>pilot.createKeptWork({directory,root,openedPaths,protection:await protection.openProtection(opts)})
  const host=await attach()
  const snap=await files.read(file)
  const data={...snap,generation:0,answer:'RETAINED_TRACE',quotes:['Awaiting approval.'],provider:'flux',model:'fixture'}
  const keep=()=>host.request('keep',data)
  return {root,directory,file,store,original,attach,opts,host,snap,data,keep,openedPaths,lock:()=>{locked=true}}
}

it('checks both permission and identity before reveal, including atomic replacements',async()=>{
 const {host,snap,keep,file,original,openedPaths}=await fixture()
 const kept=await keep()
 const input={...snap,id:kept.id}
 expect(kept.answer).toBeUndefined()
 openedPaths.clear()
 await expect(host.request('resume',input)).rejects.toThrow('unavailable')
 openedPaths.add(file)
 await files.atomicWrite(file,original)
 const changed=await files.read(file)
 expect((await host.request('check',changed)).state).toBe('detached')
 await expect(host.request('resume',{...changed,id:kept.id})).rejects.toThrow('unavailable')
 expect((await host.request('forget',{...changed,id:kept.id})).state).toBe('none')
})

it('shows changed section positions without disclosing previous text or silently applying',async()=>{
 const {file,host,keep,original,store}=await fixture()
 await keep()
 await fs.writeFile(file,original.replace('train','ferry'))
 const state=await host.request('check',await files.read(file))
 expect(state.changed).toEqual([2])
 expect(state.answer).toBeUndefined()
 const bytes=await fs.readFile(store,'utf8')
 expect(bytes.startsWith('H1:')).toBe(true)
 expect(bytes).not.toMatch(/approval|Launch|RETAINED_TRACE|Travel|train|Plan.md/)
})

it('stale authorizations and prior-generation work cannot revive a forgotten answer',async()=>{
 const {host,keep,snap,attach}=await fixture()
 const kept=await keep()
 await host.request('forget',{...snap,id:kept.id})
 await expect(keep()).rejects.toThrow('unavailable')
 expect((await (await attach()).request('check',snap)).state).toBe('none')
})

it('refuses locked and corrupt history and preserves the encrypted record',async()=>{
 const {host,snap,keep,store,lock}=await fixture()
 await keep()
 const prior=await fs.readFile(store)
 lock()
 await expect(host.request('check',snap)).rejects.toThrow('unavailable')
 expect(await fs.readFile(store)).toEqual(prior)
 const other=await fixture()
 await other.keep()
 await fs.appendFile(other.store,'XX')
 const damaged=await fs.readFile(other.store)
 await expect(other.keep()).rejects.toThrow('unavailable')
 expect(await fs.readFile(other.store)).toEqual(damaged)
})

it('does not restore an answer over a concurrent edit or a lock event',async()=>{
 const {file,host,keep,original}=await fixture()
 const request=keep()
 host.invalidate()
 await expect(request).rejects.toThrow('unavailable')
 await fs.writeFile(file,original+' changed')
 expect((await host.request('check',await files.read(file))).state).toBe('none')
})

it('isolates two open paths and refuses a stale Forget against the next kept summary',async()=>{
  const {host,root,original,openedPaths,data,keep,store}=await fixture()
  const first=await keep()
  const other=path.join(root,'Other.md')
  await fs.writeFile(other,original)
  openedPaths.add(other)
  const otherInput={...data,...await files.read(other),id:first.id}
  const prior=await fs.readFile(store)
  expect((await host.request('check',otherInput)).state).toBe('none')
  for(const action of ['resume','keep','forget']){
    await expect(host.request(action,otherInput)).rejects.toThrow('unavailable')
    expect(await fs.readFile(store)).toEqual(prior)
  }
  const forgotten=await host.request('forget',{...data,id:first.id})
  const next=await host.request('keep',{...data,answer:'SECOND_TRACE',generation:forgotten.generation})
  await expect(host.request('forget',{...data,id:first.id})).rejects.toThrow('unavailable')
  expect((await host.request('resume',{...data,id:next.id})).answer).toBe('SECOND_TRACE')
})

it('keeps independent answers and refuses a superseded confirmation after restart',async()=>{
  const {root,file,original,openedPaths,data,host,keep,attach}=await fixture()
  const other=path.join(root,'Other.md')
  await fs.writeFile(other,original)
  openedPaths.add(other)
  const first=await keep()
  const secondInput={...data,...await files.read(other),answer:'INDEPENDENT'}
  const state=await host.request('check',secondInput)
  const second=await host.request('keep',{...secondInput,generation:state.generation})
  const restarted=await attach()
  const prior={...data,id:first.id}
  expect((await restarted.request('resume',prior)).answer).toBe(data.answer)
  await restarted.request('forget',prior)
  const after=await attach()
  await expect(after.request('keep',data)).rejects.toThrow('unavailable')
  expect((await after.request('resume',{...secondInput,id:second.id})).answer).toBe('INDEPENDENT')
  expect(await fs.readFile(file,'utf8')).toBe(original)
})

it('preserves unknown encrypted versions without creating a fallback',async()=>{
  const {store,host,data,keep}=await fixture()
  await keep()
  const original=await fs.readFile(store)
  await fs.writeFile(store,'H2:'+original.subarray(3).toString())
  const future=await fs.readFile(store)
  await expect(host.request('check',data)).rejects.toThrow('unavailable')
  await expect(keep()).rejects.toThrow('unavailable')
  expect(await fs.readFile(store)).toEqual(future)
})

async function checkRecovery({store,attach,snap,data,file,original},prior,kept){
  expect(await fs.readFile(store)).toEqual(prior)
  const recovered=await attach()
  const status=await recovered.request('check',snap)
  expect(status).toMatchObject({state:'current',id:kept.id,generation:kept.generation})
  expect(JSON.stringify(status)).not.toContain(data.answer)
  expect((await recovered.request('resume',{...snap,id:status.id})).answer).toBe(data.answer)
  expect(await fs.readFile(store)).toEqual(prior)
  expect(await fs.readFile(file,'utf8')).toBe(original)
}

it('preserves authenticated future history until a compatible copy is restored',async()=>{
  const f=await fixture()
  const kept=await f.keep()
  const prior=await fs.readFile(f.store)
  const codec=await protection.openProtection(f.opts)
  const purpose='studio-kept-v1'
  const record=JSON.parse(codec.open(purpose,prior.toString()))
  const plain=JSON.stringify({...record,version:999})
  const future=codec.seal(purpose,plain)
  expect(codec.open(purpose,future)).toBe(plain)
  await fs.writeFile(f.store,future)
  const reader=await f.attach()
  const input={...f.data,id:kept.id,generation:kept.generation}
  for(const action of ['check','resume','replace','forget']){
    await expect(reader.request(action,input)).rejects.toThrow('History unavailable [version]')
    expect(await fs.readFile(f.store,'utf8')).toBe(future)
  }
  await fs.writeFile(f.store,prior)
  await checkRecovery(f,prior,kept)
})

it.skipIf(process.platform==='win32'||process.getuid?.()===0)('preserves history after a real POSIX read denial and permission repair',async()=>{
  const f=await fixture()
  const kept=await f.keep()
  const prior=await fs.readFile(f.store)
  const mode=(await fs.stat(f.store)).mode & 0o777
  const input={...f.data,id:kept.id,generation:kept.generation}
  try{
    await fs.chmod(f.store,0)
    await expect(fs.readFile(f.store)).rejects.toMatchObject({code:'EACCES'})
    for(const action of ['check','resume','replace','forget']){
      await expect(f.host.request(action,input)).rejects.toThrow(/^History unavailable\. Reopen the saved file or continue without history\.$/)
    }
  }finally{await fs.chmod(f.store,mode)}
  await checkRecovery(f,prior,kept)
})

it('carries history across verified normal saves, never across replacement or Save As',async()=>{
  const {host,snap,keep,original,file}=await fixture()
  await keep()
  const saved=await files.save({...snap,sourcePath:file,text:original.replace('train','plane'),as:false,copy:false})
  expect((await host.request('check',saved)).state).toBe('detached')
  await host.afterSave({...snap,as:true},saved)
  expect((await host.request('check',saved)).state).toBe('detached')
  await host.afterSave({...snap,as:false,copy:false},saved)
  expect(await host.request('check',saved)).toMatchObject({state:'changed',changed:[2]})
  await files.atomicWrite(file,original)
  expect((await host.request('check',await files.read(file))).state).toBe('detached')
})

it('forgets moved files, invalidates approvals on purge and keeps other tab confirmations independent',async()=>{
  const {root,file,original,openedPaths,data,host,keep,attach}=await fixture()
  const other=path.join(root,'Other.md')
  await fs.writeFile(other,original)
  openedPaths.add(other)
  const secondInput={...data,...await files.read(other),answer:'INDEPENDENT'}
  const confirmation=await host.request('check',secondInput)
  const first=await keep()
  await host.request('keep',{...secondInput,generation:confirmation.generation})
  await fs.rename(file,file+'.moved')
  await host.request('forget',{...data,id:first.id})
  await expect(host.request('clear',{})).rejects.toThrow('unavailable')
  await host.request('clear',{confirm:true})
  const restarted=await attach()
  expect((await restarted.request('check',secondInput)).state).toBe('none')
  await expect(restarted.request('keep',secondInput)).rejects.toThrow('unavailable')
})

it('permits ordinary hyphenated phrases but still refuses key-shaped tokens',async()=>{
  const {host,data}=await fixture()
  const fake='sk-'+'fixture'.repeat(3)
  await expect(host.request('keep',{...data,answer:'Rejected '+fake})).rejects.toThrow('unavailable')
  expect((await host.request('keep',{...data,answer:'Review the risk-assessment-score and task-management-plan.'})).state).toBe('current')
})
it('keeps identity when an external in-place edit is followed by a normal Save',async()=>{
  const {host,keep,original,file}=await fixture()
  await keep()
  await fs.writeFile(file,original+' updated')
  const request={...await files.read(file),sourcePath:file,text:original+' updated again',as:false,copy:false}
  const before=await host.beforeSave(request)
  const saved=await files.save(request)
  await host.afterSave(request,saved,before)
  expect((await host.request('check',saved)).state).toBe('changed')
})

it('protects one named conversation per unchanged file, survives reopen and removes exact turns',async()=>{
 const {host,snap,data,keep,attach,file,original,store}=await fixture()
 let state=await keep()
 const input=()=>({...snap,id:state.id,generation:state.generation})
 const old=input()
 await expect(host.request('append',{...data,...old,answer:'No approval'})).rejects.toThrow()
 state=await host.request('append',{...data,...input(),upgrade:true,answer:'SECOND_TRACE',question:'Which train?'})
 await expect(host.request('forget',old)).rejects.toThrow('unavailable')
 const reopened=await attach()
 const shown=await reopened.request('resume',input())
 expect(shown.turns.map(t=>t.answer)).toEqual(['RETAINED_TRACE','SECOND_TRACE'])
 expect(shown.turns[1].quotes).toEqual(data.quotes)
 state=await reopened.request('configure',{...input(),title:'Private timetable',tone:'plain',locale:'en-GB'})
 const status=await reopened.request('check',snap)
 expect(JSON.stringify(status)).not.toMatch(/Private timetable|plain|en-GB|TRACE|Which train/)
 await expect(reopened.request('configure',{...input(),title:'Private timetable',tone:'invent a name',locale:'en-GB'})).rejects.toThrow()
 const reader=await attach()
 const result=await reader.request('resume',input())
 expect(result).toMatchObject({title:'Private timetable',tone:'plain',locale:'en-GB'})
 expect(await fs.readFile(store,'utf8')).not.toMatch(/Private timetable|TRACE|Which train/)
 state=await reader.request('removeTurn',{...input(),turnId:result.turns[1].turnId})
 const final=await (await attach()).request('resume',input())
 expect(final.answer).toBe('RETAINED_TRACE')
 expect(final.question).toBeUndefined()
 expect(JSON.stringify(final)).not.toMatch(/SECOND_TRACE|Which train/)
 await fs.writeFile(file,original+' changed')
 const changed=await files.read(file)
 await expect(reader.request('append',{...data,...input(),...changed})).rejects.toThrow()
 await expect(reader.request('resume',{...input(),...changed})).rejects.toThrow()
})
it('limits the conversation to eight approved turns without silent eviction',async()=>{
 const {host,data,snap,keep}=await fixture()
 let state=await keep()
 const input=()=>({...data,id:state.id,generation:state.generation})
 for(let i=1;i<8;i++)state=await host.request('append',{...input(),upgrade:true,answer:'answer '+i})
 await expect(host.request('append',{...input(),answer:'extra'})).rejects.toThrow()
 const result=await host.request('resume',{...snap,id:state.id})
 expect(result.turns).toHaveLength(8)
 expect(result.turns[0].answer).toBe(data.answer)
 expect(result.turns[7].answer).toBe('answer 7')
})

it('authorizes a metadata-only list, revokes handles, deletes a missing item and preserves the other answer',async()=>{
 const {host,snap,keep,file,root,original,openedPaths,data,attach}=await fixture()
 await keep()
 const other=path.join(root,'Other.md')
 await fs.writeFile(other,original)
 openedPaths.add(other)
 const second=await host.request('keep',{...data,...await files.read(other),answer:'SECOND_TRACE'})
 await fs.unlink(file)
 const yes=async()=>true
 expect(await host.manage('list',{},async()=>false)).toBeNull()
 const first=await host.manage('list',{},yes)
 expect(first.entries).toHaveLength(2)
 expect(JSON.stringify(first)).not.toMatch(/TRACE|Plan.md|approval|flux|\.md/)
 const handle=first.entries[0].handle
 host.invalidate()
 await expect(host.manage('remove',{handle},yes)).rejects.toThrow()
 const entry=(await host.manage('list',{},yes)).entries[0]
 expect(await host.manage('remove',entry,async()=>false)).toBeNull()
 await host.manage('remove',entry,yes)
 const next=await attach()
 expect((await next.manage('list',{},yes)).entries).toHaveLength(1)
 expect((await next.request('resume',{...await files.read(other),id:second.id})).answer).toBe('SECOND_TRACE')
 await expect(next.manage('remove',entry,yes)).rejects.toThrow()
})
it('requires the same physical source and content to reconnect an external rename',async()=>{
 const {host,keep,file,root,openedPaths,attach,original}=await fixture()
 await keep()
 const copy=path.join(root,'Copy.md'),renamed=path.join(root,'Moved.md')
 await fs.copyFile(file,copy)
 await fs.rename(file,renamed)
 openedPaths.add(copy);openedPaths.add(renamed)
 const yes=async()=>true
 const entry=(await host.manage('list',{},yes)).entries[0]
 const request=async name=>({handle:entry.handle,...await files.read(name)})
 await expect(host.manage('reconnect',await request(copy),yes)).rejects.toThrow()
 await fs.writeFile(renamed,original+' changed')
 await expect(host.manage('reconnect',await request(renamed),yes)).rejects.toThrow()
 await fs.writeFile(renamed,original)
 const input=await request(renamed)
 expect(await host.manage('reconnect',input,async()=>false)).toBeNull()
 expect((await host.request('check',input)).state).toBe('none')
 await host.manage('reconnect',input,yes)
 const next=await attach()
 const status=await next.request('check',input)
 expect(status.state).toBe('current')
 expect(status.answer).toBeUndefined()
 expect((await next.request('resume',{...input,id:status.id})).answer).toBe('RETAINED_TRACE')
 expect(await fs.readFile(renamed,'utf8')).toBe(original)
})
it('refuses management after lock during approval or a concurrent overwrite',async()=>{
 const {host,keep,data}=await fixture()
 const initial=await keep()
 const yes=async()=>true
 await expect(host.manage('list',{},async()=>{host.invalidate();return true})).rejects.toThrow()
 const entry=(await host.manage('list',{},yes)).entries[0]
 const updated=await host.request('replace',{...data,id:initial.id,generation:initial.generation,answer:'NEW'})
 await expect(host.manage('remove',entry,yes)).rejects.toThrow()
 expect((await host.request('resume',{...data,id:updated.id})).answer).toBe('NEW')
})

it('accepts proof from a completed Hearth move but never attaches history to a duplicate',async()=>{
  const {file,root,host,openedPaths,keep,snap}=await fixture()
  await keep()
  const yes=async()=>true
  const duplicate=await files.relocate(file,path.join(root,'Duplicate.md'),snap.token,false)
  openedPaths.add(duplicate.path)
  const stale=(await host.manage('list',{},yes)).entries[0]
  await expect(host.manage('reconnect',{...duplicate,...stale},yes)).rejects.toThrow()
  const moved=await files.relocate(file,path.join(root,'New.md'),snap.token,true)
  openedPaths.add(moved.path)
  await host.afterMove(file,snap.token,moved)
  await expect(host.manage('remove',stale,yes)).rejects.toThrow()
  expect((await host.request('check',moved)).state).toBe('none')
  const entry=(await host.manage('list',{},yes)).entries[0]
  await host.manage('reconnect',{...moved,...entry},yes)
  expect((await host.request('check',moved)).state).toBe('current')
  expect((await host.request('check',duplicate)).state).toBe('none')
})

it('reconnects verified saved edits while keeping the original answer stale',async()=>{
 const {host,file,openedPaths,root,original,keep,snap}=await fixture()
 await keep()
 const request={...snap,text:original.replace('train','boat'),sourcePath:file,as:false,copy:false}
 const saved=await files.save(request)
 await host.afterSave(request,saved)
 const path2=path.join(root,'Relocated.md')
 await fs.rename(file,path2)
 openedPaths.add(path2)
 const current=await files.read(path2)
 const {entries:[entry]}=await host.manage('list',current,async()=>true)
 expect(entry.canReconnect).toBe(true)
 let prompt
 await host.manage('reconnect',{...current,handle:entry.handle},async options=>{prompt=options;return true})
 expect(prompt).toMatchObject({kind:'Conversation',code:entry.code,path:path2})
 const state=await host.request('check',current)
 expect(state).toMatchObject({state:'changed',changed:[2]})
 await expect(host.request('resume',{...current,id:state.id})).rejects.toThrow()
})
it('checks a destination before prompting and rejects a lock during deletion',async()=>{
 const {host,keep,original,root,openedPaths,snap}=await fixture()
 await keep()
 const copy=path.join(root,'Unrelated.md')
 await fs.writeFile(copy,original)
 openedPaths.add(copy)
 const {entries:[entry]}=await host.manage('list',await files.read(copy),async()=>true)
 expect(entry.canReconnect).toBe(false)
 let calls=0
 await expect(host.manage('reconnect',{...await files.read(copy),handle:entry.handle},async()=>{calls++;return true})).rejects.toThrow()
 expect(calls).toBe(0)
 await expect(host.manage('remove',entry,async()=>{host.invalidate();return true})).rejects.toThrow()
 expect((await host.request('check',snap)).state).toBe('current')
})

for(const [bucket,period] of [['month','2024-02'],['quarter','2024-Q1'],['year','2024']]){
  it('validates '+bucket+' keys before storing and resuming a pivot',async()=>{
    const f=await fixture()
    const file=path.join(f.root,'spend.csv')
    await fs.writeFile(file,'ID,Date,Category,Gross,Currency\n1,2024-02,A,10,USD')
    f.openedPaths.add(file)
    const snap=await files.read(file)
    const recipe={version:1,op:'sum',bucket,id:'ID',group:'Category',period:'Date',measure:'Gross',adjust:'',operator:'+',scale:'units',currency:'Currency',complete:false}
    const method={version:2,name:'Spend',schema:'fields',recipe,unit:'USD',periods:[period],totals:[1000],grand:1000,count:1}
    const saved=await f.host.request('keep',{...snap,generation:0,method})
    const reader=await f.attach()
    const input={...snap,generation:saved.generation,id:saved.id}
    const sealed=await fs.readFile(f.store)
    const {pivot}=await reader.request('resume',input)
    if(bucket==='month')delete recipe.bucket
    expect(pivot).toEqual(method)
    for(const periods of [['2024-Q5'],['2024-00'],[bucket==='month'?'2024':'2024-02']]){
      await expect(reader.request('replace',{...input,method:{...method,periods}})).rejects.toThrow('ineligible')
    }
    expect(await fs.readFile(f.store)).toEqual(sealed)
  })
}

it('stores a conditional adjustment only under a distinct recipe version',async()=>{
  const f=await fixture()
  const file=path.join(f.root,'conditional.csv')
  await fs.writeFile(file,'ID,Date,Category,Gross,Adjustment,Currency\n1,2024-02,A,10,1,USD')
  f.openedPaths.add(file)
  const snap=await files.read(file)
  const recipe={version:2,op:'sum',id:'ID',group:'Category',period:'Date',measure:'Gross',adjust:'Adjustment',operator:'+',scale:'units',currency:'Currency',complete:false,when:'negative'}
  const method={version:2,name:'Conditional',schema:'fields',recipe,unit:'USD',periods:['2024-02'],totals:[1000],grand:1000,count:1}
  const saved=await f.host.request('keep',{...snap,generation:0,method})
  const reader=await f.attach()
  const input={...snap,generation:saved.generation,id:saved.id}
  const sealed=await fs.readFile(f.store)
  expect((await reader.request('resume',input)).pivot).toEqual(method)
  for(const invalid of [{version:1},{version:3},{when:'always'},{when:undefined},{adjust:''},{op:'count'},{op:'distinct'}]){
    await expect(reader.request('replace',{...input,method:{...method,recipe:{...recipe,...invalid}}})).rejects.toThrow('ineligible')
  }
  expect(await fs.readFile(f.store)).toEqual(sealed)
})

it('refuses temporary version-three rate recipes in every saved pivot carrier and preserves prior history',async()=>{
  for(const version of [2,3,4]){
    const f=await fixture()
    const file=path.join(f.root,'rates.csv')
    await fs.writeFile(file,'ID,Date,Category,Returned,Gross,Currency\n1,2024-02,A,1,2,USD\n2,2024-02,A,9,90,USD')
    f.openedPaths.add(file)
    const snap=await files.read(file)
    const schema=JSON.stringify(['Category','Currency','Date','Gross','ID','Returned'].map(name=>[name,'auto']))
    const recipe={version:1,op:'sum',id:'ID',group:'Category',period:'Date',measure:'Gross',adjust:'',operator:'+',scale:'cents',currency:'Currency',complete:false}
    const baseline={version:version===2?2:3,name:'Ledger',schema,recipe,unit:'USD',periods:['2024-02'],totals:[92],grand:92,count:2}
    if(baseline.version===3){
      baseline.chartGroup='A'
      baseline.breakdown=[{group:'A',period:'2024-02',value:92,count:2}]
    }
    const carrier=base=>version===4?{version,name:base.name,baseline:base,sourceCount:2,policy:{kind:'ids',ids:['1','2']}}:base
    const rate={...baseline,recipe:{...recipe,version:3,op:'rate',measure:'Returned',denominator:'Gross'},
      unit:'%',totals:[1087],grand:1087}
    if(rate.breakdown)rate.breakdown=[{group:'A',period:'2024-02',value:1087,count:2}]
    await expect(f.host.request('keep',{...snap,generation:0,method:carrier(rate)})).rejects.toThrow('ineligible')
    await expect(fs.readFile(f.store)).rejects.toMatchObject({code:'ENOENT'})
    const method=carrier(baseline)
    const saved=await f.host.request('keep',{...snap,generation:0,method})
    const prior=await fs.readFile(f.store)
    const reader=await f.attach()
    const input={...snap,id:saved.id,generation:saved.generation}
    expect((await reader.request('resume',input)).pivot).toEqual(baseline)
    for(const candidate of [rate,{...rate,unit:'USD'}]){
      await expect(reader.request('replace',{...input,method:carrier(candidate)})).rejects.toThrow('ineligible')
      expect(await fs.readFile(f.store)).toEqual(prior)
    }
    // A future writer's authenticated data must also be refused on read,
    // leaving the sealed bytes intact until the compatible record returns.
    const codec=await protection.openProtection(f.opts)
    const purpose='studio-kept-v1'
    const data=JSON.parse(codec.open(purpose,prior.toString()))
    data.records[0].method=carrier(rate)
    const future=codec.seal(purpose,JSON.stringify(data))
    await fs.writeFile(f.store,future)
    const reopened=await f.attach()
    await expect(reopened.request('resume',input)).rejects.toThrow('ineligible')
    expect(await fs.readFile(f.store,'utf8')).toBe(future)
    await fs.writeFile(f.store,prior)
    expect((await (await f.attach()).request('resume',input)).pivot).toEqual(baseline)
    expect(await fs.readFile(f.store)).toEqual(prior)
  }
})

async function groupedFixture(){
  const f=await fixture()
  const file=path.join(f.root,'ledger.csv')
  await fs.writeFile(file,'ID,Date,Category,Gross,Currency\n1,2026-01,A,1,USD\n2,2026-01,B,-1,USD\n3,2026-02,A,0,USD')
  f.openedPaths.add(file)
  const snap=await files.read(file)
  const recipe={version:1,op:'sum',id:'ID',group:'Category',period:'Date',measure:'Gross',currency:'Currency',scale:'units',operator:'+',adjust:'',complete:false}
  const method={version:3,name:'Review',schema:'fields',unit:'USD',recipe,periods:['2026-01','2026-02'],totals:[0,0],grand:0,count:3,chartGroup:'B',
    breakdown:[{group:'A',period:'2026-01',value:100,count:1},{group:'B',period:'2026-01',value:-100,count:1},{group:'A',period:'2026-02',value:0,count:1}]}
  const keep=m=>f.host.request('keep',{...snap,generation:0,method:m})
  return {...f,method,keep,snap}
}

it('resumes a sealed group breakdown only after reveal and preserves it on refused or interrupted replacement',async()=>{
  const f=await groupedFixture()
  const {method}=f
  const saved=await f.keep(method)
  const prior=await fs.readFile(f.store)
  const reader=await f.attach()
  const input={...f.snap,generation:saved.generation,id:saved.id}
  expect((await reader.request('check',input)).pivot).toBeUndefined()
  expect((await reader.request('resume',input)).pivot).toEqual(method)
  expect(prior.toString()).not.toContain('breakdown')
  const [a,b,c]=method.breakdown
  for(const invalid of [
    {chartGroup:'gone'}, {breakdown:[]}, {breakdown:[a,b]}, {breakdown:[a,b,b,c]}, {breakdown:[{...a,text:'raw'},b,c]},
    {breakdown:[a,b,{...c,count:0}]}, {breakdown:[a,b,{...c,value:0.5}]}, {breakdown:[{...a,group:' A'},b,c]},
    {breakdown:[a,b,{...c,period:'2027-03'}]}, {unit:'distinct'}, {grand:1}, {count:4}, {totals:[100,-100]},
    {recipe:{...method.recipe,group:'Date'}}, {version:2}, {version:4},
  ]){
    await expect(reader.request('replace',{...input,method:{...method,...invalid}})).rejects.toThrow('ineligible')
  }
  const interrupted=reader.request('replace',{...input,method:{...method,chartGroup:'A'}})
  reader.invalidate()
  await expect(interrupted).rejects.toThrow()
  expect(await fs.readFile(f.store)).toEqual(prior)
  expect((await reader.request('resume',input)).pivot).toEqual(method)
  await reader.request('forget',input)
  expect((await (await f.attach()).request('check',input)).state).toBe('none')
})

it('checks nonadditive aggregate bounds and preserves half-away-from-zero means',async()=>{
  for(const [op,values,totals,grand] of [
    ['count',[2,1,1],[3,1],4],
    ['min',[2,8,1],[2,1],1],
    ['max',[2,8,1],[8,1],8],
    ['distinct',[2,1,1],[2,1],2],
    ['mean',[1,0,0],[0,0],0], // 1 cent across 2 rounds up, across 3 rounds down.
    ['mean',[-1,0,0],[0,0],0],
  ]){
    const f=await groupedFixture()
    const count=op==='count',distinct=op==='distinct'
    const recipe={...f.method.recipe,op,measure:count?'':f.method.recipe.measure,currency:count||distinct?'':'Currency'}
    const breakdown=f.method.breakdown.map((c,i)=>({...c,value:values[i],count:i?1:2}))
    const method={...f.method,recipe,count:4,unit:count?'records':distinct?'distinct':'USD',breakdown,totals,grand}
    await expect(f.keep({...method,grand:99})).rejects.toThrow('ineligible')
    await expect(f.keep({...method,totals:[99,totals[1]]})).rejects.toThrow('ineligible')
    await expect(f.keep(method)).resolves.toMatchObject({state:'current'})
  }
})

async function rangeFixture(){
  const f=await groupedFixture()
  const schema=JSON.stringify(['Category','Currency','Date','Gross','ID'].map(name=>[name,'auto']))
  const baseline={...f.method,schema}
  const method={version:4,name:baseline.name,baseline,sourceCount:3,policy:{kind:'ids',ids:['1','2','3']}}
  return {...f,method}
}

it('only reveals the reviewed range on Resume and protects it against interruption or a different method',async()=>{
  const f=await rangeFixture()
  const {method}=f
  const saved=await f.keep(method)
  const input={...f.snap,id:saved.id,generation:saved.generation}
  const reader=await f.attach()
  const prior=await fs.readFile(f.store)
  const status=await reader.request('check',input)
  expect(status.rangePolicy).toBeUndefined()
  expect(status.rangeSourceCount).toBeUndefined()
  expect(status.pivot).toBeUndefined()
  expect(await reader.request('resume',input)).toMatchObject({
    pivot:method.baseline,rangePolicy:method.policy,rangeSourceCount:3
  })
  await expect(reader.request('recordSnapshot',{
    path:input.path,token:input.token,id:input.id,generation:input.generation,expectedRevision:0,
    receipt:{period:'2026-01',amount:0,count:2,totalCount:3,unit:'USD',
      when:'2026-12-20T00:00:00.000Z',digest:reportDigest('Approved paragraph')}
  })).rejects.toThrow('ineligible')
  expect(await fs.readFile(f.store)).toEqual(prior)
  const changed=patch=>({...method,baseline:{...method.baseline,...patch}})
  for(const next of [
    method.baseline, {...method,policy:{kind:'filter',term:'A'}},
    {...method,policy:{kind:'ids',ids:['01','2','3']}},
    {...changed({name:'Replacement'}),name:'Replacement'},
    changed({schema:method.baseline.schema.replace('auto','text')}),
    changed({unit:'EUR'}),changed({recipe:{...method.baseline.recipe,scale:'cents'}})
  ])await expect(reader.request('replace',{...input,method:next})).rejects.toThrow('ineligible')
  const interrupted=reader.request('replace',{...input,method})
  reader.invalidate()
  await expect(interrupted).rejects.toThrow()
  expect(await fs.readFile(f.store)).toEqual(prior)
  await reader.request('forget',input)
  expect((await reader.request('check',input)).state).toBe('none')
})

it('replaces filter totals with new coverage but does not convert an existing full-table method',async()=>{
  const f=await rangeFixture()
  const {chartGroup,breakdown,...totals}=f.method.baseline
  const policy={kind:'filter',term:'USD',rule:{column:'Gross',type:'number',op:'gt',value:'-2'}}
  const method={...f.method,baseline:{...totals,version:2},policy}
  for(const patch of [
    {recipe:{...totals.recipe,id:''}},
    {recipe:{...totals.recipe,measure:totals.recipe.group}},
    {unit:'records'}
  ])await expect(f.keep({...method,baseline:{...method.baseline,...patch}})).rejects.toThrow('ineligible')
  const saved=await f.keep(method)
  const reader=await f.attach()
  const input={...f.snap,id:saved.id,generation:saved.generation}
  const scopedPrior=await fs.readFile(f.store)
  await expect(reader.request('recordSnapshot',{
    path:input.path,token:input.token,id:input.id,generation:input.generation,expectedRevision:0,
    receipt:{period:'2026-01',amount:0,count:2,totalCount:3,unit:'USD',
      when:'2026-12-20T00:00:00.000Z',digest:reportDigest('Approved paragraph')}
  })).rejects.toThrow('ineligible')
  expect(await fs.readFile(f.store)).toEqual(scopedPrior)
  const baseline={...method.baseline,count:4,totals:[0,100],grand:100}
  await fs.appendFile(f.snap.path,'\n4,2026-02,A,1,USD')
  const next=await files.read(f.snap.path)
  const updated=await reader.request('replace',{...input,...next,method:{...method,baseline,sourceCount:4}})
  expect(await reader.request('resume',{...next,id:updated.id})).toMatchObject({
    pivot:baseline,rangePolicy:policy,rangeSourceCount:4
  })
  const old=await rangeFixture()
  const full=await old.keep(old.method.baseline)
  const prior=await fs.readFile(old.store)
  await expect(old.host.request('replace',{...old.snap,...full,method:old.method})).rejects.toThrow('ineligible')
  expect(await fs.readFile(old.store)).toEqual(prior)
})

it('rejects malformed ranges, unreviewed fields, duplicate IDs, missing typed bindings and damaged policies',async()=>{
  const f=await rangeFixture()
  const {method}=f
  const ids=(...ids)=>({kind:'ids',ids})
  const rule={column:'Gross',type:'number',op:'eq',value:'1'}
  const filter=changes=>({kind:'filter',term:'',rule:{...rule,...changes}})
  for(const policy of [
    null,ids(),ids('a','b'),ids('a','b','A'),ids('é','e\u0301','b'),ids('a',' b','c'),
    ids('a','b\n3','c'),ids('a','x'.repeat(257),'c'),ids('a','sk-flux-syntheticfixture','c'),
    {...method.policy,positions:[1,2,3]}, {kind:'filter',term:''},{kind:'filter',term:' ABC'},
    {kind:'filter',term:'x'.repeat(257)},{kind:'filter',term:'x',rule:null},
    filter({column:'Missing'}),filter({op:'contains'}),filter({type:'datetime'}),
    filter({op:'blank'}),filter({value:'NaN'}),filter({type:'date',value:'2026-02-30'}),
    filter({value:'x'.repeat(257)}),filter({row:2})
  ])await expect(f.keep({...method,policy})).rejects.toThrow('ineligible')
  for(const patch of [
    {rows:[2,3]}, {name:'Not reviewed'}, {sourceCount:2}, {sourceCount:100001},
    {baseline:method},{baseline:{...method.baseline,version:1}},
    {baseline:{...method.baseline,schema:'broken'}},{baseline:{...method.baseline,raw:'unreviewed'}}
  ])await expect(f.keep({...method,...patch})).rejects.toThrow('ineligible')
  const saved=await f.keep(method)
  const codec=await protection.openProtection(f.opts)
  const purpose='studio-kept-v1'
  const data=JSON.parse(codec.open(purpose,await fs.readFile(f.store,'utf8')))
  data.records[0].method.policy=ids('1','2','2')
  const damaged=codec.seal(purpose,JSON.stringify(data))
  await fs.writeFile(f.store,damaged)
  const reader=await f.attach()
  const input={...f.snap,generation:saved.generation,id:saved.id,method}
  for(const action of ['resume','replace'])await expect(reader.request(action,input)).rejects.toThrow('ineligible')
  expect(await fs.readFile(f.store,'utf8')).toBe(damaged)
})

async function rateFixture(policy=null,grouped=true){
  const f=await fixture()
  const file=path.join(f.root,'rates.csv')
  const source='ID,Date,Category,Returned,Gross,Currency\n1,2026-01,A,-1,20000,USD\n2,2026-01,B,1,20000,USD\n3,2026-02,A,3,20000,USD'+
    (policy?'\n4,2026-02,B,5,20000,EUR':'')
  await fs.writeFile(file,source)
  f.openedPaths.add(file)
  const snap=await files.read(file)
  const recipe={version:3,op:'rate',id:'ID',group:'Category',period:'Date',measure:'Returned',denominator:'Gross',currency:'Currency',scale:'cents',operator:'+',adjust:'',complete:false}
  const schema=JSON.stringify(['Category','Currency','Date','Gross','ID','Returned'].map(name=>[name,'auto']))
  const baseline={version:grouped?3:2,name:'Returns',schema,recipe,unit:'%',periods:['2026-01','2026-02'],totals:[0,2],grand:1,count:3,
    rate:{currency:'USD',periods:[{numerator:0,denominator:40000,count:2},{numerator:3,denominator:20000,count:1}],grand:{numerator:3,denominator:60000,count:3}}}
  if(grouped){
    baseline.chartGroup='A'
    baseline.breakdown=[{group:'A',period:'2026-01',value:-1,numerator:-1,denominator:20000,count:1},
      {group:'B',period:'2026-01',value:1,numerator:1,denominator:20000,count:1},
      {group:'A',period:'2026-02',value:2,numerator:3,denominator:20000,count:1}]
  }
  const method={version:5,name:baseline.name,baseline,sourceCount:policy?4:3,policy}
  return {...f,file,source,snap,method,keep:m=>f.host.request('keep',{...snap,generation:0,method:m})}
}

it('resumes reviewed full and scoped rates with sealed components and an exact generation',async()=>{
  for(const [policy,grouped] of [[null,false],[{kind:'ids',ids:['1','2','3']},true],[{kind:'filter',term:'USD'},true]]){
    const f=await rateFixture(policy,grouped)
    const saved=await f.keep(f.method)
    const prior=await fs.readFile(f.store)
    const reader=await f.attach()
    const input={...f.snap,id:saved.id,generation:saved.generation}
    const status=await reader.request('check',input)
    expect(status.pivot).toBeUndefined()
    expect(status.rangePolicy).toBeUndefined()
    expect(status.rangeSourceCount).toBeUndefined()
    const resumed=await reader.request('resume',input)
    expect(resumed.pivot).toEqual(f.method.baseline)
    expect(resumed.rangePolicy).toEqual(policy??undefined)
    expect(resumed.rangeSourceCount).toBe(f.method.sourceCount)
    await expect(reader.request('resume',{...input,generation:0})).rejects.toThrow('stale')
    await expect(reader.request('resume',{...input,generation:undefined})).rejects.toThrow('stale')
    expect(prior.toString()).not.toMatch(/Returns|numerator|denominator/)
    expect(await fs.readFile(f.store)).toEqual(prior)
  }
})

it('keeps full-rate totals or reviewed groups in the same envelope without permitting a range conversion',async()=>{
  const f=await rateFixture()
  const {chartGroup,breakdown,...base}=f.method.baseline
  const method={...f.method,baseline:{...base,version:2}}
  const saved=await f.keep(method)
  const input={...f.snap,id:saved.id,generation:saved.generation}
  const prior=await fs.readFile(f.store)
  await expect(f.host.request('replace',{...input,method:{...f.method,policy:{kind:'ids',ids:['1','2','3']}}})).rejects.toThrow('ineligible')
  expect(await fs.readFile(f.store)).toEqual(prior)
  const approved=await f.host.request('replace',{...input,method:f.method})
  expect((await f.host.request('resume',{...input,id:approved.id,generation:approved.generation})).pivot).toEqual(f.method.baseline)
})

it('replaces only the same rate method with reviewed new components, even when rounded totals are unchanged',async()=>{
  const f=await rateFixture({kind:'filter',term:'USD'})
  const {method}=f
  const saved=await f.keep(method)
  const prior=await fs.readFile(f.store)
  const reader=await f.attach()
  const input={...f.snap,id:saved.id,generation:saved.generation}
  const base=method.baseline,changed=patch=>({...method,baseline:{...base,...patch}})
  for(const candidate of [
    {...method,policy:null},{...method,policy:{kind:'ids',ids:['1','2','3']}},
    {...method,policy:{kind:'filter',term:'EUR'}},changed({rate:{...base.rate,currency:'EUR'}}),
    {...changed({name:'Changed'}),name:'Changed'},changed({schema:base.schema.replace('auto','number')}),
    changed({recipe:{...base.recipe,scale:'units'}}),changed({recipe:{...base.recipe,measure:'Gross',denominator:'Returned'}}),
    {...base,rate:undefined},base,{...method,version:4}
  ])await expect(reader.request('replace',{...input,method:candidate})).rejects.toThrow('ineligible')
  expect(await fs.readFile(f.store)).toEqual(prior)
  const rate={...base.rate,periods:[{...base.rate.periods[0],denominator:39999},base.rate.periods[1]],grand:{...base.rate.grand,denominator:59999}}
  const breakdown=base.breakdown.map((cell,i)=>i===0?{...cell,denominator:19999}:cell)
  const nextMethod=changed({rate,breakdown})
  await fs.writeFile(f.file,f.source.replace('-1,20000','-1,19999'))
  const next=await files.read(f.file)
  const interrupted=reader.request('replace',{...input,...next,method:nextMethod})
  reader.invalidate()
  await expect(interrupted).rejects.toThrow()
  expect(await fs.readFile(f.store)).toEqual(prior)
  const approved=await reader.request('replace',{...input,...next,method:nextMethod})
  const reopened=await f.attach()
  expect((await reopened.request('resume',{...next,id:approved.id,generation:approved.generation})).pivot).toEqual(nextMethod.baseline)
  await expect(reopened.request('replace',{...input,...next,method:nextMethod})).rejects.toThrow('stale')
})

it('rejects malformed rate envelopes, bindings, coverage, component sums and signed rounding before persisting',async()=>{
  const f=await rateFixture()
  const {method}=f,base=method.baseline,r=base.recipe,rate=base.rate
  const [first,second]=rate.periods,[a,b,c]=base.breakdown
  const changed=patch=>({...method,baseline:{...base,...patch}})
  const recipe=patch=>changed({recipe:{...r,...patch}})
  const components=patch=>changed({rate:{...rate,...patch}})
  for(const candidate of [
    {...method,name:'Different'}, {...method,sourceCount:4}, {...method,sourceCount:100001}, {...method,rows:['raw']},
    {...method,policy:{kind:'ids',ids:['1','2','2']}}, {...method,policy:{kind:'filter',term:''}},
    {...method,policy:{kind:'filter',term:'USD',rule:{column:'Missing',type:'text',op:'eq',value:'USD'}}},
    changed({version:2}),changed({chartGroup:'Missing'}),changed({rate:undefined}),changed({unit:'USD'}),
    changed({schema:'fields'}),changed({schema:base.schema.replace('["Gross","auto"]','["Gross","text"]')}),
    changed({schema:base.schema.replace('["Gross","auto"]','["ID","auto"]')}),
    changed({schema:base.schema.replace('Gross','Order ID'),recipe:{...r,denominator:'Order ID'}}),
    recipe({version:2}),recipe({measure:'Missing'}),recipe({denominator:'ID'}),recipe({when:undefined}),recipe({bucket:'month'}),
    recipe({adjust:'Gross'}),recipe({operator:'-'}),recipe({complete:true}),recipe({raw:'data'}),
    changed({periods:['2026-02','2026-01']}),changed({periods:['2026-13','2026-02']}),
    changed({totals:[0,1]}),changed({totals:[0,2.5]}),changed({grand:0}),changed({count:4}),
    components({currency:'ZZZ'}),components({currency:'usd'}),components({raw:'data'}),components({periods:[first]}),
    components({periods:[{...first,numerator:1.1},second]}),components({periods:[{...first,denominator:0},second]}),
    components({periods:[{...first,denominator:1},second]}),components({periods:[{...first,denominator:39999},second]}),
    components({periods:[{...first,count:1},second]}),components({periods:[{...first,raw:'data'},second]}),
    components({grand:{...rate.grand,denominator:59999}}),components({grand:{...rate.grand,count:2}}),
    components({grand:{...rate.grand,numerator:1000000000000000}}),
    changed({breakdown:[{...a,value:0},b,c]}),changed({breakdown:[{...a,group:' A'},b,c]}),
    changed({breakdown:[{...a,denominator:19999},b,c]}),changed({breakdown:[{...a,raw:'data'},b,c]}),
    changed({breakdown:[a,b,b,c]}),changed({breakdown:[a,b]}),changed({breakdown:[a,{...b,period:'2026-03'},c]}),
    changed({breakdown:[a,{...b,numerator:1,denominator:1,value:10000,count:2},c]})
  ])await expect(f.keep(candidate)).rejects.toThrow('ineligible')
  await expect(fs.readFile(f.store)).rejects.toMatchObject({code:'ENOENT'})
  expect(await f.keep(method)).toMatchObject({state:'current'})
})

it('preserves malformed sealed rates and refuses conversion from the older method carriers',async()=>{
  const f=await rateFixture()
  const {method}=f,base=method.baseline
  const {denominator, ...recipe}=base.recipe
  const {rate,chartGroup,breakdown,...fields}=base
  const legacy={...fields,version:2,unit:'USD',totals:[0,3],grand:3,recipe:{...recipe,version:1,op:'sum'}}
  const scoped={version:4,name:legacy.name,baseline:legacy,sourceCount:3,policy:{kind:'ids',ids:['1','2','3']}}
  for(const candidate of [base,{...legacy,rate},{...legacy,recipe:{...legacy.recipe,denominator}},
    {...scoped,baseline:{...legacy,rate}}])await expect(f.keep(candidate)).rejects.toThrow('ineligible')
  const saved=await f.keep(scoped)
  const previous=await fs.readFile(f.store)
  const input={...f.snap,id:saved.id,generation:saved.generation}
  await expect(f.host.request('replace',{...input,method})).rejects.toThrow('ineligible')
  expect(await fs.readFile(f.store)).toEqual(previous)
  const codec=await protection.openProtection(f.opts)
  const purpose='studio-kept-v1'
  const data=JSON.parse(codec.open(purpose,previous.toString()))
  const corrupt=structuredClone(method)
  corrupt.baseline.rate.grand.count=2
  data.records[0].method=corrupt
  const damaged=codec.seal(purpose,JSON.stringify(data))
  await fs.writeFile(f.store,damaged)
  const reader=await f.attach()
  await expect(reader.request('resume',input)).rejects.toThrow('ineligible')
  await expect(reader.request('replace',{...input,method})).rejects.toThrow('ineligible')
  expect(await fs.readFile(f.store,'utf8')).toBe(damaged)
})

it('checks the publication source locality before disclosing a publication resume',async()=>{
  const f=await groupedFixture()
  const saved=await f.keep(f.method)
  const input={path:f.snap.path,token:f.snap.token,id:saved.id,generation:saved.generation}
  const prior=await fs.readFile(f.store)
  const nativeFiles=createRequire(import.meta.url)('../electron/files.cjs')
  const local=vi.spyOn(nativeFiles,'requireLocal').mockRejectedValue(new Error('Unverified source directory'))
  try{
    await expect(f.host.request('resume',{...input,publication:true})).rejects.toThrow('unavailable')
    expect(local).toHaveBeenCalledWith(path.dirname(input.path))
    expect((await f.host.request('resume',input)).pivot).toEqual(f.method)
    expect(await fs.readFile(f.store)).toEqual(prior)
  }finally{local.mockRestore()}
})

const reportDigest=text=>createHash('sha256').update(text).digest('hex')
it('binds protected period receipts to the kept method and original source proof across restart',async()=>{
  const f=await groupedFixture()
  const saved=await f.keep(f.method)
  const input={path:f.snap.path,token:f.snap.token,id:saved.id,generation:saved.generation}
  const receipt={period:'2026-01',amount:0,count:2,totalCount:3,unit:'USD',
    when:'2026-12-20T00:00:00.000Z',digest:reportDigest('Approved paragraph')}
  const request={...input,expectedRevision:0,receipt}
  const result=await f.host.request('recordSnapshot',request)
  expect(result).toMatchObject({id:saved.id,generation:saved.generation,when:saved.when,state:'current'})
  expect(result.receipts).toBeUndefined()
  const restarted=await f.attach()
  expect((await restarted.request('check',input)).receipts).toBeUndefined()
  const prior=await restarted.request('resume',input)
  expect(prior.pivot).toEqual(f.method)
  expect(prior.receipts).toEqual([{...receipt,revision:1,sourceHash:reportDigest(f.snap.text)}])
  const sealed=await fs.readFile(f.store)
  for(const patch of [{amount:0.5},{period:'2026-Q1'},{count:4},{count:0},{totalCount:1},{unit:'EUR'},
    {digest:'X'.repeat(64)},{when:'2026-02-30T00:00:00.000Z'},{path:'Report.md'}]){
    await expect(restarted.request('recordSnapshot',{...request,expectedRevision:1,receipt:{...receipt,...patch}})).rejects.toThrow()
  }
  await expect(restarted.request('recordSnapshot',request)).rejects.toThrow('stale')
  await expect(restarted.request('recordSnapshot',{...request,generation:0,expectedRevision:1})).rejects.toThrow('stale')
  expect(await fs.readFile(f.store)).toEqual(sealed)
  const changedText=f.snap.text.replace('A,1,USD','A,4,USD')
  const saveRequest={path:f.snap.path,token:f.snap.token,text:changedText,encoding:f.snap.encoding}
  const previous=await restarted.beforeSave(saveRequest)
  const changed=await files.save(saveRequest)
  await restarted.afterSave(saveRequest,changed,previous)
  const next={...input,token:changed.token}
  const updated={...receipt,amount:300,when:'2026-12-20T01:00:00.000Z',digest:reportDigest('Updated paragraph')}
  await expect(restarted.request('recordSnapshot',{...request,expectedRevision:1,receipt:updated})).rejects.toThrow()
  await restarted.request('recordSnapshot',{...next,expectedRevision:1,receipt:updated})
  const current=await (await f.attach()).request('resume',next)
  expect(current).toMatchObject({state:'changed',when:saved.when,pivot:f.method,
    receipts:[{...updated,revision:2,sourceHash:reportDigest(changedText)}]})
  await restarted.request('recordSnapshot',{...next,expectedRevision:0,receipt:{...receipt,period:'2026-02',count:1}})
  expect((await restarted.request('resume',next)).receipts).toHaveLength(2)
  const replacement=await restarted.request('replace',{...next,method:f.method})
  expect((await restarted.request('resume',{...next,id:replacement.id,generation:replacement.generation})).receipts).toBeUndefined()
  await expect(restarted.request('recordSnapshot',{...next,expectedRevision:2,receipt:updated})).rejects.toThrow()
  const replacementInput={...next,id:replacement.id,generation:replacement.generation}
  await restarted.request('recordSnapshot',{...replacementInput,expectedRevision:0,receipt:updated})
  await restarted.request('forget',replacementInput)
  expect((await restarted.request('check',next)).state).toBe('none')
  await expect(restarted.request('recordSnapshot',{...replacementInput,expectedRevision:1,receipt:updated})).rejects.toThrow()
})
