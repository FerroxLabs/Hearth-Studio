const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {createInterface}=require('node:readline')
const {setTimeout:delay}=require('node:timers/promises')
const {createAgent}=require('../electron/agent.cjs')
const {run}=require('../electron/agent-m3.cjs')
const all=['A','B','C','D']
async function session(t,offered=all){
  const studio=createAgent({candidateC:true,send:()=>assert.fail('unexpected change')})
  const clients=[]
  t.after(async()=>{for(const c of clients)c.destroy();await studio.stop()})
  await studio.start({waves:offered})
  async function connect(version,waves,job=true){
    const socket=net.createConnection(studio.config('Local test').env.HEARTH_AGENT_SOCKET)
    clients.push(socket)
    const lines=createInterface({input:socket})[Symbol.asyncIterator]()
    const receive=async()=>JSON.parse((await lines.next()).value)
    const write=frame=>socket.write(JSON.stringify(frame)+'\n')
    write({type:'pair',name:'Same name'})
    const challenge=await receive()
    const id=studio.status().pending[0].id
    studio.confirm(id,challenge.code)
    assert.equal((await receive()).type,'paired')
    let seq=0
    async function rpc(method,params){
      write({jsonrpc:'2.0',method,params,id:++seq})
      return receive()
    }
    const hello=await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{experimental:{hearth:{version,waves,job}}}})
    const tool=(name,args)=>rpc('tools/call',{name,arguments:args})
    async function wait(){
      const until=Date.now()+30000
      write({jsonrpc:'2.0',method:'notifications/hearth/share_wait',params:{until}})
      await rpc('ping',{})
      return until
    }
    return {id,hello,rpc,tool,wait}
  }
  return {studio,connect}
}
test('M3 needs full bilateral consent, older negotiation cannot inherit expanded tools',{timeout:10000},async t=>{
  const {connect}=await session(t)
  assert.ok((await connect('3.0',['A','D'])).hello.error)
  assert.ok((await connect('3.0',all,false)).hello.error)
  const older=await connect('2.0',all,false)
  assert.equal((await older.rpc('tools/list',{})).result.tools.length,18)
  assert.ok((await older.tool('build_table_report',{})).error)
  const legacy=await connect('1.0',[],false)
  assert.equal((await legacy.rpc('tools/list',{})).result.tools.length,5)
  const off=await session(t,['A','B','C'])
  assert.ok((await off.connect('3.0',all)).hello.error)
})
test('same display names never share grants, reports, expiry, or raw rows',{timeout:10000},async t=>{
  const {studio,connect}=await session(t)
  const owner=await connect('3.0',all),other=await connect('3.0',all)
  assert.equal((await owner.rpc('tools/list',{})).result.tools.length,34)
  function add(client,shareUntil,text,actions,rows=false){
    return studio.grant({client,shareUntil,docId:'fixture',name:rows?'Costs.csv':'Note.md',
      text,revision:1,start:0,end:text.length,expiresAt:Date.now()+60000,
      actions:['list',...actions],...(rows?{grantType:'rows'}:{})}).id
  }
  const until=await owner.wait(),otherUntil=await other.wait()
  const first=add(owner.id,until,'One café',['read'])
  const second=add(other.id,otherUntil,'Private control',['read'])
  const table=add(owner.id,until,'Group,Value\nA,7',['describe_table','aggregate_rows'],true)
  const locked=add(owner.id,until,'Do not share',['propose'])
  const stats=id=>owner.tool('get_document_statistics',{grantId:id})
  assert.ok((await stats(first)).error)
  studio.finishSharing(owner.id,until)
  studio.finishSharing(other.id,otherUntil)
  await delay(1050)
  assert.ok((await stats(first)).result)
  for(const denied of [locked,table,second])assert.match((await stats(denied)).error.message,/M3_SCOPE/)
  assert.match((await owner.tool('summarize_distribution',{grantId:table,measure:'c2'})).error.message,/M3_SCOPE/)
  assert.match((await owner.tool('build_evidence_report',{grantIds:[first,second],query:'control'})).error.message,/M3_SCOPE/)
  assert.match((await owner.tool('get_document_statistics',{grantId:first,extra:true})).error.message,/M3_INPUT/)
  studio.revoke(first)
  assert.match((await stats(first)).error.message,/M3_SCOPE/)
  assert.ok((await other.tool('get_document_statistics',{grantId:second})).result)
})
test('M3 review wait ends without inferring approval and respects lost status access',async()=>{
  const args={operationId:'test',timeoutMs:150}
  let current={status:'queued'}
  const wait=()=>run('wait_for_review',args,{receipt:()=>current})
  assert.equal((await wait()).status,'queued')
  const pending=wait()
  current=undefined
  await assert.rejects(pending,/M3_SCOPE/)
  await assert.rejects(run('wait_for_review',{...args,timeoutMs:30000},{}),/M3_INPUT/)
})

test('creation-only jobs cannot discover source metadata or authorize other operations',{timeout:10000},async t=>{
  const {studio,connect}=await session(t)
  const owner=await connect('3.0',all),other=await connect('3.0',all)
  const until=await owner.wait(),next=await other.wait()
  assert.throws(()=>studio.stageDraft(owner.id,until-1,5))
  assert.throws(()=>studio.stageDraft(owner.id,until,60))
  const permission=studio.stageDraft(owner.id,until,5)
  assert.throws(()=>studio.stageDraft(owner.id,until,5))
  const access={grantId:permission.id}
  const args={...access,name:'Fresh.md',text:'New draft',operationId:'new'}
  assert.ok((await owner.tool('create_draft',args)).error)
  studio.finishSharing(owner.id,until)
  studio.stageDraft(other.id,next,1)
  studio.finishSharing(other.id,next)
  const listed=JSON.parse((await owner.tool('list_shared_documents',{})).result.content[0].text)
  assert.deepEqual(listed,[permission])
  assert.deepEqual(Object.keys(permission).sort(),['actions','client','expiresAt','grantType','id','name'])
  assert.equal(permission.grantType,'draft')
  assert.ok((await other.tool('create_draft',args)).error)
  assert.ok((await owner.tool('read_range',access)).error)
  assert.ok((await owner.tool('get_document_statistics',access)).error)
  assert.ok((await owner.tool('get_revision',access)).error)
  await delay(1050)
  assert.ok((await owner.tool('prepare_export',{...access,format:'html',operationId:'export'})).error)
  assert.ok((await owner.tool('propose_edit',{...access,operationId:'edit',revision:0,start:0,end:0,expected:'',replacement:'insert'})).error)
  studio.revoke(permission.id)
  assert.ok((await owner.tool('create_draft',args)).error)
  assert.deepEqual(JSON.parse((await owner.tool('list_shared_documents',{})).result.content[0].text),[])
})

test('unanswered draft ends before the transport watchdog, preserving other work',{timeout:36000},async t=>{
  // A disposable approval sink intentionally never answers.
  const studio=createAgent({candidateC:true,send:()=>{}})
  const socket=new net.Socket()
  t.after(async()=>{socket.destroy();await studio.stop()})
  await studio.start({waves:all})
  socket.connect(studio.config('Timeout test').env.HEARTH_AGENT_SOCKET)
  const lines=createInterface({input:socket})[Symbol.asyncIterator]()
  const receive=async()=>JSON.parse((await lines.next()).value)
  const send=frame=>socket.write(JSON.stringify(frame)+'\n')
  send({type:'pair',name:'Timeout test'})
  const challenge=await receive(),id=studio.status().pending[0].id
  studio.confirm(id,challenge.code)
  await receive()
  const rpc=async(id,method,params)=>{
    send({jsonrpc:'2.0',id,method,params})
    return receive()
  }
  await rpc(1,'initialize',{protocolVersion:'2025-06-18',capabilities:{experimental:{hearth:{version:'3.0',waves:all,job:true}}}})
  const until=Date.now()+60000
  send({jsonrpc:'2.0',method:'notifications/hearth/share_wait',params:{until}})
  await rpc(2,'ping',{})
  const grant=studio.stageDraft(id,until,5)
  studio.finishSharing(id,until)
  const denied=await rpc(3,'tools/call',{name:'create_draft',arguments:{name:'Unanswered.md',operationId:'unanswered',grantId:grant.id,text:'Test'}})
  assert.match(denied.error.message,/did not accept/)
  assert.equal(studio.status().clients.length,1)
  const list=await rpc(4,'tools/call',{name:'list_shared_documents',arguments:{}})
  assert.deepEqual(JSON.parse(list.result.content[0].text),[grant])
})
