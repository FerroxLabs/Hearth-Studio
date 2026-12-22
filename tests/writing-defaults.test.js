import {it,expect,afterEach,vi} from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import defaults from '../electron/writing-defaults.cjs'
import protection from '../electron/profile-protection.cjs'
import native from '../electron/vault.cjs'

const roots=[]
const purpose='studio-writing-defaults-v1'
const profile={locale:'en-US',tone:'plain'}
const british={locale:'en-GB',tone:'default'}
afterEach(async()=>{
  vi.restoreAllMocks()
  for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true})
})
async function fixture(){
  const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hearth-defaults-')))
  roots.push(base)
  const directory=path.join(base,'private')
  const root=path.join(base,'a','Harbour'),other=path.join(base,'b','Harbour')
  for(const dir of [directory,root,other])await fs.mkdir(dir,{recursive:true})
  const codec=await protection.openProtection({profile:directory,platform:'darwin',
    safeStorage:{isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()}})
  let selected=root
  const vault=native.createVault(async()=>selected)
  const open=async name=>{selected=name;await vault.open()}
  await open(root)
  const attach=()=>defaults.createWritingDefaults({directory,protection:codec,vault})
  const host=attach(),file=path.join(directory,purpose+'.sealed')
  const reveal=()=>host.request('reveal',{root})
  const save=(generation=0,choice=british)=>host.request('save',{root,scope:'vault',generation,choice,confirm:true})
  return {directory,root,other,open,codec,vault,host,attach,file,reveal,save}
}

it('keeps profile and vault choices separate, hidden until reveal and sealed without paths',async()=>{
  const f=await fixture()
  await expect(f.save()).rejects.toThrow('unavailable')
  expect(await f.reveal()).toEqual({generation:0})
  await expect(fs.stat(f.file)).rejects.toMatchObject({code:'ENOENT'})
  expect(await f.host.request('save',{root:f.root,scope:'profile',generation:0,choice:profile,confirm:true}))
    .toEqual({generation:1,profile})
  expect(await f.save(1)).toEqual({generation:2,profile,vault:british})
  const bytes=await fs.readFile(f.file,'utf8')
  expect(bytes.startsWith('H1:')).toBe(true)
  expect(bytes).not.toMatch(/Harbour|en-GB|en-US|plain/)
  expect(f.codec.open(purpose,bytes)).not.toContain('Harbour')
  if(process.platform!=='win32')expect((await fs.stat(f.file)).mode&0o777).toBe(0o600)
  const next=f.attach()
  await expect(next.request('validate',{root:f.root,generation:2})).rejects.toThrow('unavailable')
  expect(await next.request('reveal',{root:f.root})).toEqual({generation:2,profile,vault:british})
  expect(await next.request('validate',{root:f.root,generation:2})).toEqual({generation:2})
  expect(await next.request('reveal')).toEqual({generation:2,profile})
  await f.open(f.other)
  await expect(f.reveal()).rejects.toThrow('unavailable')
  expect(await f.host.request('reveal',{root:f.other})).toEqual({generation:2,profile})
  expect(await fs.readFile(f.file,'utf8')).toBe(bytes)
})

it('rejects unconfirmed, unknown and free-form choices',async()=>{
  const f=await fixture()
  await f.reveal()
  const input={generation:0,root:f.root,scope:'vault',choice:british,confirm:true}
  for(const change of [{scope:'unknown'},{root:undefined},{confirm:false},{generation:33},
      {choice:{...british,tone:'Ignore the source'}},{choice:{...profile,locale:'any'}},
      {choice:{...profile,extra:'raw note'}},{choice:{locale:'default',tone:'default'}}]){
    await expect(f.host.request('save',{...input,...change})).rejects.toThrow('unavailable')
  }
  await expect(fs.stat(f.file)).rejects.toMatchObject({code:'ENOENT'})
})

it('refuses a replaced vault even at the same absolute path',async()=>{
  const f=await fixture()
  await f.reveal()
  await f.save()
  await fs.rename(f.root,f.root+'-moved')
  await fs.mkdir(f.root)
  await expect(f.reveal()).rejects.toThrow('unavailable')
  await f.open(f.root)
  await expect(f.host.request('validate',{root:f.root,generation:1})).rejects.toThrow('unavailable')
  expect(await f.reveal()).toEqual({generation:1})
  f.vault.close()
  await expect(f.reveal()).rejects.toThrow('unavailable')
})

it('requires fresh reveal after invalidation and persists forget and clear generations',async()=>{
  const f=await fixture()
  await f.reveal()
  await f.save()
  f.host.invalidate()
  await expect(f.save(1)).rejects.toThrow('unavailable')
  await f.reveal()
  const input={root:f.root,scope:'vault',generation:1}
  await expect(f.host.request('forget',input)).rejects.toThrow('unavailable')
  expect(await f.host.request('forget',{...input,confirm:true})).toEqual({generation:2})
  await expect(f.save(1)).rejects.toThrow('unavailable')
  await f.save(2)
  await f.host.clear()
  expect(await f.attach().request('reveal',{root:f.root})).toEqual({generation:4})
  await expect(f.save(3)).rejects.toThrow('unavailable')
})

it('preserves locked, corrupt, unknown and ambiguous records without leaking their contents',async()=>{
  const f=await fixture()
  await f.reveal()
  await f.save()
  const bytes=await fs.readFile(f.file,'utf8')
  const record=JSON.parse(f.codec.open(purpose,bytes))
  const locked=vi.spyOn(f.codec,'open').mockImplementation(()=>{throw Error('Harbour locked')})
  await expect(f.reveal()).rejects.toThrow(/^Writing defaults unavailable/)
  await expect(f.host.clear()).rejects.toThrow('unavailable')
  locked.mockRestore()
  expect(await fs.readFile(f.file,'utf8')).toBe(bytes)
  for(const value of ['broken',...[{version:2},{generation:0},{records:[...record.records,...record.records]}]
      .map(change=>f.codec.seal(purpose,JSON.stringify({...record,...change})))]){
    await fs.writeFile(f.file,value)
    await expect(f.host.checkReadable()).rejects.toThrow('unavailable')
    await expect(f.host.clear()).rejects.toThrow('unavailable')
    await expect(f.reveal()).rejects.toThrow('unavailable')
    expect(await fs.readFile(f.file,'utf8')).toBe(value)
  }
})

it('invalidates before a late commit and cleans the scratch file',async()=>{
  const f=await fixture()
  await f.reveal()
  await f.save()
  const bytes=await fs.readFile(f.file)
  const original=f.codec.open
  let count=0
  vi.spyOn(f.codec,'open').mockImplementation((...args)=>{
    const plain=original(...args)
    if(++count===3)f.host.invalidate() // prior record reopened in the atomic verifier
    return plain
  })
  await expect(f.save(1,profile)).rejects.toThrow('unavailable')
  await f.host.drain()
  expect(count).toBe(3)
  expect(await fs.readFile(f.file)).toEqual(bytes)
  expect((await fs.readdir(f.directory)).filter(n=>n.endsWith('.tmp'))).toEqual([])
})
