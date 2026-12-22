// Protocol fixture only. Disposable stdio peers have no access to Hearth.
// Model three host exit policies at the pending and queued response boundaries.
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import test from 'node:test'

if(process.argv[2]==='--fixture-peer'){
  let state='idle'
  for await(const line of createInterface({input:process.stdin})){
    const {id,method,params}=JSON.parse(line)
    const names=['request_job','queue_review','job_status']
    let result
    if(method==='initialize')result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
    else if(method==='notifications/initialized')continue
    else if(method==='tools/list')result={tools:names.map(name=>({name,inputSchema:{type:'object',properties:{}}}))}
    else{
      assert.equal(method,'tools/call')
      assert.ok(names.includes(params.name))
      if(params.name==='request_job')state='pending'
      if(params.name==='queue_review'){
        assert.equal(state,'pending')
        // Simulate an operator decision between calls. No content or grants.
        state='queued'
      }
      result={content:[{type:'text',text:JSON.stringify({state})}]}
    }
    console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
  }
}else{
  async function peer(t){
    const p=spawn(process.execPath,[fileURLToPath(import.meta.url),'--fixture-peer'],{stdio:['pipe','pipe','inherit'],env:{}})
    t.after(()=>{if(p.exitCode===null)p.kill()})
    const exited=once(p,'exit')
    const stream=createInterface({input:p.stdout})[Symbol.asyncIterator]()
    let seq=0
    async function rpc(method,params={}){
      const id=++seq
      p.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
      const frame=JSON.parse((await stream.next()).value)
      assert.equal(frame.id,id)
      return frame.result
    }
    await rpc('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'fixture-host',version:'1'}})
    p.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n')
    assert.deepEqual((await rpc('tools/list')).tools.map(t=>t.name),['request_job','queue_review','job_status'])
    return {
      async check(name,state){
        const value=await rpc('tools/call',{name,arguments:{}})
        assert.deepEqual(JSON.parse(value.content[0].text),{state})
      },
      async end(){p.stdin.end();assert.deepEqual(await exited,[0,null])}
    }
  }
  for(const policy of ['exit-pending','exit-queued','persistent']){
    test('simulated host lifetime '+policy,{timeout:10000},async t=>{
      const host=await peer(t)
      await host.check('request_job','pending')
      if(policy!=='exit-pending')await host.check('queue_review','queued')
      if(policy==='persistent')await host.check('job_status','queued')
      await host.end()
      const next=await peer(t)
      await next.check('job_status','idle')
      await next.end()
    })
  }
}
