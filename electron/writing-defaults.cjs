// Only fixed choices and opaque owner IDs. No prompts, names, paths or grants.
const fs=require('node:fs/promises')
const path=require('node:path')
const {createHash}=require('node:crypto')
const files=require('./files.cjs')
const purpose='studio-writing-defaults-v1'
const unavailable=()=>Error('Writing defaults unavailable. Reopen preferences and try again.')
function check(value){if(!value)throw unavailable()}
function exact(value,keys){
  return value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(k=>Object.hasOwn(value,k))
}
function choice(value){
  return exact(value,['locale','tone']) &&
    ['default','en-GB','en-US'].includes(value.locale) &&
    ['default','plain','formal','friendly'].includes(value.tone) &&
    (value.locale!=='default'||value.tone!=='default')
}
function createWritingDefaults({directory,protection,vault}){
  const file=path.join(directory,purpose+'.sealed')
  let epoch=0, revealed
  function invalidate(){epoch++;revealed=undefined}
  async function read(){
    const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error})
    if(!stat)return {version:1,generation:0,records:[]}
    check(stat.isFile() && stat.nlink===1 && stat.size<=65536)
    const data=JSON.parse(protection.open(purpose,await fs.readFile(file,'utf8')))
    check(exact(data,['version','generation','records']) && data.version===1 &&
      Number.isSafeInteger(data.generation) && data.generation>0 && Array.isArray(data.records) &&
      data.records.length<=129 && data.records.every(r=>exact(r,['owner','choice']) &&
        typeof r.owner==='string' && /^(profile|[a-f0-9]{64})$/.test(r.owner) && choice(r.choice)) &&
      new Set(data.records.map(r=>r.owner)).size===data.records.length)
    return data
  }
  async function persist(data,guard){
    check(Number.isSafeInteger(++data.generation) && data.records.length<=129)
    const plain=JSON.stringify(data)
    const sealed=protection.seal(purpose,plain)
    check(sealed.startsWith('H1:') && sealed.length<=65536 && protection.open(purpose,sealed)===plain)
    await files.atomicWrite(file,sealed,{mode:0o600,verify:async()=>{
      check((await read()).generation===data.generation-1)
      await guard()
    }})
  }
  async function request(action,input={}){
    try{
      const n=epoch
      const ctx=input.root===undefined?undefined:vault.projectContext()
      const project=ctx && createHash('sha256').update(JSON.stringify([ctx.root,ctx.rootIdentity])).digest('hex')
      async function guard(){
        check(n===epoch)
        if(!ctx)return
        check(ctx.root===input.root && ctx.current())
        const stat=await fs.lstat(ctx.root,{bigint:true})
        check(stat.isDirectory() && [stat.dev,stat.ino,stat.birthtimeNs].join(':')===ctx.rootIdentity &&
          await fs.realpath(ctx.root)===ctx.root && n===epoch && ctx.current())
      }
      return await files.serialize(file,async()=>{
        await guard()
        const data=await read()
        await guard()
        const find=id=>data.records.find(r=>r.owner===id)?.choice
        if(action!=='reveal'){
          check(revealed && revealed.project===project && revealed.generation===data.generation &&
            input.generation===data.generation)
          if(action==='validate')return {generation:data.generation}
          const owner=input.scope==='profile'?'profile':input.scope==='vault'?project:undefined
          check(owner && input.confirm===true)
          const prior=find(owner)
          if(action==='forget')check(prior)
          else check(action==='save' && choice(input.choice))
          data.records=data.records.filter(r=>r.owner!==owner)
          if(action==='save')data.records.push({owner,choice:{locale:input.choice.locale,tone:input.choice.tone}})
          await persist(data,guard)
          await guard()
        }
        const result={generation:data.generation}
        if(find('profile'))result.profile=find('profile')
        if(project && find(project))result.vault=find(project)
        revealed={generation:data.generation,project}
        return result
      })
    }catch{throw unavailable()}
  }
  async function clear(){
    invalidate()
    const n=epoch
    try{
      await files.serialize(file,async()=>{
        const data=await read()
        if(!data.generation)return
        data.records=[]
        await persist(data,()=>check(n===epoch))
      })
    }catch{throw unavailable()}
  }
  async function checkReadable(){
    try{await files.serialize(file,async()=>{await read()})}
    catch{throw unavailable()}
  }
  return {request,invalidate,clear,checkReadable,drain:()=>files.serialize(file,()=>{})}
}
module.exports={createWritingDefaults}
