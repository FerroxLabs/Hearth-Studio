const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {createInterface}=require('node:readline')
const {setTimeout:delay}=require('node:timers/promises')
const {createAgent}=require('../electron/agent.cjs')
const waves=['A','B','C','D']
const scope=(revision=0)=>({docId:'brief',name:'Brief.md',text:'Cost 20',start:0,end:7,revision,actions:['list','read','propose','get_operation_status','cancel_operation'],duration:'manual',expiresAt:Number.MAX_SAFE_INTEGER})
async function fixture(t){
  const requests=[],cancelled=[]
  const agent=createAgent({candidateC:true,cancelled:id=>cancelled.push(id),send:r=>{
    requests.push(r)
    setImmediate(()=>agent.reply(r.id,true))
  }})
  await agent.start({waves})
  t.after(()=>agent.stop())
  async function connect(marked=true){
    const socket=net.createConnection(agent.config('Test').env.HEARTH_AGENT_SOCKET)
    t.after(()=>socket.destroy())
    const replies=createInterface({input:socket})[Symbol.asyncIterator]()
    async function exchange(frame){
      socket.write(JSON.stringify(frame)+'\n')
      return JSON.parse((await replies.next()).value)
    }
    const {code}=await exchange({type:'pair',name:'Same name',...(marked?{workspace:1}:{})})
    const [pending]=agent.status().pending
    const client=pending.id
    if(!marked)assert.throws(()=>agent.confirm(client,code,true))
    agent.confirm(client,code,marked)
    await replies.next()
    let id=0
    const rpc=(method,params)=>exchange({jsonrpc:'2.0',id:++id,method,params})
    const hello=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{experimental:{hearth:{version:'3.0',waves,job:true,workspace:1}}}})
    assert.ok(hello.result)
    async function call(name,args={}){
      const res=await rpc('tools/call',{name,arguments:args})
      if(res.error)throw Error(res.error.message)
      return JSON.parse(res.result.content[0].text)
    }
    return {client,call,list:()=>call('list_shared_documents')}
  }
  return {agent,connect,requests,cancelled}
}
test('scopes persist across tasks, review and operation handles do not',async t=>{
  const {agent,connect,requests,cancelled}=await fixture(t)
  const {client,call,list}=await connect()
  agent.approveWorkspace(client,undefined,[scope()])
  const [draft,g]=await list()
  assert.equal(draft.grantType,'draft')
  assert.equal(g.revokeId,undefined)
  const oldButton=agent.status().grants.find(x=>x.id===g.id).revokeId
  assert.equal((await call('read_range',{grantId:g.id})).text,'Cost 20')
  const job=await call('request_job',{kind:'sources'})
  assert.equal(job.status,'active')
  const input={grantId:g.id,operationId:'fix',revision:0,start:5,end:7,expected:'20',replacement:'30'}
  assert.equal((await call('propose_edit',input)).status,'queued')
  await call('end_job',{jobId:job.jobId})
  assert.deepEqual(cancelled,[requests[0].id])
  assert.equal(agent.decision(requests[0].id,'applied'),false)
  const next=await call('request_job',{kind:'sources'})
  assert.equal(next.status,'active')
  const [,fresh]=await list()
  assert.notEqual(fresh.id,g.id)
  await assert.rejects(call('read_range',{grantId:g.id}),/grant/)
  await delay(1050)
  await assert.rejects(call('propose_edit',{...input,grantId:fresh.id}),/operation ID/)
  assert.equal((await call('read_range',{grantId:fresh.id})).text,'Cost 20')
  agent.revoke(oldButton)
  assert.equal((await call('job_status')).status,'needs_refresh')
  assert.deepEqual((await list()).map(g=>g.grantType),['draft'])
})
test('automatic unsaved draft is once only, revocable and isolated from other connections',async t=>{
  const {agent,connect,requests}=await fixture(t)
  const a=await connect(),b=await connect()
  const [draft]=await a.list()
  const args={grantId:draft.id,name:'Draft.md',text:'Example',operationId:'write'}
  assert.equal((await a.call('create_draft',args)).status,'created')
  assert.equal((await a.call('create_draft',args)).status,'created')
  assert.equal(requests.length,1)
  assert.equal(requests[0].automaticDraft,true)
  assert.equal(requests[0].sourceFree,true)
  agent.revoke(draft.id)
  assert.equal((await a.call('request_job',{kind:'draft'})).status,'needs_approval')
  assert.deepEqual(await a.list(),[])
  await assert.rejects(b.call('create_draft',args))
  agent.disconnect(a.client)
  const c=await connect(false)
  assert.equal((await c.list()).status,'idle')
  assert.equal(agent.status().grants.some(g=>g.client===c.client),false)
})
test('comparison requires only missing scopes, keeps absolute expiry, and loses access on change',async t=>{
  const {agent,connect}=await fixture(t)
  const a=await connect(),b=await connect()
  const {jobId,status}=await a.call('request_job',{kind:'comparison'})
  assert.equal(status,'needs_approval')
  const source=scope()
  const csv='Item,Cost\na,10'
  const expiresAt=Date.now()+60000
  const table={docId:'sheet',name:'Sheet.csv',revision:1,grantType:'rows',text:csv,start:0,end:csv.length,projectionRows:[1],actions:['list','read','aggregate_rows'],expiresAt}
  agent.approveWorkspace(a.client,jobId,[source])
  assert.equal((await a.call('job_status')).status,'needs_approval')
  agent.approveWorkspace(a.client,jobId,[table])
  assert.equal((await a.call('job_status')).status,'active')
  agent.endJob(a.client,jobId)
  assert.equal((await a.call('request_job',{kind:'comparison'})).status,'active')
  const [,document,rows]=await a.list()
  assert.equal(rows.expiresAt,expiresAt)
  assert.equal((await b.list()).length,1)
  await assert.rejects(b.call('read_range',{grantId:document.id}))
  agent.invalidate('sheet',2)
  assert.equal((await a.call('job_status')).status,'needs_refresh')
  assert.equal((await a.call('read_range',{grantId:document.id})).text,source.text)
  agent.disconnect(a.client)
  assert.ok(agent.status().grants.every(g=>g.client===b.client))
})
test('custom request can use just the approved import preview without draft authority',async t=>{
  const {agent,connect}=await fixture(t)
  const {client,call,list}=await connect()
  agent.revoke((await list())[0].id)
  const {jobId,status}=await call('request_job',{kind:'custom'})
  assert.equal(status,'needs_approval')
  const id=agent.approveImport({client,jobId,format:'csv',summary:'One row',preview:'a,b',expiresAt:Date.now()+60000})
  assert.equal((await call('job_status')).status,'active')
  assert.deepEqual((await list()).map(g=>g.id),[id])
  agent.endJob(client,jobId)
  assert.deepEqual(await list(),[])
})
