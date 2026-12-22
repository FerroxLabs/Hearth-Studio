// Synthetic timings only. Identity fields are placeholders for native captures.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {reduceQ1} = require('../scripts/q1-timing.cjs')
const {spawnSync} = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

function pair(overrides={}) {
  const context = {
    platform:'darwin-arm64',machineId:'fixture',powerMode:'mains',cache:'cold',
    manifestSha256:'1'.repeat(64),fixtureSha256:'2'.repeat(64),buildSha256:'3'.repeat(64),
    baselineSha256:'4'.repeat(64),traceKind:'instruments',counter:'treeResident',counterUnit:'bytes',
    metric:'open1MiB',load:'none',endpoint:'dispatch-to-accepted-edit',nativePackaged:true,nativeTrace:true,...overrides
  }
  function run(runId){
    return {runId,operatorId:'operator-'+runId,traceSha256:runId.repeat(64),context:{...context},
      batches:Array.from({length:5},(_,i)=>({batch:i+1,peakTreeBytes:1536*1024**2,
        trials:Array.from({length:context.metric==='typing'?200:20},(_,j)=>({trial:j+1,ms:100,failure:null}))
      }))}
  }
  return {primary:run('a'),repeat:run('b')}
}
function fill(run,ms){
  for(const b of run.batches) for(const trial of b.trials) trial.ms=ms
}

test('batch and pooled nearest ranks, ordinary median, and exhaustive clustered bootstrap',()=>{
  const data=pair()
  for(const r of Object.values(data)){
    for(const b of r.batches)for(const trial of b.trials)trial.ms=b.batch*100
  }
  const q=reduceQ1(data)
  assert.deepEqual(q.primary.pooledMs,{median:300,p95:500,max:500})
  // All five sampled batches have at least 20 samples, so p95 is the
  // maximum sampled batch. P(max<=100)=1/3125, P(max<=200)=32/3125,
  // P(max<=300)=243/3125. Thus the percentile interval is [300,500].
  assert.deepEqual(q.primary.p95IntervalMs,[300,500])
  assert.equal(q.reviewRequired,false)
  const ascending=pair()
  for(const r of Object.values(ascending))for(const b of r.batches)
    for(const trial of b.trials)trial.ms=(b.batch-1)*20+trial.trial
  const result=reduceQ1(ascending)
  assert.deepEqual(result.primary.batches[0].timingMs,{median:10.5,p95:19,max:20})
  assert.deepEqual(result.primary.pooledMs,{median:50.5,p95:95,max:100})
})

test('repeat discrepancy uses primary as denominator, including zero, both directions and exact boundary',()=>{
  for(const [primary,repeat,flag,percent] of [[100,110,false,10],[100,89,true,11],[100,111,true,11],[0,0,false,0],[0,1,true,null]]){
    const data=pair()
    fill(data.primary,primary)
    fill(data.repeat,repeat)
    const result=reduceQ1(data)
    assert.equal(result.investigateRepeat,flag)
    assert.equal(result.absoluteChangePctOfPrimary,percent)
  }
  for(const [x,y] of [[49.9,54.89],[0.1,0.09],[1e-8,1.1e-8]]){
    const data=pair()
    fill(data.primary,x);fill(data.repeat,y)
    const result=reduceQ1(data)
    assert.equal(result.investigateRepeat,false)
    assert.equal(result.absoluteChangePctOfPrimary,10)
  }
  const over=pair()
  fill(over.primary,49.9);fill(over.repeat,54.890001)
  assert.equal(reduceQ1(over).investigateRepeat,true)
})

test('typing loads, memory, timing and worker deadline use their own budgets',()=>{
  for(const load of ['calculation','indexing','export']){
    const data=pair({metric:'typing',endpoint:'os-input-to-presented-frame',load})
    fill(data.primary,50);fill(data.repeat,50)
    data.repeat.batches[4].peakTreeBytes++
    const result=reduceQ1(data)
    assert.equal(result.primary.peakExceeded,false)
    assert.equal(result.repeat.peakExceeded,true)
    assert.equal(result.reviewRequired,true)
    assert.deepEqual(result.timingBudget,{stat:'p95',limitMs:50})
  }
  const data=pair({metric:'workerStop',endpoint:'cancel-to-worker-exit'})
  data.primary.batches[1].trials[0].ms=2001
  assert.deepEqual(reduceQ1(data).primary.overBudget,[2,'pooled'])
  const launch=pair({metric:'blankLaunch',endpoint:'process-to-first-edit',freshProfiles:true})
  fill(launch.primary,2000)
  launch.primary.batches[0].trials[2].ms=2400
  assert.deepEqual(reduceQ1(launch).primary.overBudget,[])
  assert.equal(reduceQ1(pair({metric:'osLaunch',endpoint:'os-invocation-to-first-edit',freshProfiles:true})).timingBudget,null)
})

test('failed trials remain identified, a missing timing never becomes a survivor percentile',()=>{
  const data=pair()
  Object.assign(data.primary.batches[0].trials[4],{ms:null,failure:'timeout'})
  data.repeat.batches[4].trials[0].failure='lost-edit'
  const result=reduceQ1(data)
  assert.deepEqual(result.primary.failures,[{batch:1,trial:5,failure:'timeout'}])
  assert.deepEqual(result.repeat.failures,[{batch:5,trial:1,failure:'lost-edit'}])
  assert.equal(result.primary.pooledMs,null)
  assert.equal(result.primary.p95IntervalMs,null)
  assert.equal(result.investigateRepeat,true)
  assert.equal(result.reviewRequired,true)
})

test('reject absent, mixed, diagnostic, truncated, duplicate and malformed evidence',()=>{
  for(const breakRun of [
    r=>{r.operatorId='operator-a'},r=>{r.traceSha256='a'.repeat(64)},r=>{r.runId='a'},
    r=>{r.context.cache='warm'},r=>{r.context.load='other'},r=>{r.context.counter='other'},
    r=>{r.context.buildSha256='7'.repeat(64)},r=>{r.context.fixtureSha256='8'.repeat(64)},
    r=>{delete r.context.manifestSha256},r=>{delete r.context.powerMode},r=>{r.context.nativePackaged=false},
    r=>{r.batches.pop()},r=>{r.batches[0].trials.pop()},r=>{r.batches[4].batch=3},
    r=>{r.batches[0].trials[1].trial=1},r=>{r.batches[1].cache='warm'},r=>{delete r.batches[2].peakTreeBytes},
    r=>{delete r.batches[3].trials[0].failure},
    ...[null,NaN,Infinity,-1,'100'].map(ms=>r=>{r.batches[0].trials[0].ms=ms})
  ]){
    const data=pair()
    breakRun(data.repeat)
    assert.throws(()=>reduceQ1(data),/Invalid or missing/)
  }
  for(const cfg of [{traceKind:'rAF'},{counterUnit:'KiB'},{nativeTrace:false},
    {metric:'blankLaunch',endpoint:'process-to-first-edit'},
    {metric:'typing',load:'none',endpoint:'os-input-to-presented-frame'},
    {metric:'undo100k',endpoint:'command-to-visible-ack'}]){
    assert.throws(()=>reduceQ1(pair(cfg)),/Invalid or missing/)
  }
})

test('CLI separates malformed evidence from findings, leaves raw input unchanged',t=>{
  const dir=fs.mkdtempSync(path.join(process.cwd(),'.q1-fixture-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const file=path.join(dir,'paired.json')
  const data=pair()
  const run=()=>{
    const raw=JSON.stringify(data)
    fs.writeFileSync(file,raw)
    const output=spawnSync(process.execPath,[require.resolve('../scripts/q1-timing.cjs'),file],{encoding:'utf8'})
    assert.equal(fs.readFileSync(file,'utf8'),raw)
    return output
  }
  assert.equal(run().status,0)
  data.repeat.batches[2].trials[0].failure='missing-frame'
  const flagged=run()
  assert.equal(flagged.status,2)
  assert.equal(JSON.parse(flagged.stdout).reviewRequired,true)
  delete data.repeat
  assert.equal(run().status,1)
})
