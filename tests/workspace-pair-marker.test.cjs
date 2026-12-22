// Real local transport, disposable launcher streams and simulated popup. No
// confirmation or document data. The marker is only a request for consent.
const test=require('node:test')
const assert=require('node:assert/strict')
const net=require('node:net')
const {PassThrough}=require('node:stream')
const {EventEmitter,once}=require('node:events')
const {serveWorkspace}=require('../scripts/murage-stdio.cjs')
const {createTransport}=require('../electron/agent-transport.cjs')

test('workspace discovery explains connection approval and pairing marks only the matching peer',{timeout:5000},async t=>{
  const paired=new EventEmitter()
  const transport=createTransport({onPair:req=>paired.emit('request',req),onDisconnect:()=>{},onRequest:()=>assert.fail('unexpected RPC')})
  const endpoint=await transport.start()
  t.after(()=>transport.stop())
  const input=new PassThrough(),output=new PassThrough(),replies=[]
  output.on('data',chunk=>replies.push(JSON.parse(chunk)))
  t.after(serveWorkspace(input,output,{
    label:'Synthetic',resolve:()=>({waves:['A','B','C','D'],endpoint}),
    connect:address=>net.createConnection(address),
    show:()=>Object.assign(new EventEmitter(),{kill(){}})
  }))
  function send(id,method,params={}){
    input.write(JSON.stringify({id,jsonrpc:'2.0',method,params})+'\n')
  }
  send(1,'initialize',{protocolVersion:'2025-06-18'})
  send(2,'tools/list')
  const {instructions}=replies[0].result
  assert.match(instructions,/create_draft opens a new unsaved draft automatically/)
  assert.match(instructions,/inherit no permissions/)
  const descriptions=Object.fromEntries(replies[1].result.tools.map(tool=>[tool.name,tool.description]))
  assert.match(descriptions.request_job,/missing or changed access/)
  assert.match(descriptions.job_status,/idle.*list_shared_documents/)
  assert.match(descriptions.end_job,/Cancel pending actions and rotate grant IDs/)
  assert.equal(transport.pending().length,0)
  const incoming=once(paired,'request')
  send(3,'tools/call',{name:'job_status',arguments:{}})
  assert.equal(replies[2].result.structuredContent.status,'pairing_required')
  const [workspace]=await incoming
  assert.equal(workspace.workspace,true)
  for(const extra of [{},{workspace:true},{workspace:'1'}]){
    const request=once(paired,'request')
    const socket=net.createConnection(endpoint)
    t.after(()=>socket.destroy())
    socket.write(JSON.stringify({type:'pair',name:'Synthetic',...extra})+'\n')
    const [peer]=await request
    assert.ok(!Object.hasOwn(peer,'workspace'))
    assert.deepEqual(transport.pending().filter(p=>p.workspace).map(p=>p.id),[workspace.id])
    assert.ok(!Object.hasOwn(transport.pending().find(p=>p.id===peer.id),'workspace'))
    transport.deny(peer.id)
  }
  assert.equal(transport.clients().length,0)
})

test('workspace coverage checks the required approved scopes before reuse',()=>{
  const {covers}=require('../electron/agent-workspace.cjs')
  const draft={grantType:'draft'}
  const rows={grantType:'rows',actions:['read','aggregate_rows']}
  const brief={actions:['read','propose']}
  assert.equal(covers('draft',[draft],0),true)
  assert.equal(covers('sources',[draft],0),false)
  assert.equal(covers('comparison',[rows,draft],0),false)
  assert.equal(covers('comparison',[rows,brief,draft],0),true)
  assert.equal(covers('custom',[],0),false)
})
