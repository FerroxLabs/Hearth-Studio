// A missing flag permits suggestions. An unreadable store must never look empty.
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const files=require('./files.cjs')
const purpose='studio-suggestion-mutes-v1'
const unavailable=()=>Error('Suggestion settings unavailable. Unlock the profile or refresh the vault and retry.')
function requireValid(ok){if(!ok)throw unavailable()}

function createSuggestionMutes({directory,protection,vault}){
  const file=path.join(directory,purpose+'.sealed')
  let epoch=0, checked
  function invalidate(){epoch++;checked=undefined}

  async function read(){
    const stat=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e})
    if(!stat)return {version:1,generation:0,owners:[]}
    requireValid(stat.isFile() && stat.nlink===1 && stat.size<=32768)
    const data=JSON.parse(protection.open(purpose,await fs.readFile(file,'utf8')))
    requireValid(data?.version===1 && Object.keys(data).length===3 &&
      Number.isSafeInteger(data.generation) && data.generation>0 &&
      Array.isArray(data.owners) && data.owners.length<=129 &&
      data.owners.every(owner=>typeof owner==='string' && /^(profile|[a-f0-9]{64})$/.test(owner)) &&
      new Set(data.owners).size===data.owners.length)
    return data
  }
  async function persist(data,guard){
    const prior=data.generation
    requireValid(Number.isSafeInteger(++data.generation) && data.owners.length<=129)
    const plain=JSON.stringify(data)
    const sealed=protection.seal(purpose,plain)
    requireValid(sealed.startsWith('H1:') && sealed.length<=32768 && protection.open(purpose,sealed)===plain)
    await files.atomicWrite(file,sealed,{mode:0o600,verify:async()=>{
      requireValid((await read()).generation===prior)
      await guard()
    }})
  }
  async function request(action,input={}){
    const n=epoch
    try{
      const ctx=input.root===undefined?undefined:vault.projectContext()
      const project=ctx && createHash('sha256').update(JSON.stringify([ctx.root,ctx.rootIdentity])).digest('hex')
      async function guard(){
        requireValid(n===epoch)
        if(!ctx)return
        requireValid(ctx.root===input.root && ctx.current())
        const stat=await fs.lstat(ctx.root,{bigint:true})
        requireValid(stat.isDirectory() && [stat.dev,stat.ino,stat.birthtimeNs].join(':')===ctx.rootIdentity &&
          await fs.realpath(ctx.root)===ctx.root && n===epoch && ctx.current())
      }
      return await files.serialize(file,async()=>{
        await guard()
        const data=await read()
        await guard()
        if(action!=='check'){
          const owner=input.scope==='profile'?'profile':input.scope==='vault'?project:undefined
          requireValid(owner && input.confirm===true && checked && checked.epoch===n && checked.project===project &&
            checked.current() && checked.generation===data.generation && input.generation===data.generation)
          const muted=data.owners.includes(owner)
          requireValid(action==='mute'?!muted:action==='resume' && muted)
          if(muted)data.owners=data.owners.filter(id=>id!==owner)
          else data.owners.push(owner)
          await persist(data,guard)
          await guard()
        }
        checked={epoch:n,project,current:ctx?.current??(()=>true),generation:data.generation}
        return {generation:data.generation,profile:data.owners.includes('profile'),vault:data.owners.includes(project)}
      })
    }catch{
      if(n===epoch)checked=undefined
      throw unavailable()
    }
  }
  async function clear(){
    invalidate()
    const n=epoch
    try{
      await files.serialize(file,async()=>{
        const data=await read()
        if(!data.generation)return
        data.owners=[]
        await persist(data,()=>requireValid(n===epoch))
      })
    }catch{throw unavailable()}
  }
  async function checkReadable(){
    try{await files.serialize(file,async()=>{await read()})}
    catch{throw unavailable()}
  }
  return {request,checkReadable,invalidate,clear,drain:()=>files.serialize(file,()=>{})}
}
module.exports={createSuggestionMutes}
