import {it,expect} from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import projects from '../electron/project-sources.cjs'
import protection from '../electron/profile-protection.cjs'
import native from '../electron/vault.cjs'

const purpose='studio-project-sources-v1'
const safeStorage={isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()}

// A profile restore outside Hearth's write queue can race the last vault scan.
// Exercise the real writer and scan, including the flushed temporary file.
for(const [action,change] of [
  ['keep','same generation'],['keep','newer tombstone'],['keep','removal'],
  ['keep','first writer'],['addAnchor','same generation'],
]){
  it('refuses stale '+action+' when final verification overlaps '+change,async()=>{
    await fs.mkdir('test-results',{recursive:true})
    const tmp=await fs.realpath(await fs.mkdtemp(path.resolve('test-results','vault-commit-')))
    const directory=path.join(tmp,'profile'),root=path.join(tmp,'Project')
    const vault=native.createVault(async()=>root)
    try{
      const file=path.join(directory,purpose+'.sealed')
      const note=path.join(root,'Decision.md'),text='Keep the ferry.'
      await fs.mkdir(root)
      await fs.writeFile(note,text)
      const keyring=()=>protection.openProtection({profile:directory,platform:'darwin',safeStorage})
      const codec=await keyring()
      const index=await vault.open()
      const picks=[{path:note,digest:index.files.find(f=>f.path===note).digest,status:'canon'}]
      const first=change==='first writer'
      const generation=first?0:1
      const winnerGeneration=change==='newer tombstone'?2:1
      const winner=codec.seal(purpose,JSON.stringify({version:1,generation:winnerGeneration,records:[]}))
      const tempFiles=async()=>(await fs.readdir(directory)).filter(name=>name.endsWith('.tmp'))
      let armed=false,injections=0
      const competingVault={...vault,projectContext(){
        const context=vault.projectContext()
        return {...context,async inventoryChanged(cancelled){
          if(armed&&(await tempFiles()).length){
            if(change==='removal')await fs.unlink(file)
            else if(first)await fs.writeFile(file,winner,{mode:0o600,flag:'wx'})
            else{
              const restore=path.join(directory,'restore')
              await fs.writeFile(restore,winner,{mode:0o600,flag:'wx'})
              await fs.rename(restore,file)
            }
            injections++
          }
          return context.inventoryChanged(cancelled)
        }}
      }}
      const host=projects.createProjectSources({directory,protection:codec,vault:competingVault})
      const input={root,confirm:true,picks,generation:0}
      if(!first)expect((await host.request('keep',input)).generation).toBe(1)
      expect(await tempFiles()).toEqual([])
      armed=true
      const outcome=await host.request(action,{...input,generation,upgrade:true,expected:text,
        anchor:{kind:'decision',path:note,from:0,to:text.length},expiresAt:Date.now()+60000
      }).then(result=>result.state,error=>error.message)
      await host.drain()
      expect(injections).toBe(1)
      expect(await tempFiles()).toEqual([])
      expect(await fs.readFile(note,'utf8')).toBe(text)
      expect(outcome).toMatch(/^Project history unavailable/)
      if(change==='removal')await expect(fs.access(file)).rejects.toMatchObject({code:'ENOENT'})
      else expect(await fs.readFile(file,'utf8')).toBe(winner)
      vault.close()
      await vault.open()
      const restarted=projects.createProjectSources({directory,protection:await keyring(),vault})
      expect(await restarted.request('check',{root})).toEqual({state:'none',generation:change==='removal'?0:winnerGeneration})
    }finally{
      vault.close()
      await fs.rm(tmp,{recursive:true,force:true})
    }
  })
}
