import {it,expect,afterEach,vi} from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import suppression from '../electron/suggestion-mutes.cjs'
import protection from '../electron/profile-protection.cjs'
import native from '../electron/vault.cjs'

const roots=[]
const purpose='studio-suggestion-mutes-v1'
afterEach(async()=>{
  vi.restoreAllMocks()
  for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true})
})
async function fixture(){
  const base=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'hearth-mutes-')))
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
  const attach=()=>suppression.createSuggestionMutes({directory,protection:codec,vault})
  const host=attach(),file=path.join(directory,purpose+'.sealed')
  const change=(action,generation,scope='vault')=>host.request(action,{root,scope,generation,confirm:true})
  const check=()=>host.request('check',{root})
  return {directory,root,other,open,codec,vault,host,attach,file,change,check}
}

it('retains independent mute flags across restarts, same-name vaults and partial resume',async()=>{
  const f=await fixture()
  expect(await f.check()).toEqual({generation:0,profile:false,vault:false})
  await expect(fs.stat(f.file)).rejects.toMatchObject({code:'ENOENT'})
  expect(await f.change('mute',0)).toEqual({generation:1,profile:false,vault:true})
  expect(await f.change('mute',1,'profile')).toEqual({generation:2,profile:true,vault:true})
  const sealed=await fs.readFile(f.file,'utf8')
  expect(sealed.startsWith('H1:')).toBe(true)
  expect(sealed).not.toContain('profile')
  expect(f.codec.open(purpose,sealed)).not.toMatch(/Harbour|private|vault/)
  if(process.platform!=='win32')expect((await fs.stat(f.file)).mode&0o777).toBe(0o600)
  const restarted=f.attach()
  expect(await restarted.request('check',{root:f.root})).toEqual({generation:2,profile:true,vault:true})
  expect(await restarted.request('resume',{root:f.root,scope:'vault',generation:2,confirm:true}))
    .toEqual({generation:3,profile:true,vault:false})
  await expect(f.change('resume',2,'profile')).rejects.toThrow('unavailable')
  await f.check()
  await f.change('mute',3)
  expect(await f.change('resume',4,'profile')).toEqual({generation:5,profile:false,vault:true})
  await f.open(f.other)
  expect(await f.host.request('check',{root:f.other})).toEqual({generation:5,profile:false,vault:false})
  await expect(f.check()).rejects.toThrow('unavailable')
})

it('requires recent checked scope, explicit confirmation and matching generation',async()=>{
  const f=await fixture()
  await expect(f.change('mute',0)).rejects.toThrow('unavailable')
  for(const patch of [{confirm:false},{generation:2},{scope:'unknown'},{root:undefined}]){
    await f.check()
    await expect(f.host.request('mute',{root:f.root,generation:0,confirm:true,scope:'profile',...patch}))
      .rejects.toThrow('unavailable')
  }
  await f.check()
  f.host.invalidate()
  await expect(f.change('mute',0)).rejects.toThrow('unavailable')
  await f.check()
  await f.vault.refresh()
  await expect(f.change('mute',0)).rejects.toThrow('unavailable')
  await f.check()
  f.vault.close()
  await expect(f.change('mute',0)).rejects.toThrow('unavailable')
  await expect(fs.stat(f.file)).rejects.toMatchObject({code:'ENOENT'})
  expect(await f.host.request('check')).toEqual({generation:0,profile:false,vault:false})
  expect(await f.host.request('mute',{scope:'profile',generation:0,confirm:true})).toEqual({generation:1,profile:true,vault:false})
})

it('refuses an identity replacement, clears detached owners and does not revive stale approvals',async()=>{
  const f=await fixture()
  await f.check()
  await f.change('mute',0)
  await fs.rename(f.root,f.root+'-moved')
  await fs.mkdir(f.root)
  await expect(f.check()).rejects.toThrow('unavailable')
  await f.open(f.root)
  expect(await f.check()).toEqual({generation:1,profile:false,vault:false})
  await f.host.clear()
  await expect(f.change('mute',1)).rejects.toThrow('unavailable')
  const stored=JSON.parse(f.codec.open(purpose,await fs.readFile(f.file,'utf8')))
  expect(stored).toEqual({generation:2,version:1,owners:[]})
  expect(await f.attach().request('check',{root:f.root})).toEqual({generation:2,profile:false,vault:false})
})

it('keeps unreadable, malformed, newer and misbound records untouched',async()=>{
  const f=await fixture()
  const data={version:1,generation:1,owners:['profile']}
  for(const bytes of ['broken',f.codec.seal('other',JSON.stringify(data)),
    ...[{version:2},{generation:0},{owners:['profile','profile']},{owners:[f.root]},{extra:true}]
      .map(change=>f.codec.seal(purpose,JSON.stringify({...data,...change}))) ]){
    await fs.writeFile(f.file,bytes)
    await expect(f.check()).rejects.toThrow('unavailable')
    await expect(f.host.checkReadable()).rejects.toThrow('unavailable')
    await expect(f.host.clear()).rejects.toThrow('unavailable')
    expect(await fs.readFile(f.file,'utf8')).toBe(bytes)
  }
})

it('does not commit a pending resume after lock during the atomic verifier',async()=>{
  const f=await fixture()
  await f.check()
  await f.change('mute',0)
  const prior=await fs.readFile(f.file)
  const open=f.codec.open
  let count=0
  vi.spyOn(f.codec,'open').mockImplementation((...args)=>{
    const data=open(...args)
    if(++count===3)f.host.invalidate()
    return data
  })
  await expect(f.change('resume',1)).rejects.toThrow('unavailable')
  await f.host.drain()
  expect(count).toBe(3)
  expect(await fs.readFile(f.file)).toEqual(prior)
  expect((await fs.readdir(f.directory)).filter(name=>name.endsWith('.tmp'))).toEqual([])
})
