import {it,expect,afterEach,vi} from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import projects from '../electron/project-sources.cjs'
import protection from '../electron/profile-protection.cjs'
import native from '../electron/vault.cjs'

const roots=[]
afterEach(async()=>{
  vi.restoreAllMocks()
  for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true})
})
async function fixture(){
  const tmp=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hearth-project-')))
  roots.push(tmp)
  const directory=path.join(tmp,'private'), root=path.join(tmp,'Harbour')
  const purpose='studio-project-sources-v1'
  const file=path.join(directory,purpose+'.sealed')
  await fs.mkdir(directory)
  for(const dir of ['East','West','Private']){
    await fs.mkdir(path.join(root,dir),{recursive:true})
    await fs.writeFile(path.join(root,dir,'Watch.md'),'Confidential source')
  }
  const codec=await protection.openProtection({profile:directory,platform:'darwin',
    safeStorage:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()}})
  const vault=native.createVault(async()=>root)
  const index=await vault.open()
  const picks=index.files.map(({path,digest},i)=>({path,digest,status:i?'open question':'canon'}))
  const attach=()=>projects.createProjectSources({directory,protection:codec,vault})
  const host=attach()
  const request=(action,generation=1,values={})=>host.request(action,{root,generation,...values})
  const keep=()=>request('keep',0,{picks,confirm:true})
  return {directory,root,purpose,file,codec,vault,picks,attach,host,request,keep}
}

it('resumes only explicit roles with identical basenames and no kept source text or paths',async()=>{
  const f=await fixture()
  expect(f.picks.length).toBe(2)
  expect(await f.request('check')).toEqual({state:'none',generation:0})
  expect(await f.keep()).toEqual({state:'saved',generation:1,upgradeRequired:true})
  const sealed=await fs.readFile(f.file,'utf8')
  expect(sealed.startsWith('H1:')).toBe(true)
  expect(f.codec.open(f.purpose,sealed)).not.toMatch(/Confidential|Watch|Harbour|East|West/)
  if(process.platform!=='win32')expect((await fs.stat(f.file)).mode&0o777).toBe(0o600)
  f.vault.close()
  await expect(f.request('resume')).rejects.toThrow('unavailable')
  await f.vault.open()
  const next=f.attach()
  expect(await next.request('check',{root:f.root})).toEqual({state:'saved',generation:1})
  expect(await next.request('resume',{root:f.root,generation:1})).toEqual({
    state:'saved',generation:1,picks:f.picks,inventoryChanged:false,upgradeRequired:true})
  await fs.writeFile(path.join(f.root,'New.md'),'New evidence')
  expect((await f.request('resume')).inventoryChanged).toBe(true)
  await f.vault.refresh()
  expect((await f.request('resume')).inventoryChanged).toBe(true)
  expect(await fs.readFile(f.file,'utf8')).toBe(sealed)
})

it.each(['replace','edit','unlink','symlink'])('withholds every pick on %s of one file',async action=>{
  const f=await fixture()
  await f.keep()
  const note=f.picks[0].path
  if(action==='edit')await fs.writeFile(note,'Updated')
  else{
    await fs.rename(note,note+'.old')
    if(action==='replace')await fs.copyFile(note+'.old',note)
    if(action==='symlink')await fs.symlink(f.picks[1].path,note)
  }
  expect(await f.request('resume')).toEqual({state:'changed',generation:1})
  await f.vault.refresh()
  expect(await f.request('resume')).toEqual({state:'changed',generation:1})
  expect(await f.request('forget',1,{confirm:true})).toEqual({state:'none',generation:2})
})

it('rejects stale writes, invented roles, private paths and unconfirmed actions',async()=>{
  const f=await fixture(),p=f.picks[0]
  for(const picks of [[],[p,p],[{...p,status:'system'}],[{...p,path:path.join(f.root,'Private','Watch.md')}],
    [{...p,digest:'b'.repeat(64)}]]){
    await expect(f.request('keep',0,{picks,confirm:true})).rejects.toThrow('unavailable')
  }
  await expect(f.request('keep',0,{picks:f.picks})).rejects.toThrow('unavailable')
  await f.keep()
  await expect(f.keep()).rejects.toThrow('unavailable')
  await expect(f.request('forget')).rejects.toThrow('unavailable')
  expect(await f.request('keep',1,{confirm:true,picks:[p]})).toEqual({state:'saved',generation:2,upgradeRequired:true})
  await f.host.clear()
  expect(await f.attach().request('check',{root:f.root})).toEqual({state:'none',generation:3})
  await expect(f.request('keep',2,{picks:f.picks,confirm:true})).rejects.toThrow('unavailable')
})

it('never reconnects a different vault installed under the same name',async()=>{
  const f=await fixture()
  await f.keep()
  await fs.rename(f.root,f.root+'-moved')
  await fs.mkdir(f.root)
  await expect(f.request('resume')).rejects.toThrow('unavailable')
  await f.vault.open()
  expect((await f.request('check')).state).toBe('none')
})

it.each(['invalidate','refresh','close'])('cancels a pending commit after %s',async action=>{
  const f=await fixture()
  // Capture reads both picks first. Interrupt when the atomic verifier
  // re-reads the first one, while its temporary file is on disk.
  const evidence=f.vault.evidence
  let reads=0,interrupted=false
  vi.spyOn(f.vault,'evidence').mockImplementation(async(...args)=>{
    const answer=await evidence(...args)
    if(++reads===3){
      interrupted=(await fs.readdir(f.directory)).some(name=>name.endsWith('.tmp'))
      if(action==='invalidate')f.host.invalidate()
      else await f.vault[action]()
    }
    return answer
  })
  await expect(f.keep()).rejects.toThrow('unavailable')
  expect(interrupted).toBe(true)
  await f.host.drain()
  expect(await fs.readdir(f.directory)).not.toContain(path.basename(f.file))
  expect((await fs.readdir(f.directory)).filter(name=>name.endsWith('.tmp'))).toEqual([])
})

it('keeps unknown versions and damaged ciphertext untouched',async()=>{
  const f=await fixture()
  await f.keep()
  for(const bytes of ['broken',f.codec.seal(f.purpose,JSON.stringify({version:999,records:[],generation:2}))]){
    await fs.writeFile(f.file,bytes)
    await expect(f.request('resume')).rejects.toThrow('unavailable')
    await expect(f.host.clear()).rejects.toThrow('unavailable')
    await expect(f.keep()).rejects.toThrow('unavailable')
    expect(await fs.readFile(f.file,'utf8')).toBe(bytes)
  }
})

it('rechecks the indexed file identity when comparing or jumping after Resume',async()=>{
  const f=await fixture()
  await f.keep()
  const {picks}=await f.request('resume')
  const {path:note,digest}=picks[0]
  await f.vault.evidence(f.root,note,digest)
  await fs.rename(note,note+'.old')
  await fs.copyFile(note+'.old',note)
  await expect(f.vault.evidence(f.root,note,digest)).rejects.toThrow(/changed/)
  await expect(f.vault.evidence(f.root,note,digest)).rejects.toThrow(/changed/)
})

it('rejects a persisted generation zero even with an otherwise valid sealed set',async()=>{
  const f=await fixture()
  await f.keep()
  const data=JSON.parse(f.codec.open(f.purpose,await fs.readFile(f.file,'utf8')))
  const invalid=f.codec.seal(f.purpose,JSON.stringify({...data,generation:0}))
  await fs.writeFile(f.file,invalid)
  await expect(f.host.checkReadable()).rejects.toThrow('unavailable')
  await expect(f.host.clear()).rejects.toThrow('unavailable')
  await expect(f.keep()).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file,'utf8')).toBe(invalid)
})

it('requires an up-to-date inventory to keep even when an in-place edit was outside the set',async()=>{
  const f=await fixture()
  const picks=f.picks.slice(0,1)
  await f.request('keep',0,{confirm:true,picks})
  const prior=await fs.readFile(f.file)
  const note=f.picks[1].path
  const before=await fs.stat(note,{bigint:true})
  await fs.writeFile(note,'Confidential SOURCE')
  const after=await fs.stat(note,{bigint:true})
  expect(after.ino).toBe(before.ino)
  expect(after.size).toBe(before.size)
  expect(await f.request('resume')).toEqual({state:'saved',generation:1,picks,inventoryChanged:true})
  await expect(f.request('keep',1,{confirm:true,picks})).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file)).toEqual(prior)
  await f.vault.refresh()
  expect(await f.request('keep',1,{confirm:true,picks})).toEqual({state:'saved',generation:2,upgradeRequired:true})
  expect((await f.request('resume',2)).inventoryChanged).toBe(false)
})

it.each([1,2,3])('withholds the whole set on blocked path check %s',async denyAt=>{
  const f=await fixture()
  await f.keep()
  const prior=await fs.readFile(f.file)
  let checks=0
  const verifyAvailable=path=>{
    if(path===f.picks[0].path && ++checks>=denyAt)throw Error('Move pending')
  }
  const evidence=vi.spyOn(f.vault,'evidence')
  const guarded=projects.createProjectSources({...f,protection:f.codec,verifyAvailable})
  const input={root:f.root,generation:1}
  expect(await guarded.request('resume',input)).toEqual({state:'changed',generation:1})
  expect(evidence).toHaveBeenCalledTimes(denyAt-1)
  await expect(guarded.request('keep',{...input,picks:f.picks,confirm:true})).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file)).toEqual(prior)
})

it('stops the inventory scan at the next batch after invalidation',async()=>{
  const f=await fixture()
  await Promise.all(Array.from({length:70},(_,i)=>fs.writeFile(path.join(f.root,i+'.md'),'Example')))
  await f.vault.refresh()
  const context=f.vault.projectContext()
  let checks=0
  expect(await context.inventoryChanged(()=>++checks>4)).toBe(true)
  expect(checks).toBe(5)
  expect(await context.inventoryChanged()).toBe(false)
})

async function withCanon(){
  const f=await fixture()
  const note=f.picks[0].path
  const first='🚢 Cafe\u0301'
  const decision='We chose the north pier.'
  const text=first+'\r\n'+decision+'\r\nIs that true?'
  await fs.writeFile(note,text)
  const index=await f.vault.refresh()
  f.picks[0].digest=index.files.find(entry=>entry.path===note).digest
  await f.keep()
  const term={path:note,kind:'term',from:0,to:2}
  const line={path:note,kind:'decision',from:first.length+2,to:first.length+2+decision.length}
  function add(anchor=term,generation=1,extra={}){
    return f.request('addAnchor',generation,{anchor,expected:text.slice(anchor.from,anchor.to),confirm:true,picks:f.picks,
      upgrade:true,expiresAt:Date.now()+60000,...extra})
  }
  return {...f,first,text,term,line,add}
}

it('confirms the first upgrade, keeps only typed offsets, resumes privately and forgets individually',async()=>{
  const f=await withCanon()
  const before=await fs.readFile(f.file)
  await expect(f.add(f.term,1,{upgrade:false})).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file)).toEqual(before)
  const {anchors:[first]}=await f.add()
  expect(first).toEqual({...f.term,id:expect.any(String),when:expect.any(Number)})
  const added=await f.add(f.line,2,{upgrade:false})
  expect(added.anchors).toEqual([first,{...f.line,id:expect.any(String),when:expect.any(Number)}])
  const plain=()=>fs.readFile(f.file,'utf8').then(bytes=>f.codec.open(f.purpose,bytes))
  expect(await plain()).not.toMatch(/Watch|East|north pier|Cafe|🚢|canon text|Is that true/)
  expect(JSON.parse(await plain()).version).toBe(2)
  const next=f.attach()
  const input={root:f.root,generation:3,picks:f.picks,confirm:true,anchorId:first.id}
  expect(await next.request('check',input)).toEqual({state:'saved',generation:3})
  await expect(next.request('removeAnchor',input)).rejects.toThrow('unavailable')
  const resumed=await next.request('resume',input)
  expect(resumed.anchors).toEqual(added.anchors)
  const removed=await next.request('removeAnchor',input)
  expect(removed.anchors).toEqual(added.anchors.slice(1))
  expect(await plain()).not.toContain(first.id)
  await expect(next.request('removeAnchor',input)).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.term.path,'utf8')).toBe(f.text)
})

it('rejects stale, noncanonical, split-grapheme, multiline, question and partial decision inputs',async()=>{
  const f=await withCanon()
  const before=await fs.readFile(f.file)
  for(const item of [
    {...f.term,kind:'prompt'}, {...f.term,to:1}, {...f.term,from:3,to:f.first.length-1},
    {...f.term,path:f.picks[1].path}, {...f.term,path:'invented'}, {...f.term,to:f.line.to},
    {...f.line,from:f.line.from+1}, {...f.line,to:f.line.to-1},
    {...f.line,from:f.line.to+2,to:f.text.length}, {...f.line,from:-1},
  ])await expect(f.add(item)).rejects.toThrow('unavailable')
  for(const extra of [
    {confirm:false},{expiresAt:0},{expiresAt:Date.now()+90000},{picks:f.picks.slice(0,1)},
    {picks:f.picks.map(p=>({...p,status:'canon'}))},
  ])await expect(f.add(f.term,1,extra)).rejects.toThrow('unavailable')
  f.host.invalidate()
  await expect(f.add()).rejects.toThrow('unavailable')
  await f.request('resume')
  await f.vault.refresh()
  await expect(f.add()).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file)).toEqual(before)
})

it.each(['keep','forget'])('requires an explicit cascade before %s removes dependent anchors',async action=>{
  const f=await withCanon()
  const {anchors:[first]}=await f.add()
  const input={picks:f.picks,confirm:true}
  await expect(f.request(action,2,input)).rejects.toThrow('unavailable')
  await f.request(action,2,{...input,cascade:true})
  const plain=f.codec.open(f.purpose,await fs.readFile(f.file,'utf8'))
  expect(plain).not.toContain(first.id)
  expect(JSON.parse(plain).generation).toBe(3)
})

it('refuses stale inventory and conceals dependent references',async()=>{
  const f=await withCanon()
  await f.add()
  await expect(f.add(f.term,2)).rejects.toThrow('unavailable')
  await fs.writeFile(path.join(f.root,'New.md'),'Contrary evidence')
  await expect(f.add(f.line,2)).rejects.toThrow('unavailable')
  const resumed=await f.request('resume',2)
  expect(resumed.inventoryChanged).toBe(true)
  expect(resumed.anchors).toBeUndefined()
  await f.host.clear()
  expect(await f.attach().request('check',{root:f.root})).toEqual({state:'none',generation:3})
})

it('expires a decision during precommit without upgrading or overwriting the old selection',async()=>{
  const f=await withCanon()
  const before=await fs.readFile(f.file)
  const expiresAt=Date.now()+50000
  const evidence=f.vault.evidence
  let interrupted=false
  vi.spyOn(f.vault,'evidence').mockImplementation(async(...args)=>{
    const value=await evidence(...args)
    if(!interrupted && (await fs.readdir(f.directory)).some(name=>name.endsWith('.tmp'))){
      vi.spyOn(Date,'now').mockReturnValue(expiresAt)
      interrupted=true
    }
    return value
  })
  await expect(f.add(f.line,1,{expiresAt})).rejects.toThrow('unavailable')
  expect(interrupted).toBe(true)
  expect(await fs.readFile(f.file)).toEqual(before)
  expect((await fs.readdir(f.directory)).filter(name=>name.endsWith('.tmp'))).toEqual([])
})

it('binds only the exact reviewed text and withholds anchors with a changed span digest',async()=>{
  const f=await withCanon()
  const before=await fs.readFile(f.file)
  for(const expected of [undefined,'AB','🚂']){
    await expect(f.add(f.term,1,{expected})).rejects.toThrow('unavailable')
  }
  const from=f.text.indexOf('true')
  await expect(f.add({...f.term,from,to:from+4})).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file)).toEqual(before)
  const saved=await f.add()
  expect(saved.anchors[0]).not.toHaveProperty('spanDigest')
  const plain=f.codec.open(f.purpose,await fs.readFile(f.file,'utf8'))
  expect(plain).not.toContain('🚢')
  const data=JSON.parse(plain)
  const anchor=data.records[0].anchors[0]
  expect(anchor.spanDigest).toMatch(/^[0-9a-f]{64}$/)
  anchor.spanDigest='0'.repeat(64)
  await fs.writeFile(f.file,f.codec.seal(f.purpose,JSON.stringify(data)))
  expect(await f.request('resume',2)).toEqual({state:'changed',generation:2})
})

it('requires a live native reveal for both writes even with a fresh client deadline',async()=>{
  const f=await withCanon()
  const {anchors:[first]}=await f.add()
  const before=await fs.readFile(f.file)
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000)
  await expect(f.add(f.line,2)).rejects.toThrow('unavailable')
  const remove=()=>f.request('removeAnchor',2,{picks:f.picks,confirm:true,anchorId:first.id})
  await expect(remove()).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file)).toEqual(before)
  await f.request('resume',2)
  expect((await remove()).generation).toBe(3)
})

it('rejects removal if the native reveal expires during the atomic verifier',async()=>{
  const f=await withCanon()
  const {anchors:[first]}=await f.add()
  const before=await fs.readFile(f.file)
  const evidence=f.vault.evidence
  const later=Date.now()+61000
  vi.spyOn(f.vault,'evidence').mockImplementation(async(...args)=>{
    const value=await evidence(...args)
    if((await fs.readdir(f.directory)).some(name=>name.endsWith('.tmp')))
      vi.spyOn(Date,'now').mockReturnValue(later)
    return value
  })
  await expect(f.request('removeAnchor',2,{picks:f.picks,confirm:true,anchorId:first.id})).rejects.toThrow('unavailable')
  expect(await fs.readFile(f.file)).toEqual(before)
  expect((await fs.readdir(f.directory)).filter(name=>name.endsWith('.tmp'))).toEqual([])
})
