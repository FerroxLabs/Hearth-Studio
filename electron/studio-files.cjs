// Studio folder access. Roots and review decisions come from the owner UI only.
// The sealed intent precedes the first mutation. Recovery never replaces a
// subsequent edit, even when a batch was interrupted.
const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash, randomUUID} = require('node:crypto')
const files = require('./files.cjs')
const key = 'studio-history'
const limit = 8 * 1024 * 1024
function reviewText(steps,content){
  const cap=Math.max(40,Math.floor(8000/steps.length))
  const excerpt=text=>{
    const chars=Array.from(text.slice(0,cap+1)).slice(0,cap).join('')
    const omitted=text.length-chars.length
    return JSON.stringify(chars)+(omitted?' ('+omitted+' UTF-16 units omitted)':'')
  }
  return steps.map((s,i)=>{
    const lines=[s.kind+' '+s.path]
    if(s.before)lines.push('Before '+excerpt(files.decode(Buffer.from(s.before.bytes,'base64')).text))
    if(content[i])lines.push('After '+excerpt(files.decode(content[i]).text))
    return lines.join('\n')
  }).join('\n\n')
}
const digest = value => createHash('sha256').update(value).digest('hex')
const supported = name => /\.(md|markdown|txt|csv|tsv)$/i.test(name)
const segment = s => s && !/^[. ]|[ .]$|[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s) &&
  !/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) && s.isWellFormed()
const fail = message => { throw Error('STUDIO: '+message) }
const conflict = () => fail('Source or destination changed. Read the current revision.')
const optional = async file => fs.lstat(file,{bigint:true}).catch(e=>{
  if(e.code!=='ENOENT') throw e
  return null
})
const identity = st => [String(st.dev),String(st.ino),String(st.birthtimeNs)].join(':')
const rootKey = root => [root.dev,root.ino,root.birthtimeMs].join(':')
const fold = s => process.platform==='linux'?s:s.normalize().toLowerCase()
const contains = (dir,file) => {
  const relative=path.relative(fold(dir),fold(file))
  return !path.isAbsolute(relative) && relative!=='..' && !relative.startsWith('..'+path.sep)
}
async function identifyRoot(directory,profile){
  if(!path.isAbsolute(directory)||!path.isAbsolute(profile)||(await fs.lstat(directory)).isSymbolicLink())fail('Choose an existing local folder.')
  const root=await fs.realpath(directory)
  const privateDir=await fs.realpath(profile)
  const st=await fs.lstat(root,{bigint:true})
  if(!st.isDirectory()||!st.ino||root===path.parse(root).root||
     contains(root,privateDir)||contains(privateDir,root))fail('Choose a folder outside the Hearth profile.')
  await files.requireLocal(root)
  return {path:root,dev:String(st.dev),ino:String(st.ino),birthtimeMs:String(st.birthtimeMs)}
}
async function boundRoot(root){
  const st=await optional(root.path)
  if(!st?.isDirectory()||rootKey(st)!==rootKey(root)||await fs.realpath(root.path)!==root.path)
    fail('Folder changed. Choose it again in Hearth.')
}
function partsOf(relative){
  if(typeof relative!=='string'||Buffer.byteLength(relative)>1024||!relative.split('/').every(segment))fail('Use a visible relative path.')
  return relative.split('/')
}
async function resolve(root,relative,planned=new Set()){
  await boundRoot(root)
  let file=root.path, st
  for(const part of partsOf(relative)){
    file=path.join(file,part)
    st=await optional(file)
    if(st && (st.isSymbolicLink()||String(st.dev)!==root.dev||
       (!st.isDirectory()&&(!st.isFile()||st.nlink!==1n))))fail('Only ordinary files and directories are supported.')
    if(file!==path.join(root.path,relative)&&!st?.isDirectory()&&!planned.has(file))fail('Choose an existing parent folder.')
  }
  return {file,st}
}
async function snapshot(root,relative,planned,chart=false){
  if(!(chart&&/\.svg$/i.test(relative))&&!supported(relative))fail('Use Markdown, text, CSV or TSV.')
  const {file,st}=await resolve(root,relative,planned)
  if(!st)return null
  if(!st.isFile()||st.size>BigInt(limit))fail('Choose a supported file up to 8 MiB.')
  const current=await files.inspect(file)
  const after=await resolve(root,relative)
  if(!after.st||identity(st)!==identity(after.st)||current.bytes.length>limit)conflict()
  const {encoding,text}=files.decode(current.bytes,undefined,file)
  return {revision:digest(current.token),bytes:current.bytes,encoding,text,mode:current.mode}
}
function cursorOf(input,size){
  const n=input===undefined?0:input
  if(!Number.isSafeInteger(n)||n<0||n>size)fail('Invalid page cursor.')
  return n
}
// Index only completed, locally generated charts. Older H13/H14 journals
// already contain the post-install revision and the exact rendered digest.
const isChart=file=>/\.svg$/i.test(file)
function chartIndex(items){
  const index=new Map()
  for(const item of items){
    if(item.status!=='completed')continue
    for(const step of item.steps){
      if(step.kind!=='chart'||!step.after||!step.hash||!isChart(step.path))continue
      const file=path.join(item.root.path,step.path)
      if(!index.has(file))index.set(file,{root:item.root,step})
    }
  }
  return index
}
async function verifiedChart(index,file){
  const record=index.get(file)
  if(!record)fail('Only verified Hearth charts are available.')
  const {root,step}=record
  const current=await snapshot(root,step.path,undefined,true)
  if(!current||current.revision!==step.after||digest(current.bytes)!==step.hash)conflict()
  return current
}
async function list(root,args,check,load){
  const prefix=args.path===undefined||args.path===''?'':args.path
  if(typeof prefix!=='string')fail('Invalid folder.')
  if(prefix&&!(await resolve(root,prefix)).st?.isDirectory())fail('Unknown directory.')
  const dir=path.join(root.path,prefix)
  const contents=await fs.readdir(dir,{withFileTypes:true})
  // An unavailable journal must not make ordinary documents disappear.
  const charts=contents.some(d=>isChart(d.name))?await load().then(chartIndex).catch(()=>new Map()):new Map()
  const children=contents.filter(d=>segment(d.name)&&
    (d.isDirectory()||d.isFile()&&(supported(d.name)||charts.has(path.join(dir,d.name))))).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
  let i=cursorOf(args.cursor,children.length)
  const entries=[]
  for(;i<children.length&&entries.length<100;i++){
    check()
    const d=children[i],relative=prefix?prefix+'/'+d.name:d.name
    if(d.isFile()&&isChart(d.name)){
      try{
        const chart=await verifiedChart(charts,path.join(dir,d.name))
        entries.push({path:relative,kind:'file',format:'svg',revision:chart.revision,size:chart.bytes.length})
      }catch{/* Changed, missing or inaccessible charts are not verified outputs. */}
      continue
    }
    const st=await optional(path.join(dir,d.name))
    if(st&&String(st.dev)===root.dev&&(st.isDirectory()||st.isFile()&&st.nlink===1n))
      entries.push({path:relative,kind:st.isDirectory()?'directory':'file'})
  }
  if(prefix&&!(await resolve(root,prefix)).st?.isDirectory())conflict()
  await boundRoot(root)
  check()
  return {entries,nextCursor:i<children.length?i:null}
}
function readPage(current,args){
  if(!current)fail('File not found.')
  const cursor=cursorOf(args.cursor,current.text.length)
  if((cursor||args.revision!==undefined)&&current.revision!==args.revision)conflict()
  const low=i=>/[\uDC00-\uDFFF]/.test(current.text.charAt(i))
  if(low(cursor))fail('Invalid page cursor.')
  let end=Math.min(current.text.length,cursor+125000)
  if(low(end))end--
  return {path:args.path,text:current.text.slice(cursor,end),revision:current.revision,
    nextCursor:end<current.text.length?end:null}
}
function createStudioFiles({records,isOpen}){
  async function load(){
    const raw=await records.load(key)
    const items=raw===null?[]:JSON.parse(raw)
    if(!Array.isArray(items)||items.some(x=>!Array.isArray(x?.steps)||!x.root?.path||!['pending','completed','rolled_back','restoring','recovered'].includes(x.status)))fail('History unavailable.')
    return items
  }
  async function chartImage(file){
    const current=await verifiedChart(chartIndex(await load()),file)
    return 'data:image/svg+xml;base64,'+current.bytes.toString('base64')
  }
  async function store(items){
    const data=JSON.stringify(items)
    if(Buffer.byteLength(data)>64*1024*1024)fail('History full. Preserve existing backups before continuing.')
    await records.store(key,data)
  }
  const summary=x=>({id:x.id,name:x.name,at:x.at,count:x.steps.length,status:x.status,
    ...(x.status==='recovered'?{
      preserved:x.steps.filter(s=>s.preserved).map(s=>s.path),
      copies:x.steps.filter(s=>s.copy).map(s=>s.copy)
    }:{})})
  const history=async()=> (await load()).map(summary)
  function available(file){
    if(isOpen(file))fail('Close the open editor before changing this file.')
  }
  async function verify(root,step,revision){
    const observed=await snapshot(root,step.path,undefined,step.kind==='chart')
    if((observed?.revision??null)!==revision)conflict()
    available(path.join(root.path,step.path))
  }
  async function prepare(root,changes,check){
    if(!Array.isArray(changes)||!changes.length||changes.length>500)fail('Choose 1–500 changes.')
    const seen=new Set(),dirs=new Set(),steps=[],content=[]
    let size=0
    for(const change of changes){
      check()
      const {kind,path:relative,text,revision}=change
      const {file,st}=await resolve(root,relative,dirs)
      if(seen.has(fold(file)))fail('Duplicate target.')
      seen.add(fold(file))
      available(file)
      const step={path:relative,kind}
      steps.push(step)
      if(kind==='chart'){
        if(st||revision!==undefined||typeof text!=='string'||!text.startsWith('<svg ')||!/\.svg$/i.test(relative))fail('Choose a new SVG chart name.')
        const bytes=files.encode(text)
        step.hash=digest(bytes)
        content[steps.length-1]=bytes
        size+=bytes.length
        if(size>limit)fail('Limit each batch to 8 MiB including backups.')
        continue
      }
      if(kind==='mkdir'){
        if(st||revision!==undefined||text!==undefined)conflict()
        dirs.add(file)
        continue
      }
      if(kind!=='write'&&kind!=='delete')fail('Unsupported change.')
      const before=await snapshot(root,relative,dirs)
      if(before?before.revision!==revision:revision!==undefined||kind==='delete')conflict()
      if(before){
        if(!(before.mode&0o222))fail('File is read-only.')
        step.before={bytes:before.bytes.toString('base64'),revision,mode:before.mode,
          metadata:await files.replacementMetadata(file)}
        size+=before.bytes.length
      }
      if(kind==='write'){
        if(typeof text!=='string'||!text.isWellFormed())fail('Expected text.')
        files.assertSaveFormat({path:file,text,token:revision},before?.bytes)
        const bytes=files.encode(text,before?.encoding)
        step.hash=digest(bytes)
        content[steps.length-1]=bytes
        size+=bytes.length
      }else if(text!==undefined)fail('Delete takes no text.')
      if(size>limit)fail('Limit each batch to 8 MiB including backups.')
    }
    return {steps,content}
  }
  function bindSources(root,steps,inputs,ctx,check,items){
    const charts=inputs.some(i=>isChart(i?.path))?chartIndex(items):null
    if(!Array.isArray(inputs)||inputs.length>300)fail('Choose at most 300 input revisions.')
    const paths=new Set(steps.map(step=>fold(path.join(root.path,step.path))))
    const sources=inputs.map(input=>{
      const source=ctx.roots.find(r=>r.id===input?.folder)
      if(!source||!input?.revision||typeof input.revision!=='string')fail('Choose an authorized input revision.')
      partsOf(input.path)
      const file=fold(path.join(source.path,input.path))
      if(paths.has(file))fail('Duplicate input or output. Pin replacements with the target revision.')
      paths.add(file)
      return {source,input}
    })
    return async()=>{
      check()
      for(const {source,input} of sources){
        const current=isChart(input.path)?await verifiedChart(charts,path.join(source.path,input.path)):await snapshot(source,input.path)
        if(current?.revision!==input.revision)conflict()
        check()
      }
    }
  }
  async function install(root,step,bytes,check,verifyInputs){
    const file=path.join(root.path,step.path)
    return files.serialize(file,async()=>{
      await resolve(root,step.path)
      available(file)
      if(step.kind==='mkdir'){
        await verifyInputs()
        await resolve(root,step.path)
        available(file)
        check()
        await fs.mkdir(file,{mode:0o700})
        step.touched=true
        step.directory=identity(await fs.lstat(file,{bigint:true}))
        return files.syncDirectory(path.dirname(file))
      }
      const guard=async temporary=>{
        if(step.before)await files.verifyReplacement(file,temporary)
        await verifyInputs()
        await verify(root,step,step.before?.revision??null)
        check()
        step.installing=true
      }
      if(step.kind==='delete'){
        // Verify that the original ownership and attributes can be recreated.
        const test=path.join(path.dirname(file),'.hearth-'+randomUUID()+'.tmp')
        const h=await fs.open(test,'wx',step.before.mode)
        try{
          await h.chmod(step.before.mode)
          await guard(test)
          await fs.unlink(file)
          step.touched=true
        }finally{await h.close();await fs.rm(test,{force:true})}
        await files.syncDirectory(path.dirname(file))
      }else{
        await files.atomicWrite(file,bytes,{replace:!!step.before,mode:step.before?.mode,verify:guard})
        step.touched=true
        const after=await snapshot(root,step.path,undefined,step.kind==='chart')
        if(!after||digest(after.bytes)!==step.hash)conflict()
        step.after=after.revision
      }
    })
  }
  // An interrupted install can leave no durable post-install identity.
  // Only owner recovery may resolve this. Never infer ownership from bytes.
  async function preserveUncertain(root,step){
    if(step.before){
      const copy=path.posix.join(path.posix.dirname(step.path),'Recovered '+randomUUID()+path.extname(step.path))
      const bytes=Buffer.from(step.before.bytes,'base64')
      const {file}=await resolve(root,copy)
      await files.serialize(file,async()=>{
        await files.atomicWrite(file,bytes,{replace:false,mode:0o600,verify:async()=>{
          if((await resolve(root,copy)).st)conflict()
          available(file)
        }})
        const saved=await snapshot(root,copy)
        if(!saved?.bytes.equals(bytes))conflict()
      })
      step.copy=copy
    }
    step.preserved=true
  }
  async function restore(items,item,owner=false){
    const root=item.root
    await boundRoot(root)
    // A prior rollback may already have removed a newly created parent.
    // Validate surviving directory identities before touching any children.
    const removed=[]
    const skipped=step=>removed.some(prefix=>fold(step.path).startsWith(prefix))
    for(const step of item.steps){
      if(step.kind!=='mkdir'||!step.touched||skipped(step))continue
      const {st}=await resolve(root,step.path)
      if(!st)removed.push(fold(step.path)+'/')
      else if(!st.isDirectory()||identity(st)!==step.directory)conflict()
    }
    const recover=owner&&item.status!=='completed'
    item.status='restoring'
    await store(items)
    for(const step of [...item.steps].reverse()){
      if(step.restored||(!step.touched&&!step.attempting))continue
      if(skipped(step)){
        if(step.before)conflict()
        continue
      }
      if(recover&&step.attempting&&!step.after&&!step.directory){
        await preserveUncertain(root,step)
        step.restored=true
        await store(items)
        continue
      }
      const file=path.join(root.path,step.path)
      await files.serialize(file,async()=>{
        const {st}=await resolve(root,step.path)
        available(file)
        if(step.kind==='mkdir'){
          if(!st)return
          if(!st.isDirectory()||identity(st)!==step.directory)conflict()
          try{await fs.rmdir(file)}
          catch(error){
            if(!['ENOTEMPTY','EEXIST'].includes(error.code))throw error
            step.preserved=true
            return
          }
          return files.syncDirectory(path.dirname(file))
        }
        const current=await snapshot(root,step.path,undefined,step.kind==='chart')
        if(step.before&&current?.bytes.toString('base64')===step.before.bytes)return
        if(!current&&!step.before)return
        if(step.kind==='delete'?!!current:!current||digest(current.bytes)!==step.hash||
          !step.after||step.after!==current.revision){
          if(recover&&step.touched)return preserveUncertain(root,step)
          conflict()
        }
        if(!step.before){
          await verify(root,step,current.revision)
          await fs.unlink(file)
          return files.syncDirectory(path.dirname(file))
        }
        await files.atomicWrite(file,Buffer.from(step.before.bytes,'base64'),{
          mode:step.before.mode,replace:!!current,verify:async temp=>{
            if(await files.replacementMetadata(temp)!==step.before.metadata)fail('Cannot restore file metadata.')
            await verify(root,step,current?.revision??null)
          }
        })
      })
      // Record completed reversals before processing any earlier entry.
      // A later conflict must not multiply recovery copies on the next retry.
      step.restored=true
      await store(items)
    }
    item.status=item.steps.some(s=>s.preserved)?'recovered':'rolled_back'
    await store(items)
    return summary(item)
  }
  async function apply(root,args,ctx,check){
    if(ctx.mode==='read-only')fail('Read-only access.')
    if(typeof args.operationId!=='string'||!args.operationId.trim()||args.operationId.length>128)fail('Choose an operation ID.')
    const items=await load()
    const sources=args.sources===undefined?[]:args.sources
    if(!Array.isArray(sources)||sources.length>300)fail('Choose at most 300 input revisions.')
    const fingerprint=digest(JSON.stringify([root.path,rootKey(root),args.changes,...(sources.length?[sources]:[])]))
    const prior=items.find(i=>i.owner===ctx.id&&i.operationId===args.operationId)
    if(prior){
      if(prior.fingerprint!==fingerprint||prior.status!=='completed'||prior.root.id!==root.id)fail('Operation ID unavailable.')
      return output(prior)
    }
    if(items.some(x=>x.status==='pending'||x.status==='restoring'))fail('Recover the interrupted batch first.')
    const {steps,content}=await prepare(root,args.changes,check)
    const verifyInputs=bindSources(root,steps,sources,ctx,check,items)
    await verifyInputs()
    if(ctx.mode==='supervised'){
      const summary=reviewText(steps,content)
      if(!await ctx.review(summary))fail('Review declined.')
      await verifyInputs()
    }
    check()
    const item={id:randomUUID(),owner:ctx.id,name:ctx.name,at:Date.now(),operationId:args.operationId,
      root,fingerprint,status:'pending',steps}
    items.unshift(item)
    if(Buffer.byteLength(JSON.stringify(items))+steps.length*192>64*1024*1024)fail('History full.')
    try{
      for(let i=0;i<steps.length;i++){
        check()
        const step=steps[i]
        step.attempting=true
        await store(items)
        check()
        await install(root,step,content[i],check,verifyInputs)
        delete step.attempting
        delete step.installing
      }
      await verifyInputs()
      item.status='completed'
      await store(items)
      return output(item)
    }catch(error){
      item.status='pending'
      if(!steps.some(s=>s.touched||s.attempting))throw error
      for(const step of steps)if(!step.touched&&!step.installing)delete step.attempting
      try{await restore(items,item)}
      catch{fail('Batch interrupted. Inspect history before further writes.')}
      throw error
    }
  }
  function output(item){
    return {...summary(item),operationId:item.operationId,entries:item.steps.map(s=>({
      path:s.path,kind:s.kind,...(s.after?{revision:s.after}:{})
    }))}
  }
  async function rollback(id){
    return files.serialize(key,async()=>{
      const items=await load(),item=items.find(x=>x.id===id)
      if(!item||['rolled_back','recovered'].includes(item.status))fail('Unknown or restored batch.')
      if(items.some(x=>x!==item&&['pending','restoring'].includes(x.status)))fail('Recover the interrupted batch first.')
      if(item.status==='completed'){
        for(const step of item.steps){
          if(step.kind==='mkdir'){
            const {st}=await resolve(item.root,step.path)
            if(!st?.isDirectory()||identity(st)!==step.directory)conflict()
          }else await verify(item.root,step,step.after??null)
        }
      }
      return restore(items,item,true)
    })
  }
  async function run(name,args,ctx){
    const check=()=>{
      if(ctx.signal?.aborted)fail('Operation cancelled.')
      ctx.check()
    }
    try{
      check()
      if(!['full','supervised','read-only'].includes(ctx.mode))fail('Unknown mode.')
      const root=ctx.roots.find(r=>r.id===args.folder)
      if(!root)fail('Choose an authorized folder.')
      await boundRoot(root)
      if(name==='studio_list')return await list(root,args,check,load)
      if(name==='studio_read'){
        const chart=isChart(args.path)
        if(chart){
          await resolve(root,args.path)
          check()
        }
        const current=chart?await verifiedChart(chartIndex(await load()),path.join(root.path,args.path)):await snapshot(root,args.path)
        check()
        const page=readPage(current,args)
        return chart?{...page,format:'svg',size:current.bytes.length}:page
      }
      if(name==='studio_apply'){
        const request=structuredClone(args)
        return await files.serialize(key,()=>{check();return apply(root,request,ctx,check)})
      }
      fail('Unknown operation.')
    }catch(error){
      if(error.message?.startsWith('STUDIO:'))throw error
      fail('Operation unavailable. Check permissions and file format.')
    }
  }
  async function lookup(ctx,operationId){
    ctx.check()
    if(!ctx.id||!operationId||ctx.signal?.aborted)return
    const item=(await load()).find(x=>x.owner===ctx.id&&x.operationId===operationId)
    const root=item&&ctx.roots.find(r=>r.id===item.root.id&&r.path===item.root.path&&rootKey(r)===rootKey(item.root))
    if(!root)return
    await boundRoot(root)
    ctx.check()
    if(ctx.signal?.aborted)return
    // History and recovery paths are owner-only, including after a restart.
    return {id:item.id,operationId,status:item.status,count:item.steps.length,at:item.at}
  }
  return {run,history,rollback,lookup,chartImage}
}
module.exports={createStudioFiles,identifyRoot}
