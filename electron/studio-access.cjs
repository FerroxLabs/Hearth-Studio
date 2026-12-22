// Owner decisions stay in the desktop process. Only the public configuration
// identifier and a fresh proof of its local key can select a remembered policy.
const path=require('node:path')
const fs=require('node:fs/promises')
const {randomUUID,createHash}=require('node:crypto')
const {createStudioFiles,identifyRoot}=require('./studio-files.cjs')
const {tools}=require('./studio-tools.cjs')
const {validate,runM2}=require('./agent-m2.cjs')
const m3=require('./agent-m3.cjs')
const modes=['full','supervised','read-only']
const record='studio-authority'
const rootsForUI=roots=>roots.map(({id,path})=>({id,path}))
const unavailable=()=>Error('Studio access ended. Check the connection in Hearth.')
const match=(a,b)=>a&&b&&a.configId===b.configId&&a.fingerprint===b.fingerprint
function assertRoot(a,b){
  if(!a||a.path!==b.path||a.dev!==b.dev||a.ino!==b.ino||a.birthtimeMs!==b.birthtimeMs)
    throw Error('Folder changed. Choose it again in Hearth.')
}
function safeError(e){
  const message=e?.message??''
  if(message.startsWith('STUDIO:'))return message
  if(message==='Column names must be unique.')return 'STUDIO: Ambiguous column names. Use distinct headers.'
  if(message==='A header row with named columns is required.'||message==='This file has one column. Check its delimiters in Source.')return 'STUDIO: '+message
  if(/^M[23]_DATA: /.test(message))return 'STUDIO: '+message.slice(9)
  if(/^M[23]_LIMIT: /.test(message))return 'STUDIO: Reduce the input size or number of groups.'
  if(/^M[23]_INPUT: /.test(message))return 'STUDIO: Check tool arguments, column types and ranges.'
  return 'Studio operation unavailable. Check access and arguments.'
}

// Resolve against this file revision only. Never guess between multiple columns.
function tableOptions(options,columns){
  const resolve=reference=>{
    const normalized=reference.trim().toLowerCase()
    const matches=columns.filter(c=>c.id===normalized||c.label.trim().toLowerCase()===normalized)
    if(!normalized||matches.length!==1){
      const why=matches.length>1?'Ambiguous column':'Unknown column'
      throw Error('STUDIO: '+why+'. Use studio_describe_table to choose a unique header or column ID. Rename conflicting headers.')
    }
    return matches[0].id
  }
  const result={...options}
  for(const field of ['measure','group','column','split'])if(field in options)result[field]=resolve(options[field])
  for(const field of ['filter','sort'])if(options[field])result[field]={...options[field],column:resolve(options[field].column)}
  if(options.columns)result.columns=options.columns.map(resolve)
  return result
}
const bytes=value=>Buffer.byteLength(JSON.stringify(value))

async function readMany(files,args,context){
  const entries=[]
  let size=0,i=args.cursor??0
  if(i>=args.paths.length)throw Error('STUDIO: Invalid page cursor.')
  // Bound concurrent filesystem work and preserve the requested order.
  // Stop filling a page before the transport size or watchdog is reached.
  const deadline=performance.now()+9000
  outer:while(i<args.paths.length){
    context.check()
    const pages=await Promise.all(args.paths.slice(i,i+8).map(path=>
      files.run('studio_read',{folder:args.folder,path},context)))
    for(const page of pages){
      const entry=page.nextCursor===null?page:{path:page.path,revision:page.revision,requiresRead:true}
      size+=bytes(entry)
      if(size>300000){
        if(!entries.length){
          entries.push({path:page.path,revision:page.revision,requiresRead:true})
          i++
        }
        break outer
      }
      entries.push(entry)
      i++
    }
    if(performance.now()>=deadline)break
  }
  return {entries,nextCursor:i<args.paths.length?i:null}
}

async function analyze(files,name,args,context,canonical){
  const {folder,path:file,revision,...options}=args
  const page=await files.run('studio_read',{folder,path:file,revision},context)
  let text=page.text
  if(page.nextCursor!==null){
    const extra=await files.run('studio_read',{folder,path:file,revision:page.revision,cursor:page.nextCursor},context)
    if(extra.nextCursor!==null||text.length+extra.text.length>250000)throw Error('STUDIO: Input exceeds complete analysis limits. Use paged reads.')
    text+=extra.text
  }
  const table=/\.(csv|tsv)$/i.test(file)
  const tool=name.slice('studio_'.length)
  const tabular=!tool.includes('document')&&tool!=='get_outline'
  if(tabular!==table)throw Error('STUDIO: Choose the matching document or table operation.')
  const grant={id:'source',name:path.basename(file),client:context.id,text,start:0,end:text.length,
    actions:['read','describe_table','aggregate_rows',tool],revision:0,expiresAt:Number.MAX_SAFE_INTEGER,
    ...(table?{grantType:'rows'}:{})}
  const engine=require('./agent-data.bundle.cjs')
  const projection=table?engine.approvedRows(text,/\.tsv$/i.test(file)?'tsv':'csv'):undefined
  const resolved=table?tableOptions(options,projection.columns):options
  if(canonical)Object.assign(canonical,{folder,path:file,...resolved})
  const input={...resolved,grantId:grant.id}
  const data=m3.tools.some(t=>t.name===tool)
    ?await m3.run(tool,input,{access:id=>id===grant.id?grant:undefined})
    :await runM2(tool,input,{waves:['A','B'],client:context.id,getGrant:id=>id===grant.id?grant:undefined,
      datasets:()=>({...projection,client:context.id,grantId:grant.id,revision:0}),
      dataOperation:engine.dataOperation})
  if(tool==='build_table_report'){
    data.revision=page.revision
    data.markdown=data.markdown.replace(' · revision 0.', ' · revision '+page.revision+'.')
  }
  return {path:file,revision:page.revision,data}
}

function createStudioAccess({records,profile,isOpen,pick,confirm,open,write=fn=>fn()}){
  const files=createStudioFiles({records,isOpen})
  const clients=new Map(),saved=new Map(),selected=new Map(),blocked=new Set()
  // Only explicitly remembered Full sessions may finish an already submitted
  // batch when a host retires its stdio process. Never replay an operation.
  const ongoing=new Map()
  function interrupt(key){
    const tasks=ongoing.get(key)
    if(tasks)for(const op of tasks.values())op.controller.abort()
    ongoing.delete(key)
  }
  function operations(c){
    if(!c.policy?.reconnect||c.policy.mode!=='full')return c.operations
    const key=c.studio.configId
    if(!ongoing.has(key))ongoing.set(key,new Map())
    return ongoing.get(key)
  }
  let dropPeer,notify=()=>{}
  const stopFile=key=>path.join(profile,'studio-stop-'+createHash('sha256').update(key).digest('hex'))
  async function blockResume(key){
    blocked.add(key)
    const fd=await fs.open(stopFile(key),'wx',0o600).catch(e=>{if(e.code!=='EEXIST')throw e})
    if(fd)try{await fd.sync()}finally{await fd.close()}
  }
  async function stopped(key){
    try{await fs.lstat(stopFile(key));return true}
    catch(e){return e.code!=='ENOENT'}
  }
  let error,history=[],loaded=false,queue=Promise.resolve(),generation=0
  function serial(fn){
    const job=queue.then(fn,fn)
    queue=job.catch(()=>{})
    return job
  }
  async function refreshHistory(){
    try{history=(await files.history()).slice(0,100)}
    catch{error='Studio history is unavailable. Restore access to the profile before writing.'}
  }
  async function restore(){
    if(loaded)return
    try{
      const policies=JSON.parse(await records.load(record)??'[]')
      if(!Array.isArray(policies)||policies.some(p=>!p||!modes.includes(p.mode)||!Array.isArray(p.roots)||!p.roots.length||
        typeof p.fingerprint!=='string'||typeof p.configId!=='string'||typeof p.reconnect!=='boolean'))throw unavailable()
      for(const p of policies)if(!blocked.has(p.configId))saved.set(p.configId,p)
      loaded=true
    }catch{error='Saved access unavailable. Automatic reconnection is off.'}
    await refreshHistory()
  }
  function close(client){
    const c=clients.get(client)
    if(!c)return
    clients.delete(client)
    c.controller.abort()
  }
  function pause(){
    generation++
    for(const key of ongoing.keys())interrupt(key)
    for(const id of clients.keys())close(id)
    selected.clear()
  }
  function attach({id,name,studio},policy){
    const client={id,name,studio,policy,analyses:new Map(),controller:new AbortController(),operations:new Map()}
    clients.set(id,client)
    return client
  }
  async function resume(peer){
    const {studio}=peer
    const p=saved.get(studio.configId)
    if(!loaded||blocked.has(studio.configId)||!match(p,studio)||!p.reconnect)return false
    const c=attach(peer)
    try{
      if(await stopped(p.configId))throw unavailable()
      for(const root of p.roots)assertRoot(root,await identifyRoot(root.path,profile))
      if(clients.get(peer.id)!==c||saved.get(p.configId)!==p||blocked.has(p.configId))throw unavailable()
      c.policy=p
      return true
    }catch{close(peer.id);return false}
  }
  function activity(id){
    const c=clients.get(id)
    if(!c)return {}
    const running=[...operations(c).values()].find(op=>op.result.status==='running')
    return {review:!!running?.review,running:running?'Writing files':undefined}
  }
  function clientStatus(id){
    const c=clients.get(id)
    if(!c)return
    const p=c.policy,prior=saved.get(c.studio.configId)
    const known=match(prior,c.studio)?prior:undefined
    return {...c.studio,mode:p?.mode,roots:rootsForUI(p?.roots??known?.roots??[]),
      remember:!!known,reconnect:!!known?.reconnect}
  }
  function status(){
    return {toolCount:tools.length,saved:[...saved.values()].map(p=>({id:p.configId,name:p.name,mode:p.mode,roots:rootsForUI(p.roots),reconnect:p.reconnect&&!blocked.has(p.configId),running:[...(ongoing.get(p.configId)?.values()??[])].some(o=>o.result.status==='running')})),history,error}
  }
  async function persist(next){
    if(!loaded)throw unavailable()
    await records.store(record,JSON.stringify([...next.values()]))
  }
  async function pickStudioFolder(){
    const ticket=generation
    const directory=await pick()
    if(!directory)return null
    const root=await identifyRoot(directory,profile)
    if(ticket!==generation)throw unavailable()
    for(const [id,existing] of selected)if(existing.path===root.path&&existing.ino===root.ino)return {id,path:root.path}
    if(selected.size>=100)throw Error('Restart access before selecting more locations.')
    root.id=randomUUID()
    selected.set(root.id,root)
    return {id:root.id,path:root.path}
  }
  function authorizeStudio(id,policy){
    const c=clients.get(id)
    return serial(async()=>{
      if(!c||clients.get(id)!==c||!modes.includes(policy?.mode)||
        !Array.isArray(policy.folderIds)||!policy.folderIds.length||policy.folderIds.length>100||
        typeof policy.remember!=='boolean'||typeof policy.reconnect!=='boolean'||(policy.reconnect&&!policy.remember))throw unavailable()
      const key=c.studio.configId,prior=saved.get(key)
      if(prior&&!match(prior,c.studio))throw Error('The local identity changed. Forget the old connection before pairing again.')
      const roots=[]
      for(const folderId of new Set(policy.folderIds)){
        const root=selected.get(folderId)??c.policy?.roots.find(r=>r.id===folderId)??prior?.roots.find(r=>r.id===folderId)
        if(!root)throw unavailable()
        assertRoot(root,await identifyRoot(root.path,profile))
        roots.push(root)
      }
      const p={...c.studio,name:c.name,mode:policy.mode,roots,reconnect:policy.reconnect}
      const detail=[...roots.map(r=>r.path),policy.mode==='full'?'This client can read, create, replace and delete supported files without further prompts.':
        policy.mode==='supervised'?'Reading is automatic. You review writes.':'Read and analyze only.',
        policy.reconnect?'This local configuration can reconnect automatically. In Full mode submitted batches continue after a client exits.':'New connections require approval.',
        'Other processes running as your OS account may use the same local configuration.'].join('\n')
      if(!await confirm('Allow '+p.mode+' access for '+p.name+'?',detail)||clients.get(id)!==c)throw unavailable()
      interrupt(key)
      for(const other of [...clients.values()])if(other!==c&&other.studio.configId===key)dropPeer(other.id)
      c.controller.abort()
      c.policy=undefined
      c.operations.clear()
      c.analyses.clear()
      c.controller=new AbortController()
      const next=new Map(saved)
      if(policy.remember)next.set(key,p)
      else next.delete(key)
      if(policy.remember||prior){
        try{
          await blockResume(key)
          if(clients.get(id)!==c)throw unavailable()
          await persist(next)
          if(clients.get(id)!==c)throw unavailable()
          if(policy.remember)await fs.rm(stopFile(key),{force:true})
          if(clients.get(id)!==c){await blockResume(key);throw unavailable()}
        }catch(e){
          error='Access update interrupted. Check saved permissions before reconnecting.'
          throw e
        }
      }
      if(policy.remember)saved.set(key,p)
      else saved.delete(key)
      blocked.delete(key)
      c.policy=p
      notify()
    })
  }
  function forget(key,disconnect){
    interrupt(key)
    blocked.add(key)
    for(const c of [...clients.values()])if(c.studio.configId===key)disconnect(c.id)
    return serial(async()=>{
      try{
        // A direct stop must survive an unavailable sealed record.
        await blockResume(key)
        const next=new Map(saved)
        next.delete(key)
        await persist(next)
        saved.delete(key)
      }
      catch{error='Stopped for now. Saved access may return on restart. Unlock the profile and retry Forget.';throw Error(error)}
    })
  }
  function api(disconnect,changed){
    notify=changed??notify
    dropPeer=disconnect
    return {pickStudioFolder,authorizeStudio,
      stopStudio:id=>{
        const c=clients.get(id)
        if(!c)throw unavailable()
        return forget(c.studio.configId,disconnect)
      },
      forgetStudio:key=>{
        if(!saved.has(key)&&!blocked.has(key))throw unavailable()
        return forget(key,disconnect)
      },
      rollbackStudio:async id=>{
        const item=history.find(x=>x.id===id)
        if(!item||!await confirm('Restore the previous files?',item.name+' · '+item.count+' changes. Later edits will be preserved. If a prior interruption left ownership uncertain, keep the current target and recover the prior contents as a separate copy.'))return
        try{await write(()=>files.rollback(id))}finally{await refreshHistory()}
      }}
  }
  async function run(id,name,args,track){
    const c=clients.get(id)
    if(!c)throw unavailable()
    const tool=tools.find(t=>t.name===name)
    if(!tool||!validate(tool.inputSchema,args))throw Error('Invalid Studio arguments.')
    const p=c.policy
    if(!p)return {status:'needs_access'}
    const check=()=>{if(clients.get(id)!==c||c.controller.signal.aborted||c.policy!==p)throw unavailable()}
    check()
    if(name==='studio_status')return {status:'ready',mode:p.mode,folders:p.roots.map(r=>({id:r.id,name:path.basename(r.path)}))}
    const key=args.operationId
    const tasks=operations(c)
    const ctx={id:p.configId+':'+p.fingerprint,name:c.name,mode:p.mode,roots:p.roots,check,signal:c.controller.signal}
    if(name==='studio_operation'||name==='studio_cancel'){
      const op=tasks.get(key)
      if(!op&&name==='studio_operation'){
        const stored=await files.lookup(ctx,key)
        check()
        if(stored)return stored
      }
      if(!op)throw Error('Unknown Studio operation.')
      if(name==='studio_cancel'&&op.result.status==='running')op.controller.abort()
      return op.result
    }
    if(name==='studio_open'){
      if(!open)throw unavailable()
      const item=await files.run('studio_read',args,ctx)
      check()
      if(item.format==='svg')throw Error('STUDIO: Open the Markdown report to view its chart.')
      const file=path.join(p.roots.find(r=>r.id===args.folder).path,args.path)
      let reply
      try{reply=await open(file,item.revision,ctx.signal)}
      catch(error){throw Error(safeError(error))}
      check()
      if(reply?.status!=='opened'||reply.revision!==item.revision)
        throw Error('STUDIO: The editor did not confirm the requested revision.')
      return {status:'opened',revision:item.revision}
    }
    if(name==='studio_apply'){
      if(p.mode==='read-only')throw Error('Read-only connection.')
      const hash=createHash('sha256').update(JSON.stringify(args)).digest('hex')
      const prior=tasks.get(key)
      if(prior){
        if(prior.hash!==hash)throw Error('Operation ID already used.')
        return prior.result
      }
      if([...tasks.values()].some(op=>op.result.status==='running'))throw Error('Wait for the current batch to finish.')
      if(tasks.size>=100)tasks.delete(tasks.keys().next().value)
      const used=new Map(c.analyses)
      const targets=new Map(args.changes.map(change=>[JSON.stringify([args.folder,change.path]),change]))
      const inputs=new Map()
      const charts=[]
      for(const change of args.changes){
        if(change.kind==='write'&&/\.svg$/i.test(change.path))throw Error('Use kind chart with a saved CSV or TSV source, revision, measure and group. Raw SVG writes are unsupported.')
        if(change.kind==='chart'){
          if(!change.chart||change.text!==undefined||change.revision!==undefined)throw Error('Provide a chart source, not SVG text.')
          const {folder,path,revision}=change.chart
          if(targets.has(JSON.stringify([folder,path])))throw Error('Keep chart inputs separate from outputs.')
          charts.push({folder,path,revision})
        }else if(change.chart!==undefined)throw Error('Choose kind chart for a chart source.')
      }
      for(const source of [...used.values(),...(args.sources??[]),...charts]){
        const key=JSON.stringify([source.folder,source.path])
        if(targets.has(key)){
          if(targets.get(key).revision!==source.revision)throw Error('Conflicting input and replacement revisions.')
          continue
        }
        if(inputs.has(key)&&inputs.get(key).revision!==source.revision)throw Error('Refresh the calculation for this source.')
        inputs.set(key,source)
      }
      if(inputs.size>300)throw Error('Too many source revisions for a single batch.')
      const batch={...args,sources:[...inputs.values()]}
      const controller=new AbortController()
      const op={controller,hash,result:{operationId:key,status:'running'}}
      tasks.set(key,op)
      if(p.reconnect&&p.mode==='full')ctx.check=()=>{
        if(saved.get(p.configId)!==p||blocked.has(p.configId)||controller.signal.aborted)throw unavailable()
      }
      ctx.signal=controller.signal
      ctx.review=async summary=>{
        check()
        if(controller.signal.aborted)return false
        const root=p.roots.find(r=>r.id===args.folder)
        op.review=true
        notify()
        try{return await confirm('Review changes from '+c.name,root.path+'\n'+summary)}
        finally{op.review=false;notify()}
      }
      notify()
      void Promise.resolve().then(()=>write(async()=>{
        if(charts.length){
          batch.changes=[]
          for(const change of args.changes){
            if(change.kind!=='chart'){batch.changes.push(change);continue}
            ctx.check()
            const {data}=await analyze(files,'studio_preview_chart',change.chart,ctx)
            batch.changes.push({kind:'chart',path:change.path,text:data.svg})
          }
        }
        return files.run(name,batch,ctx)
      })).then(value=>{
        for(const [key,item] of used)if(c.analyses.get(key)===item)c.analyses.delete(key)
        op.result=bytes(value)>300000?{id:value.id,status:value.status,count:value.count,operationId:key}:value
      }).catch(e=>{
        op.result={operationId:key,status:'failed',message:safeError(e)}
      }).finally(async()=>{
        track('Studio batch '+op.result.status)
        notify()
        await refreshHistory()
      })
      return op.result
    }
    try{
      const canonical={}
      const value=await (name==='studio_read_many'?readMany(files,args,ctx):
        ['studio_list','studio_read'].includes(name)?files.run(name,args,ctx):analyze(files,name,args,ctx,canonical))
      check()
      if(value?.data&&value.revision){
        const key=JSON.stringify([name,Object.entries(canonical).sort()])
        if(c.analyses.size>=300&&!c.analyses.has(key))throw Error('STUDIO: Complete the current analysis batch first.')
        c.analyses.set(key,{folder:args.folder,path:args.path,revision:value.revision})
      }
      if(bytes(JSON.stringify(value))>900000)throw Error('STUDIO: Reduce the requested data size.')
      return value
    }catch(e){throw Error(safeError(e))}
  }
  const working=()=>[...ongoing.values()].some(tasks=>[...tasks.values()].some(op=>op.result.status==='running'))
  return {working,restore,attach,close,pause,resume,clientStatus,status,api,run,activity,ticket:id=>clients.get(id)?.controller}
}
module.exports={createStudioAccess}
