const {test}=require('node:test')
const assert=require('node:assert/strict')
const {PassThrough}=require('node:stream')
const {EventEmitter,once}=require('node:events')
const {setTimeout:delay}=require('node:timers/promises')
const net=require('node:net')
const {createAgent}=require('../electron/agent.cjs')
const {serveWorkspace}=require('../scripts/murage-stdio.cjs')
const waves=['A','B','C','D']
const manual={duration:'manual',expiresAt:Number.MAX_SAFE_INTEGER}
async function setup(t){
  const sent=[]
  const agent=createAgent({candidateC:true,send:r=>{
    sent.push(r)
    if(r.action!=='draft')setImmediate(()=>agent.reply(r.id,true))
  }})
  await agent.start({waves})
  t.after(()=>agent.stop())
  const input=new PassThrough(),output=new PassThrough()
  let seq=0,client
  const stop=serveWorkspace(input,output,{label:'Test',resolve:()=>({waves,endpoint:agent.config('Test').env.HEARTH_AGENT_SOCKET}),
    connect:endpoint=>net.createConnection(endpoint),
    show:code=>{
      client=agent.status().pending[0].id
      agent.confirm(client,code)
      return Object.assign(new EventEmitter(),{kill(){}})
    }})
  t.after(stop)
  async function rpc(method,params){
    const response=once(output,'data',{signal:AbortSignal.timeout(3000)})
    input.write(JSON.stringify({jsonrpc:'2.0',method,id:++seq,params})+'\n')
    const r=JSON.parse((await response)[0])
    if(r.error)throw Error(r.error.message)
    return r.result
  }
  const call=async(name,args={})=>JSON.parse((await rpc('tools/call',{name,arguments:args})).content[0].text)
  await rpc('initialize',{protocolVersion:'2025-06-18'})
  assert.equal((await rpc('tools/list')).tools.length,37)
  assert.equal((await call('job_status')).status,'pairing_required')
  for(let i=0;i<60;i++){
    await delay(20)
    if((await call('job_status')).status==='idle')return {agent,client,sent,call}
  }
  assert.fail('pairing never ready')
}
test('workspace real bridge and native broker, source-free draft, slow review and consecutive jobs',async t=>{
  const {agent,client,sent,call}=await setup(t)
  assert.equal((await call('list_shared_documents')).status,'idle')
  const job=await call('request_job',{kind:'draft'})
  assert.equal(job.status,'needs_approval')
  assert.throws(()=>agent.approveWorkspace(client,job.jobId,[]))
  agent.approveWorkspace(client,job.jobId,[],'manual')
  const [g]=await call('list_shared_documents')
  const input={grantId:g.id,name:'Example.md',text:'Sample',operationId:'new'}
  assert.equal((await call('create_draft',input)).status,'queued')
  assert.equal((await call('create_draft',input)).status,'queued')
  assert.equal(sent.length,1)
  assert.equal(sent[0].expiresAt,Number.MAX_SAFE_INTEGER)
  assert.equal((await call('create_draft',{...input,operationId:'next'})).status,'busy')
  await delay(60000)
  assert.equal(agent.reply(sent[0].id,true),true)
  assert.equal((await call('get_operation_status',{operationId:'new'})).status,'created')
  assert.equal((await call('end_job',{jobId:job.jobId})).status,'ended')
  const next=await call('request_job',{kind:'draft'})
  assert.notEqual(next.jobId,job.jobId)
  assert.equal(agent.status().grants.length,0)
  assert.throws(()=>agent.approveWorkspace(client,job.jobId,[],'manual'))
  agent.approveWorkspace(client,next.jobId,[],'manual')
  await assert.rejects(call('get_operation_status',{operationId:'new'}))
  await assert.rejects(call('create_draft',input))
})
test('comparison approval is atomic, requires Read, and source revision invalidates queued changes',async t=>{
  const {agent,client,sent,call}=await setup(t)
  const {jobId}=await call('request_job',{kind:'comparison'})
  const scope=(name,text,actions)=>({name,docId:name,text,start:0,end:text.length,revision:1,actions:['list',...actions],...manual})
  const doc=scope('Brief.md','Total 10',['read','propose','get_operation_status'])
  const rows={...scope('Data.csv','Item,Cost\na,10\nb,20',['select_rows','aggregate_rows']),grantType:'rows',projectionRows:[1,2]}
  assert.throws(()=>agent.approveWorkspace(client,jobId,[doc,rows]))
  assert.throws(()=>agent.approveWorkspace(client,jobId,[doc]))
  assert.equal(agent.status().grants.length,0)
  rows.actions.push('read')
  agent.approveWorkspace(client,jobId,[doc,rows])
  const [brief,table]=await call('list_shared_documents')
  assert.equal((await call('aggregate_rows',{grantId:table.id,measure:'c2'})).value,30)
  const patch={grantId:brief.id,revision:1,start:6,end:8,expected:'10',replacement:'30',operationId:'fix'}
  assert.equal((await call('propose_edit',patch)).status,'queued')
  const proof={client,grantId:brief.id,requestId:sent[0].id}
  agent.assertPending(proof)
  agent.invalidate(rows.docId,2)
  assert.throws(()=>agent.assertPending(proof))
  assert.equal((await call('get_operation_status',{operationId:'fix'})).status,'stale')
  await delay(1050)
  assert.equal((await call('job_status')).status,'needs_refresh')
  agent.approveWorkspace(client,jobId,[{...rows,revision:2}])
  const refreshed=agent.status().grants.find(g=>g.grantType==='rows')
  await call('select_rows',{grantId:refreshed.id,limit:1})
  await assert.rejects(call('propose_edit',{...patch,operationId:'fix2'}))
  const fresh=agent.status().grants.find(g=>g.grantType==='rows')
  await delay(1050)
  await call('aggregate_rows',{grantId:fresh.id,measure:'c2'})
  assert.equal((await call('propose_edit',{...patch,operationId:'fix3'})).status,'queued')
  agent.endJob(client,jobId)
  assert.throws(()=>agent.assertPending({...proof,requestId:sent[1].id}))
})
