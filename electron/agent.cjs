const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {createTransport}=require('./agent-transport.cjs');
const {protocols,tools}=require('./mcp-contract.json');
const {m2Tools,runM2}=require('./agent-m2.cjs');
const m2Version='2.0';
const m3=require('./agent-m3.cjs');
const workspace=require('./agent-workspace.cjs');
const studioTools=require('./studio-tools.cjs').tools;
const supportedWaves=['A','B'];
// No peer-provided names, arguments, result text or error messages enter timing records.
const toolLabels=new Map([...tools,...m2Tools(['A','B','C']),...m3.tools,...workspace.tools,...studioTools].map(({name})=>
  [name,name[0].toUpperCase()+name.slice(1).replaceAll('_',' ')]));
const version=require('../package.json').version;
const result=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const workspaceResult=value=>({...result(value),structuredContent:value});
const permissions=new Set(['list','read','draft','propose']);
function checkArguments(tool,input) {
  const {properties,required=[]}=tool.inputSchema;
  if (!input || Array.isArray(input) || typeof input!=='object' ||
    required.some(k=>!Object.hasOwn(input,k)) || Object.keys(input).some(k=>{
      if(!Object.hasOwn(properties,k)) return true;
      const rule=properties[k], value=input[k];
      return rule.type==='integer'? !Number.isSafeInteger(value)||value<rule.minimum :
        typeof value!=='string'||value.length<(rule.minLength??0)||value.length>rule.maxLength;
    })) throw new Error('Invalid tool arguments.');
}
function createAgent({send,murage,studio,activityChanged,revoked=()=>{},cancelled=()=>{},candidateC=false,execPath=process.execPath}) {
  const grants=new Map(),pending=new Map(),sessions=new Map(),activity=[];
  const timings=[],pairing=new Map();
  let descriptor,allowed=[], endpoint, lifecycle=Promise.resolve();
  let updateQueued=false;
  function signalActivity(){
    if(!activityChanged||updateQueued)return;
    updateQueued=true;
    setImmediate(()=>{
      updateQueued=false;
      const active=[...sessions.values()];
      const reviewing=active.some(s=>s.studioId&&studio.activity(s.studioId).review||[...s.receipts.values()].some(r=>r.expiresAt>Date.now()&&['pending','queued','committing'].includes(r.status)));
      const waiting=active.some(s=>s.studioId&&!studio.clientStatus(s.studioId)?.mode||!s.jobStarted&&s.shareUntil>Date.now() || s.workspace&&s.jobStarted&&![...grants.values()].some(g=>sessions.get(g.client)===s)&&!s.previews.size);
      const phase=pairing.size?'Pairing':reviewing?'Review pending':waiting?'Waiting for you':
        studio?.working()||active.some(s=>s.running.size||s.studioId&&studio.activity(s.studioId).running)?'Working':active.some(s=>s.jobStarted)?'Job active':active.length?'Paired':'';
      activityChanged(phase);
    });
  }
  function track(client,label,start){
    signalActivity();
    const event={client:client.slice(0,8),label,at:Date.now()};
    if(start!==undefined)event.durationMs=Math.max(0,Math.round(performance.now()-start));
    timings.unshift(event);
    timings.splice(50);
  }
  function endWait(client,state,label){
    if(state.waitStart===undefined)return;
    track(client,label,state.waitStart);
    state.waitStart=undefined;
  }
  function requestPair({id}){
    pairing.set(id,performance.now());
    track(id,'Pairing requested');
  }
  function record(client,action) {
    activity.unshift(new Date().toISOString()+' · '+client.slice(0,8)+' · '+action);
    activity.splice(500);
  }
  const safe=({text,projection,revokeId,...grant})=>grant;
  // Keep internal numeric comparisons strict. The client sees no artificial date.
  const listedGrant=grant=>grant.duration==='manual'?{...safe(grant),expiresAt:null}:safe(grant);
  function approveImport({client,format,summary,preview,expiresAt,shareUntil,jobId}) {
    const state=sessions.get(client);
    if(state?.connectionAccess){
      if(!state.workspace||state.jobId!==jobId)throw Error('Check the current connection.');
    }else if(state?.workspace){
      currentJob(client,jobId);
      if(state.kind!=='custom')throw Error('Use a custom job for a preview.');
    }
    if(state?.job && !state.connectionAccess && (state.jobStarted || !(state.shareUntil>Date.now()) || state.shareUntil!==shareUntil))throw Error('Wait for a new sharing request.');
    if(!state?.waves.includes('C') || typeof format!=='string' || !format || format.length>80 ||
       typeof summary!=='string' || summary.length>4096 || typeof preview!=='string' || preview.length>8192 ||
       !Number.isSafeInteger(expiresAt) || expiresAt<=Date.now() || expiresAt>Date.now()+900000 ||
       state.previews.size>=16) throw Error('Choose a bounded import preview for a paired client.');
    const id=randomUUID();
    state.previews.set(id,{id,client,format,summary,preview,expiresAt});
    if(state.connectionAccess&&state.kind==='custom'&&!state.jobStarted){
      state.jobStarted=true;
      endWait(client,state,'Preview approved');
    }
    const action=state.job&&!state.connectionAccess?'Import preview staged':'Import preview shared';
    record(client,action);
    track(client,action);
    return id;
  }
  function revokeImport(id) {
    for(const [client,state] of sessions)if(state.previews.delete(id))track(client,'Import preview revoked');
  }
  function revoke(id, cause='revoked') {
    // Edit invalidation leaves only the operation receipt. Explicit
    // revocation, disconnect and sleep also remove access to that receipt.
    for(const session of sessions.values()) for(const receipt of session.receipts.values()) {
      if(receipt.grantId!==id){
        if([...(receipt.dependencies?.values()??[])].some(source=>source.id===id)&&['pending','queued'].includes(receipt.status)){
          receipt.status='stale';
          pending.get(receipt.requestId)?.finish(false);
          cancelled(receipt.requestId);
        }
        continue;
      }
      if(cause==='revoked') receipt.visible=false;
      if(['queued','pending'].includes(receipt.status)) receipt.status=cause;
    }
    const grant=grants.get(id);
    if(!grant)return;
    grants.delete(id);
    record(grant.client,'Grant revoked');
    track(grant.client,cause==='expired'?'Grant expired':cause==='stale'?'Selection changed':'Grant revoked');
    revoked(id);
    for(const request of pending.values()) if(request.grantId===id)request.finish(false);
  }
  function disconnect(client) {
    studio?.close(client);
    if(pairing.has(client)){
      track(client,'Pairing ended',pairing.get(client));
      pairing.delete(client);
    }
    const state=sessions.get(client);
    if(state)endWait(client,state,'Wait ended on disconnect');
    sessions.delete(client);
    for(const grant of grants.values()) if(grant.client===client) revoke(grant.id);
    if(state)track(client,'Disconnected',state.connectedAt);
  }
  function prune() {
    for(const state of sessions.values()) for(const [id,preview] of state.previews) {
      if(preview.expiresAt<=Date.now())state.previews.delete(id);
    }
    for(const grant of grants.values()) if(Date.now()>=grant.expiresAt)revoke(grant.id,'expired');
  }
  function pairedSession(id,connectionAccess,studioId){
    sessions.set(id,{connectionAccess,studioId,retired:new Set(),running:new Map(),connectedAt:performance.now(),previews:new Map(),receipts:new Map(),initialized:false,times:[],waves:[]});
    record(id,'Paired');
  }
  const transport=createTransport({onPair:requestPair,onDisconnect:disconnect,onRequest:timedDispatch,
    onResume:studio?async peer=>{
      if(!endpoint||allowed.join('')!=='ABCD'||!await studio.resume(peer))return false;
      if(!endpoint||!studio.clientStatus(peer.id))return false;
      pairedSession(peer.id,false,peer.id);
      track(peer.id,'Studio reconnected');
      return true;
    }:undefined});
  const setup=require('./studio-setup.cjs').createSetup();
  function pairStudioConfig(id){
    if(!endpoint||!descriptor||allowed.join('')!=='ABCD')throw Error('Studio access is off.');
    if(transport.pending().some(p=>p.studio?.configId===id)||
       transport.clients().some(p=>studio.clientStatus(p.id)?.configId===id))throw Error('Connection already active.');
    return setup.pair(id,key=>studio.status().saved.some(item=>item.id===key&&item.reconnect));
  }
  function studioConfig(name){
    const settings=jobConfig(name,true);
    return setup.offer({...settings,args:[settings.args[0],'--studio-v2',randomUUID()]});
  }
  function status(){
    prune();
    return {...(studio?{studio:studio.status()}:{}),enabled:!!endpoint,murage:endpoint?!!descriptor:!!murage?.command,supportedWaves:candidateC?[...supportedWaves,'C','D']:[...supportedWaves],waves:[...allowed],clients:transport.clients().map(peer=>{
        const state=sessions.get(peer.id);
        const direct=state?.studioId?studio.activity(peer.id):{};
        const review=direct.review||state&&[...state.receipts.values()].some(r=>r.expiresAt>Date.now()&&['pending','queued','committing'].includes(r.status));
        const running=direct.running??state?.running?.values().next().value;
        return {...peer,...(state?.studioId?{studio:studio.clientStatus(peer.id)}:{}),...(state?.workspace?{workspace:true,connectionAccess:state.connectionAccess,needsRefresh:workspaceState(peer.id,state).status==='needs_refresh',jobId:state.jobId,kind:state.kind,previewIds:[...state.previews.keys()]}:{}),waves:state?.waves??[],shareUntil:state?.shareUntil,review:!!review,running,...(state?.job?{job:true,jobStarted:!!state.jobStarted,previews:state.previews.size}:{})};
      }),
      pending:transport.pending().map(({code,...request})=>request),grants:[...grants.values()].map(g=>g.revokeId?{...safe(g),revokeId:g.revokeId}:safe(g)),activity:[...activity],timings:timings.map(event=>({...event}))};
  }
  function config(name,legacy=false) {
    if (!endpoint || typeof name!=='string' || !name.trim() || name.length>100 || /[\r\n\0]/.test(name)) throw Error('Enable agent access and name the client.');
    if(!legacy && murage && name.trim().toLowerCase()==='murage'){
      if(!murage.command)throw Error('Murage needs the macOS bridge and Node in /opt/homebrew/bin or /usr/local/bin.');
      if(!descriptor)throw Error('Private Murage settings unavailable. Turn off local access and enable it again.');
      return {command:murage.command,args:[murage.adapter],env:{HEARTH_AGENT_PROFILE:descriptor}};
    }
    return {command:execPath,args:[path.join(__dirname,'agent-stdio.cjs')],
      env:{ELECTRON_RUN_AS_NODE:'1',HEARTH_AGENT_SOCKET:endpoint,HEARTH_AGENT_NAME:name.trim()}};
  }
  function jobConfig(name='Local MCP client',useWorkspace=false){
    if(useWorkspace && (allowed.join('')!=='ABCD'||!murage?.jobAdapter))throw Error('Enable all tool groups before copying workspace settings.');
    if(!murage||typeof name!=='string'||!name.trim()||name.length>100||/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(name))
      throw Error('Enter a valid client name on a supported Mac.');
    const settings=config('Murage');
    return {...settings,args:[murage.jobAdapter??murage.adapter,...(useWorkspace?['--workspace-v1']:[])],env:{...settings.env,HEARTH_AGENT_NAME:name.trim()}};
  }
  function confirm(id,code,connectionAccess=false){
    const peer=transport.pending().find(p=>p.id===id);
    if(peer?.studio&&(!studio||allowed.join('')!=='ABCD'||connectionAccess))throw Error('Enable Studio access first.');
    const marked=peer?.workspace===true;
    if(typeof connectionAccess!=='boolean'||(connectionAccess&&!marked))throw Error('Check the connection permissions before pairing.');
    if(!transport.confirm(id,code)) throw Error('Pairing failed or expired. Reconnect the client.');
    track(id,'Paired',pairing.get(id));
    pairing.delete(id);
    if(peer.studio)studio.attach(peer);
    pairedSession(id,connectionAccess,peer.studio?id:undefined);
  }
  function grant({client,docId,name,revision,start,end,text,actions,expiresAt,grantType,shareUntil,duration},internal) {
    const now=Date.now();
    const session=sessions.get(client);
    const manual=duration==='manual';
    if(duration!==undefined&&!manual)throw Error('Invalid grant duration.');
    if(grantType!==undefined&&grantType!=='rows')throw Error('Invalid grant type.');
    if(session?.studioId)throw Error('Choose Studio folders for this client.');
    if(session?.workspace && internal!==session)throw Error('Use the current workspace approval.');
    if(session?.job && !session.workspace){
      if(session.jobStarted || shareUntil!==session.shareUntil || !(shareUntil>now) ||
        !Array.isArray(actions) || !actions.includes('list'))throw Error('Wait for a new sharing request.');
    }else if(!session?.workspace && shareUntil!==undefined && (shareUntil!==sessions.get(client)?.shareUntil || !(shareUntil>now) ||
       grantType!==undefined || !Array.isArray(actions) || actions.length!==2 || !actions.includes('list') || !actions.includes('read')))
      throw Error('This sharing request has ended. Wait for a fresh request.');
    const negotiated=m2Tools(sessions.get(client)?.waves??[]).map(t=>t.name);
    if(!sessions.has(client)||!endpoint||typeof docId!=='string'||typeof name!=='string'||
      !Number.isSafeInteger(revision)||revision<0||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||
      start<0||end<=start||typeof text!=='string'||text.length!==end-start||
      Buffer.byteLength(JSON.stringify(text))>900000||!Array.isArray(actions)||!actions.length||
      actions.some(a=>!permissions.has(a)&&!negotiated.includes(a))||
      /[\/\\\x00-\x1f]/.test(name)||name.length>255||!text.isWellFormed()||!Number.isSafeInteger(expiresAt)||expiresAt<=now||(manual?expiresAt!==Number.MAX_SAFE_INTEGER:expiresAt>now+900000))
      throw Error('Choose a paired client, valid selection, permitted actions and expiry.');
    const rows=grantType==='rows';
    if((rows && actions.includes('select_rows')&&!actions.includes('read')) || (rows && (!/\.(csv|tsv)$/i.test(name) || start!==0 ||
       actions.some(a=>!['list','read','describe_table','select_rows','aggregate_rows','preview_chart'].includes(a)))) ||
       (!rows && actions.some(a=>['describe_table','select_rows','aggregate_rows','preview_chart'].includes(a))) ||
       (actions.includes('propose_patch')&&!actions.includes('propose')) ||
       (actions.some(a=>negotiated.includes(a)) && text.length>250000)) throw Error('Invalid shared scope.');
    const entry={id:randomUUID(),client,docId,name,revision,start,end,text,actions:[...actions],expiresAt,...(manual?{duration}:{}),...(rows?{grantType} : {})};
    if(sessions.get(client)?.connectionAccess)entry.revokeId=randomUUID();
    grants.set(entry.id,entry);
    const action=session.job&&!session.connectionAccess?'Selection staged':'Selection shared';
    record(client,action);
    track(client,action);
    if(!session.job&&actions.includes('list'))endWait(client,session,'Sharing approved');
    return safe(entry);
  }
  // A create-only job has no source document, path, revision or content.
  function stageDraft(client,until,minutes,internal){
    prune();
    const state=sessions.get(client);
    if(state?.workspace&&internal!==state)throw Error('Use the current workspace approval.');
    if(!state?.job||!state.waves.includes('D')||(!state.workspace&&state.jobStarted)||until!==state.shareUntil||
       (!state.connectionAccess&&!(until>Date.now()))||![1,5,15,'manual'].includes(minutes)||
       [...grants.values()].some(g=>g.client===client&&g.grantType==='draft'))
      throw Error('Choose an active expanded job without an existing draft permission.');
    const entry={id:randomUUID(),client,grantType:'draft',name:'New drafts',
      actions:['list','draft','get_operation_status','cancel_operation'],...(minutes==='manual'?{duration:'manual',expiresAt:Number.MAX_SAFE_INTEGER}:{expiresAt:Date.now()+minutes*60000})};
    if(sessions.get(client)?.connectionAccess)entry.revokeId=randomUUID();
    grants.set(entry.id,entry);
    const label=state.connectionAccess?'Unsaved drafts allowed':'Draft permission staged';
    record(client,label);
    track(client,label);
    return safe(entry);
  }
  function finishSharing(client,until){
    prune();
    const state=sessions.get(client);
    if(state?.workspace || !state?.job || state.jobStarted || !(until>Date.now()) || until!==state.shareUntil ||
      (!state.previews.size && ![...grants.values()].some(g=>g.client===client && g.actions.includes('list'))))
      throw Error('No current selection to start. Check the paired client and request.');
    state.jobStarted=true;
    record(client,'Job started');
    endWait(client,state,'Job started');
  }
  function workspaceState(client,state){
    const current=[...grants.values()].filter(g=>g.client===client);
    const usable=workspace.covers(state.kind,current,state.previews.size);
    const status=!state.jobId?'idle':!state.jobStarted?'needs_approval':!usable?'needs_refresh':'active';
    return {status,jobId:state.jobId,kind:state.kind};
  }
  function requestJob(client,state,kind){
    if(!workspace.kinds.includes(kind))throw Error('Unknown job type.');
    if(state.jobId&&state.kind!==kind)throw Error('End the current job first.');
    if(!state.jobId){
      state.jobId=randomUUID();
      state.kind=kind;
      state.shareUntil=Number.MAX_SAFE_INTEGER;
      if(state.connectionAccess){
        const items=[...grants.values()].filter(g=>g.client===client);
        if(workspace.covers(kind,items,state.previews.size)){
          state.jobStarted=true;
          track(client,'Using approved access');
          return workspaceResult(workspaceState(client,state));
        }
      }
      state.waitStart=performance.now();
      track(client,'Job requested');
    }
    return workspaceResult(workspaceState(client,state));
  }
  function currentJob(client,jobId){
    const state=sessions.get(client);
    if(!state?.workspace||!state.jobId||state.jobId!==jobId)throw Error('This job is no longer current.');
    return state;
  }
  function approveWorkspace(client,jobId,scopes,minutes,previewIds=[]){
    prune();
    const peer=sessions.get(client);
    const idle=peer?.connectionAccess&&peer.workspace&&!peer.jobId&&jobId===undefined;
    const state=idle?peer:currentJob(client,jobId);
    if(!Array.isArray(scopes)||scopes.length>32||!Array.isArray(previewIds)||
       (!state.connectionAccess&&previewIds.length!==state.previews.size)||new Set(previewIds).size!==previewIds.length||
       previewIds.some(id=>!state.previews.has(id)))throw Error('Check the selected sources and previews.');
    const added=[];
    try{
      for(const scope of scopes){
        if(!Array.isArray(scope.actions)||!scope.actions.includes('list'))throw Error('Missing listing permission.');
        const entry=grant({...scope,client},state);
        added.push(entry);
        if(entry.grantType==='rows'){
          const rows=scope.projectionRows;
          if(!Array.isArray(rows)||!rows.length||rows.length>5000||new Set(rows).size!==rows.length||
             rows.some(i=>!Number.isSafeInteger(i)||i<1))throw Error('Check the selected row identities.');
          const table=require('./agent-data.bundle.cjs').approvedRows(scope.text,scope.name.toLowerCase().endsWith('.tsv')?'tsv':'csv');
          if(table.rows.length!==rows.length)throw Error('Check the number of selected rows.');
          grants.get(entry.id).projection=JSON.stringify([rows,table.columns.map(c=>c.label)]);
        }
      }
      if(minutes!=null)added.push(stageDraft(client,state.shareUntil,minutes,state));
      const all=[...grants.values()].filter(g=>g.client===client);
      if(all.length>32||all.some(g=>g.expiresAt<=Date.now()))throw Error('Check the number and expiry of sources.');
      if(state.connectionAccess){
        if(!added.length)throw Error('Choose access to add.');
      }else workspace.validateBundle(state.jobStarted?'custom':state.kind,all,state.previews.size);
    }catch(error){
      for(const g of added)revoke(g.id);
      throw error;
    }
    if(state.connectionAccess&&(idle||!workspace.covers(state.kind,[...grants.values()].filter(g=>g.client===client),state.previews.size))){
      track(client,'Connection access granted');
      return workspaceState(client,state);
    }
    track(client,state.jobStarted?'Access refreshed':'Job started',state.waitStart);
    state.jobStarted=true;
    state.waitStart=undefined;
    return workspaceState(client,state);
  }
  function endJob(client,jobId){
    const state=currentJob(client,jobId);
    if([...state.receipts.values()].some(r=>r.status==='committing'))throw Error('An export is finishing.');
    // Retire task handles and decisions. Only the operator's original
    // connection permissions survive, with the same scope and deadline.
    prune();
    for(const g of [...grants.values()]){
      if(g.client!==client)continue;
      if(!state.connectionAccess){revoke(g.id);continue}
      grants.delete(g.id);
      revoked(g.id);
      const next={...g,id:randomUUID()};
      grants.set(next.id,next);
    }
    if(state.connectionAccess)for(const [op,r] of state.receipts){
      state.retired.add(op);
      if(['pending','queued'].includes(r.status)){
        r.status='cancelled';
        pending.get(r.requestId)?.finish(false);
        cancelled(r.requestId);
      }
    }
    state.receipts.clear();
    state.evidence=undefined;
    state.previews.clear();
    state.jobStarted=false;
    state.jobId=state.shareUntil=state.kind=state.waitStart=undefined;
    track(client,'Job ended');
    return {status:'ended',jobId};
  }
  function invalidate(docId,revision){
    for(const grant of grants.values()) if(grant.docId===docId&&grant.revision!==revision)revoke(grant.id,'stale');
  }
  function runLifecycle(operation) {
    const next=lifecycle.catch(()=>{}).then(operation);
    lifecycle=next;return next;
  }
  async function start(options={}) {
    if(!endpoint) {
      allowed=(candidateC?[...supportedWaves,'C','D']:supportedWaves).filter(w=>Array.isArray(options?.waves)&&options.waves.includes(w));
      if(allowed.includes('D') && (allowed.length!==4||options.waves.length!==4))
        throw Error('Expanded jobs require all three optional tool groups.');
      endpoint=await transport.start();
      if(murage?.command){
        try{descriptor=require('./agent-profile.cjs').publish(murage.profile,endpoint,allowed)}
        catch{descriptor=undefined} // The ordinary per-session client remains usable.
      }
    }
    return status();
  }
  async function stop() {
    setup.stop();
    studio?.pause();
    if(descriptor)require('./agent-profile.cjs').clear(murage.profile,endpoint);
    descriptor=undefined;
    endpoint=undefined;
    allowed=[];
    for(const id of grants.keys())revoke(id);
    for(const client of sessions.keys())disconnect(client);
    await transport.stop();
    return status();
  }
  async function timedDispatch(client,rpc){
    const name=rpc.method==='tools/call'?rpc.params?.name:undefined;
    const label=toolLabels.get(name);
    if(!label)return dispatch(client,rpc);
    const started=performance.now();
    const key=Symbol();
    const active=sessions.get(client)?.running;
    if(name!=='list_shared_documents'){active?.set(key,label);signalActivity();}
    try{
      const response=await dispatch(client,rpc);
      // Empty list probes are sent twice a second during operator selection.
      if(name==='list_shared_documents'){
        if(response.content[0].text!=='[]')track(client,'Shared items listed',started);
      }else track(client,label,started);
      return response;
    }catch(error){
      track(client,label+' failed',started);
      throw error;
    }finally{active?.delete(key)}
  }
  async function dispatch(client,rpc) {
    prune();
    const state=sessions.get(client);
    if(!state||!endpoint) throw Error('Pair this client first.');
    const {method,params}=rpc;
    state.times=state.times.filter(t=>t>Date.now()-1000);
    // A direct client can finish a dozen sequential analysis calls in one
    // second. Retain the broker budget, waiting for a slot before dispatch.
    // Never forward a deferred call across a change of authority.
    if(state.studioId&&state.times.length>=10){
      const ticket=studio.ticket(client);
      const deadline=performance.now()+2500;
      while(state.times.length>=10&&performance.now()<deadline){
        await new Promise(resolve=>setTimeout(resolve,Math.min(1000,Math.max(1,state.times[0]+1000-Date.now()))));
        if(sessions.get(client)!==state||!ticket||ticket!==studio.ticket(client))throw Error('Connection changed.');
        state.times=state.times.filter(t=>t>Date.now()-1000);
      }
    }
    if(state.times.length>=10) throw Error('Slow down and try again.');
    state.times.push(Date.now());
    if(method==='initialize'){
      if(!protocols.includes(params?.protocolVersion))throw Error('Unsupported protocol version.');
      if(state.initialized) throw Error('Client already initialized.');
      const request=params.capabilities?.experimental?.hearth;
      if(state.studioId){
        if(allowed.join('')!=='ABCD'||request?.studio!==2||request.version!=='4.0'||
          JSON.stringify(request.waves)!==JSON.stringify(allowed))throw Error('Studio access version mismatch.');
        state.initialized=true;
        return {protocolVersion:params.protocolVersion,capabilities:{tools:{},experimental:{hearth:{version:'4.0',waves:allowed,studio:2}}},serverInfo:{name:'Hearth Studio',version}};
      }
      if(request?.studio!==undefined||request?.version==='4.0')throw Error('Studio pairing required.');
      if(state.connectionAccess&&request?.workspace!==1)throw Error('Workspace connection required.');
      if(request?.workspace!==undefined&&(request.workspace!==1||request.version!=='3.0'))throw Error('Unsupported workspace version.');
      if(request?.version==='3.0'){
        if(allowed.join('')!=='ABCD'||JSON.stringify(request.waves)!=='["A","B","C","D"]'||request.job!==true)
          throw Error('Expanded jobs require mutual opt-in and all tool groups.');
        state.waves=allowed.slice();
        state.workspace=request.workspace===1;
      }else if(request?.version===m2Version && Array.isArray(request.waves))
        state.waves=allowed.filter(w=>w!=='D'&&request.waves.includes(w));
      state.job=state.waves.length>0 && request?.job===true;
      state.initialized=true;
      if(state.connectionAccess)stageDraft(client,undefined,'manual',state);
      const capabilities={tools:{}};
      if(state.waves.length) capabilities.experimental={hearth:{version:state.waves.includes('D')?'3.0':m2Version,waves:state.waves,...(state.job?{job:true}:{}),...(state.workspace?{workspace:1}:{})}};
      return {protocolVersion:params.protocolVersion,capabilities,serverInfo:{name:'Hearth Studio',version}};
    }
    if(method==='ping'||method==='notifications/initialized')return {};
    if(state.studioId){
      if(!state.initialized||rpc.id===undefined)throw Error('Initialize Studio before requesting tools.');
      if(method==='tools/list')return {tools:studioTools};
      if(method!=='tools/call')throw Error('Unknown Studio method.');
      const value=await studio.run(client,params?.name,params?.arguments??{},label=>track(client,label));
      if(sessions.get(client)!==state)throw Error('Connection ended.');
      return result(value);
    }
    // A private UI hint for this paired connection only. No grant is created here.
    if(!state.workspace && state.initialized && rpc.id===undefined && method==='notifications/hearth/share_wait'){
      const until=params?.until
      if(until===0){
        state.shareUntil=params.expired===true?0:undefined;
        endWait(client,state,params.expired===true?'Sharing timed out':params.cancelled===true?'Sharing cancelled':'Wait ended');
      }else if(Number.isSafeInteger(until)&&until>Date.now()&&until<=Date.now()+90000){
        if(state.waitStart===undefined){
          state.waitStart=performance.now();
          track(client,state.shareUntil===0?'Waiting for selections again':'Waiting for selections');
        }
        state.shareUntil=until;
      }
      return {};
    }
    if(!state.initialized || rpc.id===undefined)throw Error('Initialize this client before requesting operations.');
    const extensions=m2Tools(state.waves);
    if(state.waves.includes('D'))extensions.push(...m3.tools);
    if(state.workspace)extensions.push(...workspace.tools);
    if(method==='tools/list')return {tools:[...tools,...extensions]};
    if(method!=='tools/call')throw Error('Unknown MCP method.');
    if(state.workspace){
      const control=workspace.tools.find(t=>t.name===params?.name);
      if(control){
        const args=params.arguments??{};
        checkArguments(control,args);
        if(control.name==='request_job')return requestJob(client,state,args.kind??'custom');
        if(control.name==='end_job')return workspaceResult(endJob(client,args.jobId));
        return workspaceResult(workspaceState(client,state));
      }
      if(!state.jobStarted&&!state.connectionAccess){
        return workspaceResult(workspaceState(client,state));
      }
    }
    if(!state.connectionAccess&&state.job&&!state.jobStarted && params?.name!=='list_shared_documents')
      throw Error('M2_SCOPE: Waiting for the user to start the job.');
    const tool=tools.find(t=>t.name===params?.name);
    if(!tool){
      if(!extensions.some(t=>t.name===params?.name))throw Error('Unknown operation.');
      return extended(client,state,params.name,params.arguments??{});
    }
    const input=params.arguments??{};
    checkArguments(tool,input);
    if(tool.name==='list_shared_documents'){
      if(!state.connectionAccess&&state.job&&!state.jobStarted)return result([]);
      const visible=[...grants.values()].filter(g=>g.client===client&&g.actions.includes('list')).map(listedGrant);
      if(state.jobStarted||state.connectionAccess)for(const preview of state.previews.values())
        visible.push({id:preview.id,grantType:'preview',actions:['list','preview_import'],expiresAt:preview.expiresAt});
      return result(visible);
    }
    const access=grants.get(input.grantId);
    const action={read_range:'read',get_revision:'read',create_draft:'draft',propose_edit:'propose'}[tool.name];
    if(!access||access.client!==client||!access.actions.includes(action))throw Error('No active grant for this action.');
    record(client,tool.name);
    if(tool.name==='read_range')return result({...listedGrant(access),text:access.text});
    if(tool.name==='get_revision')return result({revision:access.revision});
    return queue(client,state,tool.name,input,access,action);
  }
  async function extended(client,state,tool,input) {
    const jobId=state.jobId;
    const getGrant=id=>{
      const g=grants.get(id);
      if(g?.client===client && g.expiresAt>Date.now() && g.actions.includes(tool))return g;
    };
    const getReceipt=operationId=>{
      const r=state.receipts.get(operationId);
      if(!r?.visible || r.expiresAt<=Date.now() || (tool==='cancel_operation'?!r.canCancel:!r.canReadStatus))return;
      return {client,operationId,status:r.status==='pending'?'queued':r.status,expiresAt:r.expiresAt,revision:r.revision,revisionAllowed:r.revision!==undefined};
    };
    if(state.waves.includes('D')&&m3.tools.some(t=>t.name===tool)){
      const value=await m3.run(tool,input,{
        access:id=>{
          const g=grants.get(id);
          if(g?.client===client&&g.expiresAt>Date.now()&&sessions.get(client)===state)return g;
        },
        receipt:id=>sessions.get(client)===state?getReceipt(id):undefined
      });
      if(state.jobId!==jobId||sessions.get(client)!==state)throw Error('M3_SCOPE: Connection ended.');
      rememberEvidence(client,state,tool,input,value);
      record(client,tool);
      return result(value);
    }
    const getConnections=ids=>{
      // Only examine granted text. Never consult a vault, file or hidden index.
      const documents=ids.map(getGrant);
      if(documents.some(item=>!item))throw Error('M2_SCOPE: No active grant for this operation.');
      const key=name=>name.normalize('NFC').replace(/\.(md|markdown)$/i,'').toLowerCase();
      const edges=[];
      for(const source of documents){
        const offsets=[0];
        for(const line of source.text.matchAll(/\r\n?|\n/g))offsets.push(line.index+line[0].length);
        for(const link of require('./vault.cjs').metadata(source.text).links){
          const target=key(link.target.split('#',1)[0].replace(/^\.\//,''));
          if(!target || target.includes('/'))continue;
          const destinations=documents.filter(item=>key(item.name)===target);
          if(!destinations.length || new Set(destinations.map(d=>d.docId)).size!==1)continue;
          const start=offsets[link.line-1]+link.column;
          if(!source.text.startsWith(link.target,start))continue;
          edges.push({from:source.id,to:destinations[0].id,kind:link.embed?'embed':'link',
            start:source.start+start,end:source.start+start+link.target.length,evidence:link.target});
          if(edges.length>400)throw Error('M2_LIMIT: Select fewer shared links.');
        }
      }
      return edges;
    };
    const context={client,waves:state.waves,getGrant,getReceipt,getConnections,
      datasets:id=>{
        const g=getGrant(id);
        if(g?.grantType!=='rows')return;
        const projection=require('./agent-data.bundle.cjs').approvedRows(g.text,g.name.toLowerCase().endsWith('.tsv')?'tsv':'csv');
        return {...projection,client,grantId:id,revision:g.revision};
      },
      dataOperation:(...args)=>require('./agent-data.bundle.cjs').dataOperation(...args),
      queuePatch:async patch=>{
        const g=getGrant(patch.grantId);
        if(!g || !g.actions.includes('propose'))throw Error('M2_SCOPE: No active grant for this operation.');
        let replacement=g.text;
        for(const edit of patch.changes.slice().reverse()){
          replacement=replacement.slice(0,edit.start-g.start)+edit.replacement+replacement.slice(edit.end-g.start);
        }
        if(replacement.length>250000 || !replacement.isWellFormed())throw Error('M2_INPUT: Reduce the patch size.');
        const reply=await queue(client,state,tool,{...patch,start:g.start,end:g.end,expected:g.text,replacement},g,'propose');
        return JSON.parse(reply.content[0].text);
      },
      getImportPreview:id=>state.previews.get(id),
      prepareExport:async request=>{
        const g=getGrant(request.grantId);
        if(!g || !['html','pdf','docx'].includes(request.format) || g.grantType==='rows')throw Error('M2_SCOPE: No active grant for this operation.');
        const reply=await queue(client,state,tool,request,g,'prepare_export');
        return JSON.parse(reply.content[0].text);
      },
      cancelOperation:id=>{
        const receipt=state.receipts.get(id);
        if(!getReceipt(id))throw Error('M2_SCOPE: No active grant for this operation.');
        if(receipt.status==='queued'||receipt.status==='pending'){
          receipt.status='cancelled';
          track(client,'Operation cancelled',receipt.requestedAt);
          pending.get(receipt.requestId)?.finish(false);
          cancelled(receipt.requestId);
        }
        return receipt.status;
      },
    };
    const value=await runM2(tool,input,context);
    if(state.jobId!==jobId || sessions.get(client)!==state || (tool==='get_operation_status' && !getReceipt(input.operationId)))
      throw Error('M2_SCOPE: No active grant for this operation.');
    rememberEvidence(client,state,tool,input,value);
    record(client,tool);
    return result(value);
  }

  // A proposal is agent-authored. Track the immutable data behind the job
  // separately so a changed calculation source can never be silently reused.
  function rememberEvidence(client,state,tool,input,value){
    const g=grants.get(input.grantId);
    if(!state.workspace||g?.client!==client||g.grantType!=='rows'||
       !['aggregate_rows','summarize_distribution','compare_segments','summarize_pivot','build_table_report'].includes(tool))return;
    state.evidence??=new Map();
    const {grantId,...args}=input;
    const key=JSON.stringify([g.docId,g.projection,tool,Object.entries(args).sort()]);
    if(state.evidence.size>=64&&!state.evidence.has(key))throw Error('End the job before adding more calculations.');
    const digest=createHash('sha256').update(JSON.stringify([grantId,g.revision,key,value])).digest('hex');
    state.evidence.set(key,{id:g.id,docId:g.docId,revision:g.revision,tool,digest});
  }
  function validEvidence(receipt){
    for(const source of receipt.dependencies?.values()??[]){
      const g=grants.get(source.id);
      if(!g||g.revision!==source.revision||g.expiresAt<=Date.now())return false;
    }
    return true;
  }
  function queue(client,state,toolName,input,access,action) {
    const hash=createHash('sha256').update(JSON.stringify([toolName,Object.entries(input).sort(([a],[b])=>a.localeCompare(b))])).digest('hex');
    const prior=state.receipts.get(input.operationId);
    if(prior){
      if(prior.hash!==hash)throw Error('Operation ID cannot be reused for different input.');
      if(prior.status==='pending')return state.workspace&&!(state.connectionAccess&&access.grantType==='draft')?result({operationId:input.operationId,status:'queued'}):prior.promise;
      if(prior.status==='declined'&&!prior.visible)throw Error('The Studio did not accept this request.');
      return result({operationId:input.operationId,status:prior.status});
    }
    const dependencies=state.workspace&&action!=='draft'?new Map(state.evidence):undefined;
    if(!validEvidence({dependencies}) || (state.kind==='comparison'&&action!=='draft'&&!dependencies.size))
      throw Error('Refresh the calculation before requesting review.');
    if(state.workspace&&[...sessions.values()].some(s=>[...s.receipts.values()].some(r=>r.action===action&&['pending','queued'].includes(r.status))))
      return result({status:'busy'});
    if(state.retired.has(input.operationId))throw Error('Choose an unused operation ID for this connection.');
    if(state.receipts.size+state.retired.size>=500)throw Error('Pair a new session to continue.');
    if([...pending.values()].filter(r=>r.client===client).length>=2)throw Error('Finish an existing review first.');
    const request={id:randomUUID(),client,grantId:access.id,action,
      ...(dependencies?.size?{sources:[...dependencies.values()].map(({docId,revision,tool})=>({docId,revision,tool}))}:{}),
      ...(access.grantType==='draft'?{sourceFree:true}:{docId:access.docId,revision:access.revision})};
    if(action==='prepare_export'){
      Object.assign(request,{name:access.name,text:access.text,format:input.format,expiresAt:access.expiresAt});
    }else if(action==='draft'){
      if(!input.name.trim()||/[\x00-\x1f\\/:]/.test(input.name)||input.name==='..'||input.name==='.')throw Error('Use a plain draft name.');
      if(state.connectionAccess&&access.grantType==='draft')request.automaticDraft=true;
      Object.assign(request,{name:input.name,text:input.text,expiresAt:state.workspace?access.expiresAt:Math.min(access.expiresAt,Date.now()+27000)});
    }else{
      const {start,end,revision,expected,replacement}=input;
      const left=start-access.start,right=end-access.start;
      if(revision!==access.revision||left<0||end>access.end||right<left||
        access.text.slice(left,right)!==expected||[left,right].some(i=>/[\uDC00-\uDFFF]/.test(access.text.charAt(i))))
        throw Error('Edit falls outside the granted revision or range.');
      if(expected===replacement)throw Error('The proposed edit makes no change.');
      Object.assign(request,{start,end,expected,replacement});
    }
    const receipt={dependencies,requestedAt:performance.now(),hash,format:request.format,grantId:access.id,requestId:request.id,status:'pending',action,expiresAt:access.expiresAt,
      canReadStatus:access.actions.includes('get_operation_status'),visible:access.actions.includes('get_operation_status')||access.actions.includes('cancel_operation'),canCancel:access.actions.includes('cancel_operation')};
    const promise=new Promise((resolve,reject)=>{
      const finish=ok=>{
        clearTimeout(timer);
        pending.delete(request.id);
        if(receipt.status==='pending'){
          receipt.status=ok?(action==='draft'?'created':'queued'):'declined';
          track(client,ok?(action==='draft'?'Draft created':'Review queued'):'Request not accepted',receipt.requestedAt);
        }
        if(ok)resolve(result({operationId:input.operationId,status:receipt.status}));
        else reject(Error('The Studio did not accept this request.'));
      };
      const deferred=state.workspace&&action==='draft'&&!request.automaticDraft;
      const timer=deferred&&access.duration==='manual'?undefined:
        setTimeout(()=>finish(false),Math.min(deferred?900000:28000,access.expiresAt-Date.now()));
      pending.set(request.id,{grantId:access.id,action,client,finish,expiresAt:request.expiresAt});
      signalActivity();
      try{send(request);}catch{finish(false);}
    });
    receipt.promise=promise;
    state.receipts.set(input.operationId,receipt);
    if(state.workspace&&action==='draft'&&!request.automaticDraft){
      // User decisions are reported by receipt, never by a long-running RPC.
      promise.catch(()=>{});
      return result({operationId:input.operationId,status:receipt.status==='pending'?'queued':receipt.status});
    }
    return promise;
  }
  function decision(requestId,status,revision){
    for(const [client,state] of sessions)for(const entry of state.receipts.values()){
      if(entry.requestId!==requestId)continue;
      if((entry.status==='queued' && ['applied','declined'].includes(status)) ||
          (entry.status==='applied' && status==='undone')) {
        entry.status=status;
        if(status==='applied' && Number.isSafeInteger(revision))entry.revision=revision;
        if(status==='undone')delete entry.revision;
        record(client,'Review '+status);
        track(client,'Review '+status,entry.requestedAt);
        return true;
      }
    }
    return false;
  }
  function assertPending(proof) {
    const state=sessions.get(proof.client);
    if(!proof.requestId || !state || ![...state.receipts.values()].some(r=>r.requestId===proof.requestId && r.grantId===proof.grantId && r.action==='propose' && r.status==='queued' && validEvidence(r)))
      throw Error('The operation is no longer pending.');
  }
  function assertExport({grantId,requestId,format},begin=false) {
    const grant=grants.get(grantId);
    const state=grant&&sessions.get(grant.client);
    const receipt=state&&[...state.receipts.values()].find(r=>r.requestId===requestId &&
      r.grantId===grantId && r.action==='prepare_export' && r.status==='queued' && r.format===format);
    if(!receipt || !validEvidence(receipt) || grant.expiresAt<=Date.now() || !grant.actions.includes('prepare_export'))
      throw Error('The export request is unavailable.');
    // Only the main process may cross this boundary, immediately before
    // exclusive installation. Cancellation must never undo a committed file.
    if(!begin)return;
    receipt.status='committing';
    return ok=>{receipt.status=ok?'exported':'failed';track(grant.client,ok?'Exported':'Export failed',receipt.requestedAt)};
  }
  function reply(id,accepted){
    prune(); const request=pending.get(id); if(!request)return false; request.finish(accepted===true); return true;
  }
  const api={...(studio?{studioConfig,pairStudioConfig,...studio.api(id=>transport.disconnect(id),signalActivity)}:{}),canCreateDraft:id=>{
    prune();
    const request=pending.get(id);
    return request?.action==='draft' && request.expiresAt>Date.now() && grants.has(request.grantId);
  },approveWorkspace,endJob,approveImport,revokeImport,stageDraft,finishSharing,status,config,jobConfig,confirm,decision,deny:id=>transport.deny(id),disconnect:id=>transport.disconnect(id),
    start:options=>runLifecycle(()=>start(options)),stop:()=>runLifecycle(stop),grant,revoke:id=>{
    const current=[...grants.values()].find(g=>g.revokeId&&g.revokeId===id);
    revoke(current?.id??id);
  },invalidate,reply};
  // Never register this internal commit check as an IPC endpoint.
  Object.defineProperty(api,'assertExport',{value:assertExport});
  Object.defineProperty(api,'assertPending',{value:assertPending});
  return api;
}
module.exports={createAgent};
