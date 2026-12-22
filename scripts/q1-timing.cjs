// Reduce ONE Q1 timing on ONE target, cache state and load. No benchmark,
// hardware attestation, trace validation or release signoff is performed.
// rtk proxy node scripts/q1-timing.cjs paired.json
// Input is {primary,repeat}. See tests/q1-timing.test.cjs for complete examples.
// Each run references the frozen G0 manifest (hardware, OS build, SSD,
// display, filesystem, free space, cache protocol and substitution decision),
// retained 20-run baseline and native evidence by SHA-256. Keep actual traces
// and raw runs alongside the input. Use anonymous operator and machine IDs.
// CLI exits 1 on invalid input, 2 on a review flag, 0 on clean arithmetic only.
const {readFileSync} = require('node:fs')
const {isDeepStrictEqual} = require('node:util')

// [start-to-end measure, statistic, budget in milliseconds]. Report-only
// endpoints have no threshold. Keep A3 proposed Undo checks separate.
const metrics = {
  blankLaunch: ['process-to-first-edit','median',2000],
  osLaunch: ['os-invocation-to-first-edit'],
  open1MiB: ['dispatch-to-accepted-edit','p95',500],
  open10MiB: ['dispatch-to-accepted-edit'],
  typing: ['os-input-to-presented-frame','p95',50],
  actionAck: ['command-to-visible-ack','p95',100],
  cancelAck: ['cancel-to-visible-ack','p95',250],
  workerStop: ['cancel-to-worker-exit','max',2000],
  csvPage: ['open-to-usable-page','p95',2000],
  csvProfile: ['open-to-complete-profile','p95',10000],
  vaultList: ['open-to-usable-list','p95',2000],
  vaultIndex: ['open-to-complete-index','p95',30000],
  vaultSearch: ['indexed-query-to-visible-result','p95',300],
  undo100k: ['command-to-completed-undo','p95',250],
  undo250k: ['command-to-completed-undo','p95',1000]
}
const peakLimit = 1536 * 1024 ** 2
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const id = value => typeof value === 'string' && /^[A-Za-z0-9_.-]{1,96}$/.test(value)
const check = (ok,field) => { if (!ok) throw Error('Invalid or missing '+field) }

const only = (o,fields) => o && Object.keys(o).every(k=>fields.includes(k))
function validate(run, label) {
  check(only(run,['runId','operatorId','traceSha256','context','batches']) && id(run.runId) && id(run.operatorId),label+' identity')
  check(digest(run.traceSha256),label+' trace')
  const c = run.context
  check(only(c,['metric','platform','machineId','powerMode','load','counter','traceKind','manifestSha256','buildSha256','fixtureSha256','baselineSha256','nativePackaged','nativeTrace','counterUnit','cache','endpoint','freshProfiles']) && typeof c.metric==='string' && Object.hasOwn(metrics,c.metric),label+' metric')
  check(['darwin-arm64','win32-x64','linux-x64'].includes(c.platform),label+' platform')
  for (const field of ['machineId','powerMode','load','counter','traceKind']) check(id(c[field]),label+' '+field)
  for (const field of ['manifestSha256','buildSha256','fixtureSha256','baselineSha256']) {
    check(digest(c[field]),label+' '+field)
  }
  check(c.nativePackaged === true && c.nativeTrace === true && c.counterUnit === 'bytes',label+' capture')
  const traces = {'darwin-arm64':'instruments','win32-x64':'wpr','linux-x64':'perfetto'}
  check(c.traceKind===traces[c.platform] || c.traceKind==='reviewed-equivalent',label+' native trace kind')
  check(['cold','warm'].includes(c.cache),label+' cache')
  check(c.endpoint === metrics[c.metric][0],label+' endpoint')
  if (c.metric === 'typing') check(['calculation','indexing','export'].includes(c.load),label+' typing load')
  if (['blankLaunch','osLaunch'].includes(c.metric)) check(c.freshProfiles === true,label+' launch profiles')
  const n = c.metric === 'typing' ? 200 : 20
  check(Array.isArray(run.batches) && run.batches.length === 5,label+' batches')
  for (const [index,batch] of run.batches.entries()) {
    const where = label+' batch '+(index+1)
    check(only(batch,['batch','trials','peakTreeBytes']) && batch.batch === index+1 && Array.isArray(batch.trials) && batch.trials.length === n,where)
    check(Number.isSafeInteger(batch.peakTreeBytes) && batch.peakTreeBytes > 0,where+' peakTreeBytes')
    for (const [j,trial] of batch.trials.entries()) {
      const t = where+' trial '+(j+1)
      check(only(trial,['trial','ms','failure']) && trial.trial === j+1,t)
      check(trial.failure === null || id(trial.failure),t+' failure')
      check((Number.isFinite(trial.ms) && trial.ms >= 0) ||
        (trial.ms === null && trial.failure !== null), t+' elapsed milliseconds')
    }
  }
}

const ascending = (a,b) => a-b
const rank = (sorted,fraction) => sorted[Math.ceil(fraction*sorted.length)-1]
function summarize(values) {
  if (values.includes(null)) return null // Never compute a percentile on survivors.
  const sorted = [...values].sort(ascending)
  const mid = sorted.length/2
  const median = sorted[mid-1]/2 + sorted[mid]/2
  return {median,p95:rank(sorted,.95),max:sorted.at(-1)}
}

// Enumerate all 5^5 ordered draws with replacement. Each draw copies the
// whole batch, preserving dependence between adjacent keys in one sequence.
function interval(groups) {
  const estimates = []
  for (let sample=0;sample<5**5;sample++) {
    let code = sample
    const draw = []
    for (let i=0;i<5;i++) {
      draw.push(...groups[code%5])
      code = Math.floor(code/5)
    }
    estimates.push(rank(draw.sort(ascending),.95))
  }
  estimates.sort(ascending)
  return [rank(estimates,.025),rank(estimates,.975)]
}

function reduceRun(run,stat,limit) {
  const groups = run.batches.map(batch=>batch.trials.map(trial=>trial.ms))
  const failures = []
  const overBudget = []
  function timing(values,group) {
    const result = summarize(values)
    if (result && stat && result[stat]>limit) overBudget.push(group)
    return result
  }
  const batches = run.batches.map(({batch,trials,peakTreeBytes},i)=>{
    for (const {trial,failure} of trials) if (failure!==null) failures.push({batch,trial,failure})
    return {batch,peakTreeBytes,timingMs:timing(groups[i],batch)}
  })
  const pooledMs = timing(groups.flat(),'pooled')
  const peakTreeBytes = Math.max(...batches.map(b=>b.peakTreeBytes))
  return {
    runId:run.runId, traceSha256:run.traceSha256, batches, failures,
    pooledMs, p95IntervalMs:pooledMs ? interval(groups) : null, overBudget,
    peakTreeBytes, peakExceeded:peakTreeBytes>peakLimit
  }
}

// Compare the reported decimal measurements in common units. IEEE-754
// subtraction alone makes 49.9 -> 54.89 appear greater than exactly 10%.
function repeatChange(primary,repeat) {
  if (primary===undefined || repeat===undefined) return {investigateRepeat:true,absoluteChangePctOfPrimary:null}
  function decimal(value) {
    const [mantissa,exponent='0']=String(value).split('e')
    const [whole,fraction='']=mantissa.split('.')
    return {units:BigInt(whole+fraction),power:Number(exponent)-fraction.length}
  }
  const values = [decimal(primary),decimal(repeat)]
  const power = Math.min(...values.map(value=>value.power))
  const [a,b] = values.map(value=>value.units * 10n**BigInt(value.power-power))
  const delta = a>b ? a-b : b-a
  const percent = primary>0 ? Math.abs(repeat-primary)/primary*100 : null
  return {
    investigateRepeat:delta*10n>a,
    absoluteChangePctOfPrimary:delta===0n ? 0 : delta*10n===a ? 10 : Number.isFinite(percent) ? percent : null
  }
}

function reduceQ1(input) {
  validate(input?.primary,'primary')
  validate(input?.repeat,'repeat')
  const {primary,repeat} = input
  check(isDeepStrictEqual(primary.context,repeat.context),'matching run context')
  for (const key of ['runId','operatorId','traceSha256']) {
    check(primary[key]!==repeat[key],'independent '+key)
  }
  const {context} = primary
  const [,stat,limit] = metrics[context.metric]
  const a = reduceRun(primary,stat,limit)
  const b = reduceRun(repeat,stat,limit)
  const x = a.pooledMs?.p95, y = b.pooledMs?.p95
  // Relative to the primary p95. A nonzero repeat against zero must be reviewed.
  const {investigateRepeat,absoluteChangePctOfPrimary} = repeatChange(x,y)
  const reviewRequired = investigateRepeat || [a,b].some(r=>r.failures.length>0 || r.peakExceeded || r.overBudget.length>0)
  return {
    scope:'Single metric arithmetic only. Native evidence and independent review still required.',
    context, timingBudget:stat ? {stat,limitMs:limit} : null, peakLimitBytes:peakLimit,
    primary:a,repeat:b, absoluteChangePctOfPrimary,
    investigateRepeat,reviewRequired
  }
}

module.exports = {reduceQ1,summarize,interval}
if (require.main===module) {
  try {
    check(process.argv.length===3,'paired JSON input path')
    const result=reduceQ1(JSON.parse(readFileSync(process.argv[2],'utf8')))
    console.log(JSON.stringify(result,null,2))
    if (result.reviewRequired) process.exitCode=2
  } catch (error) {
    console.error(error.message.startsWith('Invalid or missing ') ? error.message : 'Cannot read paired timing evidence.')
    process.exitCode=1
  }
}
