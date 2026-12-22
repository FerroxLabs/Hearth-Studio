import {it, expect, vi} from 'vitest'
import {createRequire} from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {createKeptWork} from '../electron/kept-work.cjs'
import {openProtection} from '../electron/profile-protection.cjs'

const files=createRequire(import.meta.url)('../electron/files.cjs')
const purpose='studio-kept-v1'

// Exercise the real temp-file flush and commit callback. The other writer is a
// synthetic restore outside the in-process file queue, as on profile recovery.
for(const scenario of ['future version','newer deletion','removed store','first writer']){
  it('refuses stale retained history at commit after '+scenario,async()=>{
    await fs.mkdir('test-results',{recursive:true})
    const root=await fs.mkdtemp(path.resolve('test-results','kept-commit-'))
    const file=path.join(root,'Brief.md')
    const directory=path.join(root,'profile')
    const store=path.join(directory,purpose+'.sealed')
    const opts={profile:directory,safeStorage:{
      isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',
      encryptString:text=>Buffer.from(text),decryptString:bytes=>bytes.toString()
    }}
    const start=async()=>createKeptWork({directory,openedPaths:new Set([file]),protection:await openProtection(opts)})
    const original='# Brief\nFlight delayed.'
    let spy
    try{
      await fs.writeFile(file,original)
      const host=await start()
      const input={...await files.read(file),generation:0,answer:'First',quotes:['Flight delayed.'],provider:'flux',model:'synthetic'}
      const first=scenario==='first writer'
      const kept=first?undefined:await host.request('keep',input)
      const codec=await openProtection(opts)
      const competing={version:scenario==='future version'?999:1,generation:2,floor:0,
        deleted:{[createHash('sha256').update(file).digest('hex')]:2},records:[]}
      const newer=codec.seal(purpose,JSON.stringify(competing))
      const atomic=files.atomicWrite
      let injected=false
      spy=vi.spyOn(files,'atomicWrite').mockImplementationOnce((target,contents,options)=>
        atomic(target,contents,{...options,verify:async temporary=>{
          if(target!==store)throw Error('Unexpected target')
          if(first)await options.verify(temporary)
          if(scenario==='removed store')await fs.unlink(store)
          else await atomic(store,newer,{mode:0o600,replace:!first})
          injected=true
          if(!first)await options.verify(temporary)
        }}))
      const request=host.request(first?'keep':'replace',{...input,id:kept?.id,generation:kept?.generation??0,answer:'Late result'})
      const outcome=await request.then(()=>null,error=>error)
      expect(injected).toBe(true)
      expect(outcome).toBeInstanceOf(Error)
      expect(outcome.message).toMatch(/^History unavailable/)
      expect(await fs.readFile(file,'utf8')).toBe(original)
      const reopened=await start()
      if(scenario==='removed store'){
        await expect(fs.stat(store)).rejects.toMatchObject({code:'ENOENT'})
        expect(await reopened.request('check',input)).toMatchObject({state:'none'})
      }else{
        expect(await fs.readFile(store,'utf8')).toBe(newer)
        if(scenario==='future version')await expect(reopened.request('check',input)).rejects.toThrow('[version]')
        else expect(await reopened.request('check',input)).toEqual({state:'none',generation:2})
      }
      expect((await fs.readdir(directory)).filter(name=>name.endsWith('.tmp'))).toEqual([])
    }finally{
      spy?.mockRestore()
      await fs.rm(root,{recursive:true,force:true})
    }
  })
}
