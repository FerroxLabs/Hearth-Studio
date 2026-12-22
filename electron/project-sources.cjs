// Local choices only. No passage, note title, file path, search text or grant is retained.
const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash,randomUUID} = require('node:crypto')
const files = require('./files.cjs')

const purpose='studio-project-sources-v1'
const digest=value=>createHash('sha256').update(value).digest('hex')
const fingerprint=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
const role=value=>['canon','hypothesis','open question','discarded'].includes(value)
const unavailable=()=>Error('Project history unavailable. Refresh the vault and try again.')
function requireValid(ok){if(!ok) throw unavailable()}
function validSet(picks){
  return Array.isArray(picks) && picks.length>0 && picks.length<=12 &&
    picks.every(p=>p && fingerprint(p.digest) && role(p.status))
}
function coverage(ctx){
  const hash=createHash('sha256')
  for(const note of ctx.notes)hash.update(JSON.stringify([note.relative,note.digest]))
  return hash.digest('hex')
}

// Coordinates are UTF-16 offsets in the exact decoded note (including CRLF).
// The parent pick already authenticates the complete text and file identity.
function validAnchor(a,picks){
  return a && Object.keys(a).length===7 && fingerprint(a.spanDigest) && typeof a.id==='string' &&
    /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(a.id) &&
    Number.isSafeInteger(a.when) && a.when>0 && Number.isInteger(a.pick) &&
    picks[a.pick]?.status==='canon' && ['term','decision'].includes(a.kind) &&
    Number.isInteger(a.from) && Number.isInteger(a.to) && a.from>=0 && a.to<=131072 &&
    a.from<a.to && a.to-a.from<=(a.kind==='term'?80:1500)
}
function validAnchors(record,version){
  const items=record.anchors
  if(items===undefined)return true
  return version===2 && Array.isArray(items) && items.length<=24 &&
    items.every(a=>validAnchor(a,record.picks)) &&
    new Set(items.map(a=>a.id)).size===items.length &&
    new Set(items.map(a=>[a.kind,a.pick,a.from,a.to].join(':'))).size===items.length
}
function spanDigest(project,note,from,to,span){
  return digest(JSON.stringify([project,note,from,to,span]))
}
function verifySpan(text,{from,to,kind,spanDigest:proof},project,note){
  requireValid(to<=text.length)
  const span=text.slice(from,to)
  requireValid(span.trim() && !/[\r\n]/.test(span))
  requireValid(spanDigest(project,note,from,to,span)===proof)
  const start=Math.max(text.lastIndexOf('\r',from),text.lastIndexOf('\n',from))+1
  const length=text.slice(to).search(/[\r\n]/)
  const end=length<0?text.length:to+length
  requireValid(!/[?？]/.test(text.slice(start,end)))
  const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(text)
  requireValid(segments.containing(from)?.index===from &&
    (to===text.length || segments.containing(to)?.index===to))
  if(kind==='decision'){
    requireValid(from===start && to===end)
  }else requireValid(span===span.trim())
}

function createProjectSources({directory,protection,vault,verifyAvailable=()=>{}}){
  const file=path.join(directory,purpose+'.sealed')
  let epoch=0,revealed
  function invalidate(){epoch++;revealed=undefined}
  // A restore outside this process can replace the store without changing
  // its generation. Never include the disk token in the protected payload.
  const revisions=new WeakMap()
  async function read(){
    const stat=await fs.lstat(file).catch(error=>{if(error.code!=='ENOENT')throw error})
    if(!stat){
      const empty={version:1,generation:0,records:[]}
      revisions.set(empty,null)
      return empty
    }
    requireValid(stat.isFile() && stat.nlink===1 && stat.size<=1024*1024)
    const {bytes,token}=await files.inspect(file)
    requireValid(bytes.length<=1024*1024)
    const sealed=bytes.toString('utf8')
    const data=JSON.parse(protection.open(purpose,sealed))
    requireValid([1,2].includes(data?.version) && Number.isSafeInteger(data.generation) && data.generation>=1 &&
      Array.isArray(data.records) && data.records.length<=128 &&
      data.records.every(r=>r && fingerprint(r.project) && fingerprint(r.inventory) &&
        validSet(r.picks) && r.picks.every(p=>fingerprint(p.location) && fingerprint(p.identity)) &&
        new Set(r.picks.map(p=>p.location)).size===r.picks.length && validAnchors(r,data.version)) &&
      new Set(data.records.map(r=>r.project)).size===data.records.length)
    revisions.set(data,token)
    return data
  }
  async function persist(data,verify,stillValid){
    const expected=revisions.get(data)
    requireValid(expected!==undefined)
    // Even an empty store carries the deletion generation across restarts.
    requireValid(Number.isSafeInteger(++data.generation) && data.records.length<=128)
    const plain=JSON.stringify(data)
    const sealed=protection.seal(purpose,plain)
    requireValid(sealed.startsWith('H1:') && sealed.length<=1024*1024 && protection.open(purpose,sealed)===plain)
    await files.atomicWrite(file,sealed,{mode:0o600,replace:expected!==null,verify:async()=>{
      await verify?.()
      const current=await read()
      requireValid(current.generation===data.generation-1 && revisions.get(current)===expected)
      stillValid()
    }})
  }
  async function request(action,input){
    try{
      const ctx=vault.projectContext()
      const n=epoch
      const project=digest(JSON.stringify([ctx.root,ctx.rootIdentity]))
      const stillValid=()=>requireValid(n===epoch && ctx.current())
      async function verify(){
        requireValid(input.root===ctx.root && n===epoch && ctx.current())
        const stat=await fs.lstat(ctx.root,{bigint:true})
        requireValid(stat.isDirectory() && [stat.dev,stat.ino,stat.birthtimeNs].join(':')===ctx.rootIdentity &&
          await fs.realpath(ctx.root)===ctx.root && n===epoch && ctx.current())
      }
      const staleInventory=()=>ctx.inventoryChanged(()=>n!==epoch)
      let adding
      async function inspect(note,expected,anchors=[]){
        requireValid(note && note.digest===expected)
        verifyAvailable(note.path)
        requireValid(await ctx.sameFile(note))
        const text=await vault.evidence(ctx.root,note.path,expected)
        for(const item of anchors){
          verifySpan(text,item,project,expected)
          if(item===adding)requireValid(text.slice(item.from,item.to)===input.expected)
        }
        const stat=await fs.lstat(note.path,{bigint:true})
        requireValid(await ctx.sameFile(note))
        verifyAvailable(note.path)
        return digest([stat.dev,stat.ino,stat.birthtimeNs].join(':'))
      }
      return await files.serialize(file,async()=>{
        await verify()
        const data=await read()
        await verify()
        const prior=data.records.find(r=>r.project===project)
        const result=state=>({state,generation:data.generation})
        if(action==='check'){
          revealed=undefined
          return result(prior?'saved':'none')
        }
        requireValid(input.generation===data.generation)
        const reveal=(paths,anchors=[])=>{
          revealed={project,generation:data.generation,current:ctx.current,until:Date.now()+60000}
          return {...result('saved'),...(data.version===1?{upgradeRequired:true}:{}),
            ...(anchors.length?{anchors:anchors.map(({pick,id,kind,from,to,when})=>({id,kind,from,to,when,path:paths[pick].path}))}:{})}
        }
        async function validatedSet(){
          const notes=new Map(ctx.notes.map(note=>[digest(note.relative),note]))
          const picks=[]
          for(const [index,pick] of prior.picks.entries()){
            const note=notes.get(pick.location)
            const spans=prior.anchors?.filter(a=>a.pick===index)
            requireValid(await inspect(note,pick.digest,spans)===pick.identity)
            picks.push({path:note.path,status:pick.status,digest:pick.digest})
          }
          const inventoryChanged=!!ctx.failures.length || coverage(ctx)!==prior.inventory || await staleInventory()
          await verify()
          for(const pick of picks)verifyAvailable(pick.path)
          return {picks,inventoryChanged}
        }
        if(action==='resume'){
          revealed=undefined
          requireValid(prior)
          try{
            const {picks,inventoryChanged}=await validatedSet()
            if(inventoryChanged)return {...result('saved'),picks,inventoryChanged}
            return {...reveal(picks,prior.anchors),picks,inventoryChanged}
          }catch{
            await verify()
            return result('changed')
          }
        }
        requireValid(input.confirm===true)
        if(action==='addAnchor'||action==='removeAnchor'){
          requireValid(prior && revealed?.project===project && revealed.current() &&
            revealed.generation===input.generation && validSet(input.picks))
          const until=revealed.until
          requireValid(Date.now()<until)
          const anchors=prior.anchors??=[]
          if(action==='addAnchor'){
            requireValid(data.version===2 || input.upgrade===true)
            const {kind,path,from,to}=input.anchor
            const pick=input.picks.findIndex(p=>p.path===path)
            requireValid(pick>=0 && typeof input.expected==='string' && input.expected.length<=1500)
            adding={id:randomUUID(),pick,kind,from,to,when:Date.now(),
              spanDigest:spanDigest(project,input.picks[pick].digest,from,to,input.expected)}
            anchors.push(adding)
            data.version=2
            requireValid(validAnchors(prior,data.version))
          }else{
            const index=anchors.findIndex(item=>item.id===input.anchorId)
            requireValid(index>=0)
            anchors.splice(index,1)
          }
          async function validateChange(){
            const {picks,inventoryChanged}=await validatedSet()
            requireValid(Date.now()<until && !inventoryChanged && picks.length===input.picks.length &&
              picks.every((p,i)=>p.path===input.picks[i].path && p.digest===input.picks[i].digest &&
                p.status===input.picks[i].status))
            if(action==='addAnchor'){
              const remaining=input.expiresAt-Date.now()
              requireValid(Number.isSafeInteger(input.expiresAt) && remaining>0 && remaining<=60000)
            }
          }
          await validateChange()
          await persist(data,validateChange,()=>{
            stillValid()
            requireValid(Date.now()<until && (action!=='addAnchor'||Date.now()<input.expiresAt))
          })
          await verify()
          return reveal(input.picks,anchors)
        }
        if(prior?.anchors?.length)requireValid(input.cascade===true)
        data.records=data.records.filter(r=>r!==prior)
        if(action==='forget'){
          requireValid(prior)
          await persist(data,verify,stillValid)
          revealed=undefined
          return result('none')
        }
        requireValid(action==='keep' && validSet(input.picks) &&
          new Set(input.picks.map(p=>p.path)).size===input.picks.length)
        const notes=new Map(ctx.notes.map(note=>[note.path,note]))
        async function capture(){
          const picks=[]
          for(const {path,status,digest:expected} of input.picks){
            const note=notes.get(path)
            const identity=await inspect(note,expected)
            picks.push({location:digest(note.relative),identity,status,digest:expected})
          }
          await verify()
          return picks
        }
        const picks=await capture()
        data.records.push({project,inventory:coverage(ctx),picks})
        await persist(data,async()=>{
          requireValid(!await staleInventory())
          requireValid(JSON.stringify(await capture())===JSON.stringify(picks) && n===epoch && ctx.current())
        },stillValid)
        await verify()
        return reveal(input.picks)
      })
    }catch{throw unavailable()}
  }
  async function clear(){
    invalidate()
    try{
      await files.serialize(file,async()=>{
        const n=epoch
        const data=await read()
        if(!data.generation)return
        data.records=[]
        await persist(data,undefined,()=>requireValid(n===epoch))
      })
    }catch{throw unavailable()}
  }
  const checkReadable=()=>files.serialize(file,async()=>{await read()})
  return {request,invalidate,clear,checkReadable,drain:()=>files.serialize(file,()=>{})}
}
module.exports={createProjectSources}
