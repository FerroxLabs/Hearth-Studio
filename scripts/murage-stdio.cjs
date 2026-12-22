// Murage needs public MCP discovery before interactive pairing can finish.
// Never queue a tool call. Hearth still owns pairing and every document grant.
const fs=require('node:fs')
const path=require('node:path')
const net=require('node:net')
const {spawn}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const {protocols,tools}=require('../electron/mcp-contract.json')
const {m2Tools}=require('../electron/agent-m2.cjs')
const m3=require('../electron/agent-m3.cjs')
const serverInfo={name:'Hearth Studio',version:require('../package.json').version}
const helper=path.resolve(__dirname,'../release-0.1.59/murage-pairing')
const max=1024*1024

function display(code,executable=helper){
  const child=spawn(executable,[],{stdio:['pipe','ignore','ignore']})
  child.stdin.on('error',()=>{})
  child.stdin.end(code+'\n')
  return child
}

function lines(stream,receive,stop,side){
  let buffer=Buffer.alloc(0)
  stream.on('data',chunk=>{
    let start=0
    try{
      while(start<chunk.length){
        const end=chunk.indexOf(10,start)
        const part=chunk.subarray(start,end<0?chunk.length:end)
        if(buffer.length+part.length>=max)return stop(side+'-oversize')
        buffer=buffer.length?Buffer.concat([buffer,part]):part
        if(end<0)return
        const value=JSON.parse(new TextDecoder('utf8',{fatal:true}).decode(buffer))
        buffer=Buffer.alloc(0)
        receive(value)
        start=end+1
      }
    }catch{stop(side+'-invalid')}
  })
  stream.on('error',()=>stop(side+'-error'))
  stream.on('end',()=>stop(side+'-end'))
}

// Operator opt-in only. Four exclusive, owner-only files at most per rehearsal.
// Only fixed lifecycle labels cross this boundary, never frames or errors.
function diagnostics(){
  const dir=path.join(__dirname,'../release-0.1.59/murage-check')
  try{
    const stat=fs.lstatSync(dir)
    if(!stat.isDirectory()||stat.uid!==process.getuid()||(stat.mode&0o777)!==0o700)return
    for(let slot=1;slot<=4;slot++){
      let fd
      try{fd=fs.openSync(path.join(dir,slot+'.events'),'wx',0o600)}
      catch(error){if(error.code==='EEXIST')continue;return}
      const seen=new Set()
      return label=>{
        if(seen.has(label))return
        seen.add(label)
        try{fs.writeSync(fd,label+'\n')}catch{/* Diagnostic failure must not change transport behavior. */}
      }
    }
  }catch{/* No diagnostic directory in normal use. */}
}

// A Murage turn owns its child. Discovery must finish immediately, but its
// first list may wait for the operator. Never retain or replay a tool payload.
function serveTurn(input,output,socket,show,mark,waves=[]){
  return serve(input,output,socket,show,mark,true,waves)
}

function serve(input,output,socket,show=display,mark=()=>{},turn=false,waves=[],connectOnList,label='Murage'){
  if(!Array.isArray(waves)||waves.some(w=>!['A','B','C','D'].includes(w))||(waves.includes('D')&&waves.join('')!=='ABCD')||new Set(waves).size!==waves.length)throw Error('Invalid tool waves.')
  const extensions=[...waves].sort()
  const inventory=[...tools,...m2Tools(extensions)]
  const expanded=extensions.includes('D')
  if(expanded)inventory.push(...m3.tools)
  const experimental=extensions.length?{hearth:{version:expanded?'3.0':'2.0',waves:extensions,job:true}}:undefined
  function matchesNegotiation(result){
    const negotiated=result.capabilities?.experimental?.hearth
    if(!experimental)return negotiated===undefined
    return negotiated?.version===experimental.hearth.version&&negotiated.job===true&&Array.isArray(negotiated.waves)&&
      JSON.stringify(negotiated.waves)===JSON.stringify(extensions)
  }
  let stopped=false,challenge=false,paired=false,protocol,initializing=false,ready=false,popup
  let since=Date.now(),count=0
  const internal=randomUUID()
  const calls=new Set()
  let dialing=false,waits=0,canRetry=false,waiting,probe,deadline,expiry,retry,serial=0
  function announce(until,expired=false,cancelled=false){
    write(socket,{jsonrpc:'2.0',method:'notifications/hearth/share_wait',params:{until,expired,...(cancelled&&connectOnList?{cancelled:true}:{})}})
  }
  function beginSharing(){
    // Pairing and backend startup have their own deadlines. Start the user's
    // sharing window only once both sides are ready for this list request.
    if(!ready||waiting===undefined||expiry!==undefined)return
    deadline=performance.now()+90000
    expiry=setTimeout(expire,90000)
    announce(Date.now()+90000)
    pollList()
  }
  function clearWait(expired=false,cancelled=false){
    if(expiry!==undefined&&!stopped)announce(0,expired,cancelled)
    clearTimeout(expiry)
    clearTimeout(retry)
    waiting=probe=expiry=undefined
  }
  function expire(){
    if(waiting===undefined)return
    const id=waiting
    canRetry=waits===1
    clearWait(true)
    mark('list-timeout')
    const elapsedMs=Math.round(performance.now()-(deadline-90000))
    const message=canRetry
      ? 'Still paired. The sharing wait ended. One further wait is available in this turn.'
      : 'The list wait ended. Check active access in Hearth. No further wait is available in this turn.'
    const data={status:'sharing_timeout',elapsedMs:connectOnList?elapsedMs:Math.max(90000,elapsedMs),retryAvailable:canRetry}
    write(output,{jsonrpc:'2.0',id,error:{code:-32000,message:connectOnList?'No shared list received within '+Math.round(elapsedMs/1000)+' seconds. '+message:message,data}})
  }
  function pollList(){
    if(stopped||!ready||waiting===undefined||probe!==undefined)return
    if(performance.now()>=deadline)return expire()
    probe=internal+':'+(++serial)
    write(socket,{jsonrpc:'2.0',id:probe,method:'tools/call',params:{name:'list_shared_documents',arguments:{}}})
  }
  function listResult(frame){
    // Private probe IDs never appear in client replies, even after cancellation.
    if(waiting===undefined||frame.id!==probe)return
    if(performance.now()>=deadline)return expire()
    probe=undefined
    const content=frame.result?.content
    if(frame.error||frame.result?.isError||!Array.isArray(content)||content.length!==1||
       content[0]?.type!=='text'||typeof content[0].text!=='string')return stop('backend-invalid')
    const grants=JSON.parse(content[0].text)
    if(!Array.isArray(grants)||grants.some(g=>!g||typeof g.id!=='string'||
       !Array.isArray(g.actions)||!g.actions.includes('list')||'text' in g))return stop('backend-invalid')
    if(!grants.length){
      retry=setTimeout(pollList,500)
      return
    }
    const id=waiting
    clearWait()
    mark('list-shared')
    write(output,{jsonrpc:'2.0',id,result:{content:[{type:'text',text:content[0].text}]}})
  }
  mark('started')
  let timer=connectOnList?undefined:setTimeout(()=>stop('challenge-timeout'),5000)
  function stop(reason='stopped'){
    if(stopped)return
    stopped=true
    clearWait()
    mark(reason)
    clearTimeout(timer)
    popup?.kill()
    input.destroy()
    socket.destroy()
  }
  function write(stream,value){
    if(stopped)return
    const line=JSON.stringify(value)+'\n'
    if(!stream.writable||stream.writableLength>max||Buffer.byteLength(line)>max)return stop(stream===output?'client-write':'backend-write')
    stream.write(line)
  }
  function initialize(){
    if(!paired||!protocol||initializing||ready)return
    initializing=true
    clearTimeout(timer)
    mark('backend-init')
    timer=setTimeout(()=>stop('backend-timeout'),5000)
    write(socket,{jsonrpc:'2.0',id:internal,method:'initialize',params:{protocolVersion:protocol,capabilities:experimental?{experimental}:{},clientInfo:{name:label,version:'local'}}})
  }
  function request(rpc){
    if(stopped)return
    if(Date.now()-since>=1000){since=Date.now();count=0}
    if(++count>32||rpc?.jsonrpc!=='2.0'||typeof rpc.method!=='string')return stop('client-invalid-or-rate')
    const {id,method}=rpc
    if(id===undefined){
      if(method==='notifications/cancelled'&&waiting!==undefined&&rpc.params?.requestId===waiting){
        canRetry=!!connectOnList && extensions.length>0 && waits===1
        clearWait(false,true)
        mark('list-cancelled')
      }
      return
    }
    if((typeof id!=='string'&&!Number.isSafeInteger(id))||String(id).startsWith(internal)||
       id===waiting||calls.has(id))return stop('client-id')
    const reply=result=>write(output,{jsonrpc:'2.0',id,result})
    const fail=(message,code=-32000)=>write(output,{jsonrpc:'2.0',id,error:{code,message}})
    if(method==='ping')return reply({})
    if(method==='initialize'){
      if(protocol||!protocols.includes(rpc.params?.protocolVersion)){mark('init-refused');return fail('Unsupported or duplicate initialization.',-32602)}
      mark('init')
      protocol=rpc.params.protocolVersion
      reply({protocolVersion:protocol,capabilities:{tools:{},...(experimental?{experimental}:{})},serverInfo,instructions:extensions.length
        ? 'Call list_shared_documents first. During this turn the user selects a passage or table, chooses permissions and clicks Add to job for each source, then Start job. Table reports and statistics require both reading and calculation. Manual grants have no timer. Timed grants expire. Disconnect ends all access. The list returns scoped grant IDs, names and actions. A preview reference uses its id as previewId. A draft reference grants create_draft only, with its id as grantId. It requires no source file. Markdown, text, CSV or TSV drafts open unsaved after review. Work within this turn. Queued changes still require human review. Check operation status before claiming a change or ending the turn. Never request the code or use screen access.'
        : turn
        ? 'Call list_shared_documents first. The user pairs in Hearth and then has 90 seconds to share. On the first sharing timeout retry the list once in this turn. Use read_range with the returned grant ID in this same turn. Never request the code or use screen access.'
        : 'Pair Murage in Hearth Local MCP before using tools. Share a selection separately.'})
      return initialize()
    }
    if(!protocol)return fail('Initialize first.')
    if(method==='tools/list'){mark('discovery');return reply({tools:inventory})}
    if(method!=='tools/call')return fail('Method not found',-32601)
    if(turn&&rpc.params?.name==='list_shared_documents'){
      const args=rpc.params.arguments
      if(args!==undefined&&(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).length))
        return fail('List takes no arguments.',-32602)
      if(waiting!==undefined)return fail('A sharing request is already pending.')
      if(waits===0||canRetry){
        canRetry=false
        waits++
        waiting=id
        mark(waits===1?'list-wait':'list-retry')
        if(connectOnList&&!dialing){
          dialing=true
          timer=setTimeout(()=>stop('challenge-timeout'),5000)
          connectOnList()
        }
        return beginSharing()
      }
    }
    mark(ready?'call':'early-call')
    if(!ready)return fail(connectOnList?'Hearth is waiting for local pairing and permission to share.':'Pair Murage in Hearth Local MCP, grant a selection, then try again.')
    if(extensions.length&&!inventory.some(tool=>tool.name===rpc.params?.name))return fail('Tool unavailable.',-32602)
    if(calls.size>=10)return fail('Too many active requests.')
    calls.add(id)
    write(socket,rpc)
  }
  socket.once('connect',()=>write(socket,{type:'pair',name:label}))
  socket.once('close',()=>stop('backend-close'))
  output.once('error',()=>stop('output-error'))
  input.once('close',()=>stop('client-close'))
  lines(socket,frame=>{
    if(stopped)return
    if(!challenge){
      if(frame?.type!=='challenge'||typeof frame.code!=='string'||!/^\d{6}$/.test(frame.code))return stop('challenge-invalid')
      challenge=true
      clearTimeout(timer)
      mark('challenge')
      timer=setTimeout(()=>stop(paired?'client-init-timeout':'pair-timeout'),60000)
      popup=show(frame.code)
      popup.once('error',()=>stop('prompt-error'))
      if(!connectOnList)lines(input,request,stop,'client')
      return
    }
    if(!paired){
      if(frame?.type!=='paired'||!frame.id)return stop('pair-invalid')
      paired=true
      mark('paired')
      popup.kill()
      popup=undefined
      return initialize()
    }
    if(!ready){
      const r=frame?.result
      if(!initializing||frame.jsonrpc!=='2.0'||frame.id!==internal||r?.protocolVersion!==protocol||
        r.serverInfo?.name!==serverInfo.name||r.serverInfo.version!==serverInfo.version||!r.capabilities?.tools||!matchesNegotiation(r))return stop('backend-mismatch')
      clearTimeout(timer)
      write(socket,{jsonrpc:'2.0',method:'notifications/initialized'})
      if(stopped)return
      ready=true
      mark('ready')
      return beginSharing()
    }
    if(frame?.jsonrpc!=='2.0'||frame.id===internal)return stop('backend-invalid')
    if(typeof frame.id==='string'&&frame.id.startsWith(internal+':'))return listResult(frame)
    if(!calls.delete(frame.id))return stop('backend-invalid')
    write(output,frame)
  },stop,'backend')
  if(connectOnList)lines(input,request,stop,'client')
  return stop
}

// Workspace discovery is static. Each native connection has its own handshake,
// request IDs and pending replies. Never carry an invocation across connections.
function serveWorkspace(input,output,{resolve,connect,show,label,identity,waitForSetup=false}){
  const waves=['A','B','C','D']
  const hearth=identity?{version:'4.0',waves,studio:2}:{version:'3.0',waves,job:true,workspace:1}
  const capabilities={tools:{},experimental:{hearth}}
  const inventory=identity?require('../electron/studio-tools.cjs').tools:[...tools,...m2Tools(waves),...m3.tools,...require('../electron/agent-workspace.cjs').tools]
  const instructions=identity?[
    'Hearth Studio supports direct operations within owner-authorized locations. Tool discovery also works offline.',
    'The first operation verifies the local bridge. A remembered connection can run it immediately.',
    'Use studio_status for setup. Keep the connection open while the owner pairs and grants folder access in Hearth. Never request a code.',
    'pairing_required and needs_access mean setup is incomplete. resubmit_required means access is ready but the requested operation has not run.',
    'On interruption check the outcome before retrying a mutation. The bridge never replays submitted operations.'
  ].join(' '):[
    'Inventory describes supported tools even while Hearth is offline. The first call starts local pairing.',
    'pairing_required means the call did not run. The owner verifies the challenge in Hearth. No call is replayed.',
    'After workspace pairing, list_shared_documents returns current connection permissions even while idle.',
    'Use current grant IDs directly. Keep operation IDs unique across jobs on this connection. With the draft grant, create_draft opens a new unsaved draft automatically.',
    'Use request_job only for missing or changed access. Leave time for approval and check job_status before listing again.',
    'Edits, saves and exports require user review. A queued result is pending. On interruption verify the outcome in Hearth before retrying.',
    'end_job cancels pending actions and rotates grant IDs. List again to reuse unchanged approved scopes on this connection.',
    'New connections require fresh approval and inherit no permissions.'
  ].join(' ')
  let stopped=false,protocol,peer,since=Date.now(),count=0
  function stop(){
    if(stopped)return
    stopped=true
    if(peer)drop(peer)
    input.destroy()
  }
  function send(stream,value){
    const line=JSON.stringify(value)+'\n'
    if(stopped)return
    if(!stream.writable||stream.writableLength>max||Buffer.byteLength(line)>max)return stop()
    stream.write(line)
  }
  function state(id,status){
    const data={status}
    send(output,{jsonrpc:'2.0',id,result:{content:[{type:'text',text:JSON.stringify(data)}],structuredContent:data}})
  }
  function drop(current){
    if(current!==peer)return
    peer=undefined
    clearTimeout(current.timer)
    clearTimeout(current.probeTimer)
    if(current.setup)state(current.setup.id,'interrupted')
    current.popup?.kill()
    current.socket.destroy()
    if(current.first)state(current.first.id,'interrupted')
    for(const id of current.calls)state(id,'interrupted')
  }
  function start(rpc){
    let descriptor
    try{descriptor=resolve()}catch{return 'unavailable'}
    if(JSON.stringify(descriptor.waves)!==JSON.stringify(waves))return 'configuration_changed'
    let signer
    if(identity){
      try{signer=identity()}catch{return 'identity_unavailable'}
    }
    let socket
    try{socket=connect(descriptor.endpoint)}catch{return 'unavailable'}
    const current=peer={socket,first:identity?rpc:undefined,calls:new Set(),phase:'connecting',init:randomUUID()}
    const close=()=>drop(current)
    function deadline(ms){
      clearTimeout(current.timer)
      current.timer=setTimeout(close,ms)
    }
    function probeAccess(){
      if(peer!==current||!current.setup)return
      current.probing=true
      send(socket,{jsonrpc:'2.0',id:current.init+':status',method:'tools/call',params:{name:'studio_status',arguments:{}}})
    }
    function finishSetup(result){
      clearTimeout(current.timer)
      clearTimeout(current.probeTimer)
      const {id,statusOnly}=current.setup
      current.setup=undefined
      current.phase='ready'
      if(!result)return state(id,'needs_access')
      if(!statusOnly)return state(id,'resubmit_required')
      send(output,{jsonrpc:'2.0',id,result})
    }
    deadline(5000)
    socket.once('close',close)
    socket.once('connect',()=>{
      if(current!==peer)return
      if(identity){
        current.phase='nonce'
        send(socket,{type:'pair',name:label,studio:{configId:signer.configId,publicKey:signer.publicKey}})
      }else{
        current.phase='challenge'
        send(socket,{type:'pair',name:label,workspace:1})
      }
    })
    lines(socket,frame=>{
      if(current!==peer)return
      if(current.phase==='nonce'){
        if(frame?.type!=='nonce')return close()
        current.phase='verifying'
        return send(socket,{type:'proof',proof:signer.prove(label,frame.nonce)})
      }
      if(current.phase==='challenge'||(current.phase==='verifying'&&frame?.type==='challenge')){
        if(frame?.type!=='challenge'||typeof frame.code!=='string'||!/^\d{6}$/.test(frame.code))return close()
        if(current.first){
          // No pending operation outlives a human consent boundary.
          // Retain only the reply address. Even a write sent as the first
          // request can never execute after a fresh permission decision.
          if(waitForSetup)current.setup={id:current.first.id,statusOnly:current.first.params.name==='studio_status'}
          else state(current.first.id,'pairing_required')
          current.first=undefined
        }
        current.phase='pairing'
        deadline(60000)
        current.popup=show(frame.code)
        current.popup.once('error',close)
        return
      }
      if(current.phase==='pairing'||current.phase==='verifying'){
        if(frame?.type!=='paired'||!frame.id)return close()
        current.phase='initializing'
        current.popup?.kill()
        current.popup=undefined
        deadline(5000)
        return send(socket,{jsonrpc:'2.0',id:current.init,method:'initialize',params:{protocolVersion:protocol,
          capabilities:{experimental:{hearth}},clientInfo:{name:label,version:'local'}}})
      }
      if(frame?.jsonrpc!=='2.0')return close()
      if(current.phase==='initializing'){
        const r=frame.result,h=r?.capabilities?.experimental?.hearth
        if(frame.id!==current.init||r?.protocolVersion!==protocol||r.serverInfo?.name!==serverInfo.name||
           r.serverInfo.version!==serverInfo.version||!r.capabilities.tools||h?.version!==hearth.version||
           (identity?h.studio!==2:(h.workspace!==1||h.job!==true))||JSON.stringify(h.waves)!==JSON.stringify(waves))return close()
        clearTimeout(current.timer)
        current.phase='ready'
        send(socket,{jsonrpc:'2.0',method:'notifications/initialized'})
        if(current.setup&&peer===current){
          current.phase='authorizing'
          current.timer=setTimeout(()=>finishSetup(),90000)
          return probeAccess()
        }
        if(current.first&&peer===current){
          const first=current.first
          current.first=undefined
          current.calls.add(first.id)
          send(socket,first)
        }
        return
      }
      if(current.probing&&frame.id===current.init+':status'){
        current.probing=false
        if(!current.setup)return // Owner wait elapsed while the probe was in flight.
        const status=JSON.parse(frame.result?.content?.[0]?.text).status
        if(status==='ready')return finishSetup(frame.result)
        if(status!=='needs_access')return close()
        current.probeTimer=setTimeout(probeAccess,1000)
        return
      }
      if(current.phase!=='ready'||!current.calls.delete(frame.id))return close()
      send(output,frame)
    },close,'backend')
    if(!identity)return 'pairing_required'
  }
  function request(rpc){
    if(stopped)return
    if(Date.now()-since>=1000){since=Date.now();count=0}
    if(++count>32||rpc?.jsonrpc!=='2.0'||typeof rpc.method!=='string')return stop()
    const {id,method,params}=rpc
    if(id===undefined){
      const first=peer?.setup??peer?.first
      if(method==='notifications/cancelled'&&first&&first.id===params?.requestId){
        peer.first=peer.setup=undefined
        state(first.id,'cancelled')
        drop(peer)
      }
      return
    }
    if((typeof id!=='string'&&!Number.isSafeInteger(id))||peer?.calls.has(id)||peer?.first?.id===id||peer?.setup?.id===id)return stop()
    const reply=result=>send(output,{jsonrpc:'2.0',id,result})
    const fail=(code,message)=>send(output,{jsonrpc:'2.0',id,error:{code,message}})
    if(method==='ping')return reply({})
    if(method==='initialize'){
      if(protocol||!protocols.includes(params?.protocolVersion))return fail(-32602,'Unsupported or duplicate initialization.')
      protocol=params.protocolVersion
      return reply({protocolVersion:protocol,capabilities,serverInfo,instructions})
    }
    if(!protocol)return fail(-32000,'Initialize first.')
    if(method==='tools/list')return reply({tools:inventory})
    if(method!=='tools/call')return fail(-32601,'Method not found')
    if(!inventory.some(tool=>tool.name===params?.name))return fail(-32602,'Tool unavailable.')
    if(!peer){
      const status=start(rpc)
      if(status)state(id,status)
      return
    }
    if(peer.phase!=='ready')return state(id,peer.phase==='authorizing'?'needs_access':'pairing_required')
    if(peer.calls.size>=10)return fail(-32000,'Too many active requests.')
    peer.calls.add(id)
    send(peer.socket,rpc)
  }
  lines(input,request,stop,'client')
  input.once('close',stop)
  output.once('error',stop)
  return stop
}

module.exports={serve,serveTurn,serveWorkspace}
if(require.main===module){
  try{
    const profileFile=process.env.HEARTH_AGENT_PROFILE
    const product=profileFile!==undefined
    if(process.argv.length>2){
      const studio=process.argv[2]==='--studio-v2'&&process.argv.length===4&&
        require('../electron/studio-identity.cjs').configValid(process.argv[3])
      if(!product||(!studio&&(process.argv.length!==3||process.argv[2]!=='--workspace-v1')))throw Error()
      const executable=path.join(__dirname,'murage-pairing')
      const stop=serveWorkspace(process.stdin,process.stdout,{
        label:process.env.HEARTH_AGENT_NAME||'Local MCP client',
        waitForSetup:studio,
        identity:studio?()=>require('../electron/studio-identity.cjs').bridgeIdentity(profileFile,process.argv[3]):undefined,
        resolve:()=>{
          fs.accessSync(executable,fs.constants.X_OK)
          return require('../electron/agent-profile.cjs').resolveProfile(profileFile)
        },
        connect:endpoint=>net.createConnection(endpoint),
        show:code=>display(code,executable)
      })
      process.once('SIGTERM',stop)
      process.once('SIGINT',stop)
      return
    }
    const {endpoint,waves}=product?require('../electron/agent-profile.cjs').resolveProfile(profileFile):{endpoint:process.env.HEARTH_AGENT_SOCKET,waves:[]}
    const executable=product?path.join(__dirname,'murage-pairing'):helper
    const info=fs.lstatSync(endpoint)
    if(!path.isAbsolute(endpoint)||!info.isSocket()||info.uid!==process.getuid()||(info.mode&0o777)!==0o600)throw Error()
    fs.accessSync(executable,fs.constants.X_OK)
    // Inventory probes are short-lived. Prompt only for a real sharing request.
    const label=product?(process.env.HEARTH_AGENT_NAME||'Murage'):'Murage'
    const socket=product?new net.Socket():net.createConnection(endpoint)
    const stop=serve(process.stdin,process.stdout,socket,code=>display(code,executable),product?undefined:diagnostics(),true,waves,
      product?()=>{
        // Discovery can precede an app restart. Resolve again before first use,
        // never reconnect a previously paired peer or downgrade its inventory.
        const current=require('../electron/agent-profile.cjs').resolveProfile(profileFile)
        if(JSON.stringify(current.waves)!==JSON.stringify(waves))throw Error('Refresh tool discovery.')
        socket.connect(current.endpoint)
      }:undefined,label)
    process.once('SIGTERM',()=>stop('terminated'))
    process.once('SIGINT',()=>stop('interrupted'))
  }catch{
    process.stderr.write('Hearth session unavailable. Reconnect using the active local configuration.\n')
    process.exitCode=1
  }
}
