const fs = require('node:fs/promises')
const path = require('node:path')
const {createHash, randomUUID} = require('node:crypto')
const files = require('./files.cjs')
const purpose = 'studio-kept-v1'
const digest = text => createHash('sha256').update(text).digest('hex')
const unavailable = () => new Error('History unavailable. Reopen the saved file or continue without history.')

// Keep fingerprints, never prior body text. Compare positions conservatively.
function sections(text,locations) {
  const hashes=[]
  let current=[], fence='', start=1
  function finish(){
    hashes.push(digest(current.join('\n')))
    if(locations)locations.push({line:start,title:current[0]?.match(/^ {0,3}#{1,6}\s+(.+)/)?.[1].slice(0,100) || 'Opening text'})
    start+=current.length
    current=[]
  }
  for(const line of text.split(/\r\n?|\n/)){
    const marker=line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
    if(marker) {
      if(!fence)fence=marker
      else if(marker.startsWith(fence)&&!line.trimStart().slice(marker.length).trim())fence=''
    }
    if(!fence && /^ {0,3}#{1,6}\s/.test(line) && current.length){
      finish()
    }
    current.push(line)
    if(hashes.length>=512)return []
  }
  finish()
  return hashes
}
function compare(before,now) {
  if(!before.length||before.length!==now.length)return null
  return now.flatMap((hash,i)=>hash===before[i]?[]:[i+1])
}
// Only v3 pivots retain reviewed group labels. No raw rows,
// prompt grants, prior source bodies or executable expressions.
const secret=/(?<![\p{L}\p{N}_])sk-(flux-|ant-)?[\w-]{12,}/iu
function label(value,limit=128){
  if(typeof value!=='string'||!value.trim()||value.length>limit||secret.test(value))throw unavailable()
  return value
}
const validAmount=n=>Number.isSafeInteger(n)&&Math.abs(n)<=999999999999999
function check(ok){if(!ok)throw issue('ineligible')}
function exact(obj,keys){
  check(obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).length===keys.length && keys.every(k=>Object.hasOwn(obj,k)))
}
function checkPivotRoles({periods,unit,recipe}){
  const {op}=recipe
  function requireValid(value){if(!value)throw issue('ineligible')}
  requireValid(periods.every((p,i)=>!i || p>periods[i-1]))
  const numeric=op!=='count'&&op!=='distinct'
  requireValid(numeric ? /^[A-Z]{3}$/.test(unit) && recipe.currency :
    unit===(op==='count'?'records':'distinct') && !recipe.currency && !recipe.adjust &&
    recipe.scale==='units' && recipe.operator==='+' && (op!=='count'||!recipe.measure))
  const roles=[recipe.id,recipe.period,recipe.group]
  if(op!=='count')roles.push(recipe.measure)
  if(numeric)roles.push(recipe.currency)
  if(recipe.adjust)roles.push(recipe.adjust)
  requireValid(roles.every(Boolean)&&new Set(roles.map(x=>x.trim().normalize('NFC').toLowerCase())).size===roles.length)
}
function groupedPivot(input,base){
  const {chartGroup,breakdown}=input
  const {recipe,unit,periods,totals,count,grand}=base
  const {op}=recipe
  function requireValid(value){if(!value)throw issue('ineligible')}
  requireValid(Array.isArray(breakdown)&&breakdown.length>0&&breakdown.length<=10000)
  checkPivotRoles(base)
  const groups=new Map()
  const columns=new Map(periods.map(period=>[period,[]]))
  let rows=0
  const cells=[]
  for(const cell of breakdown){
    requireValid(cell && Object.keys(cell).length===4 &&
      ['period','group','value','count'].every(k=>Object.hasOwn(cell,k)))
    const {group,period,value,count:size}=cell
    requireValid(typeof group==='string' && group && group.length<=160 && group===group.trim().normalize('NFC') &&
      !secret.test(group) && columns.has(period) && validAmount(value) && Number.isInteger(size)&&size>0&&size<=count)
    if(!groups.has(group))groups.set(group,new Set())
    requireValid(groups.size<=100 && (groups.size+1)*(periods.length+1)<=10000 && !groups.get(group).has(period))
    groups.get(group).add(period)
    rows+=size
    if(op==='count')requireValid(value===size)
    if(op==='distinct')requireValid(value>=1 && value<=size)
    columns.get(period).push({value,count:size})
    cells.push({group,period,value,count:size})
  }
  requireValid(rows===count && (chartGroup==='' || groups.has(chartGroup)))

  // Integer means round halves away from zero. Recover the possible signed
  // sum interval, never the sum of already rounded category means.
  function meanBounds(value,size){
    const center=BigInt(value)*BigInt(size), half=BigInt(Math.floor(size/2))
    const low=center-half+(size%2===0 && value<=0?1n:0n)
    const high=center+half-(size%2===0 && value>=0?1n:0n)
    const limit=999999999999999n
    return {low:low < -limit ? -limit : low,high:high > limit ? limit : high}
  }
  function aggregate(parts,value){
    requireValid(parts.length)
    const size=parts.reduce((n,c)=>n+c.count,0)
    if(op==='mean'){
      const bounds=meanBounds(value,size)
      let low=0n,high=0n
      for(const part of parts){
        const range=part.bounds??meanBounds(part.value,part.count)
        requireValid(range.low<=range.high)
        low+=range.low
        high+=range.high
      }
      if(low>bounds.low)bounds.low=low
      if(high<bounds.high)bounds.high=high
      requireValid(bounds.low<=bounds.high)
      return {value,count:size,bounds}
    }
    const values=parts.map(c=>c.value)
    if(op==='min')requireValid(Math.min(...values)===value)
    else if(op==='max')requireValid(Math.max(...values)===value)
    else if(op==='distinct')requireValid(value>=Math.max(...values) && value<=values.reduce((a,b)=>a+b,0))
    else requireValid(values.reduce((a,b)=>a+BigInt(b),0n)===BigInt(value))
    return {value,count:size}
  }
  aggregate(periods.map((period,i)=>aggregate(columns.get(period),totals[i])),grand)
  return {...base,version:3,chartGroup,breakdown:cells}
}
function pivotRecord(input){
  const {name,recipe:r,schema,unit,periods,totals,grand,count}=input
  check(!Object.hasOwn(input,'rate') && !Object.hasOwn(input,'numerator') && !Object.hasOwn(input,'denominator') &&
    !Object.hasOwn(r??{},'denominator'))
  const valid=validAmount
  // Month recipes omit bucket for compatibility. Older readers reject
  // quarter/year keys rather than interpreting them as monthly amounts.
  const bucket=r?.bucket===undefined?'month':r.bucket
  const key=bucket==='month'?/^\d{4}-(0[1-9]|1[0-2])$/:bucket==='quarter'?/^\d{4}-Q[1-4]$/:bucket==='year'?/^\d{4}$/:null
  // Older readers must refuse this method instead of adding every adjustment.
  if(r?.version===2){
    if(!['negative','positive'].includes(r.when)||!r.adjust||!r.measure||!r.currency||
       ['count','distinct'].includes(r.op))throw issue('ineligible')
  }else if(r?.version!==1||r.when!==undefined)throw issue('ineligible')
  if(!key||!r||!['sum','count','min','max','mean','distinct'].includes(r.op)||
      !['units','cents'].includes(r.scale)||!['+','-'].includes(r.operator)||
      !Array.isArray(periods)||!periods.length||periods.length>100||new Set(periods).size!==periods.length||
      periods.some(v=>typeof v!=='string'||!key.test(v))||
      !Array.isArray(totals)||totals.length!==periods.length||!totals.every(valid)||!valid(grand)||
      !Number.isInteger(count)||count<1||count>100000||typeof unit!=='string'||!/^([A-Z]{3}|records|distinct)$/.test(unit))throw issue('ineligible')
  const recipe={version:r.version,op:r.op,scale:r.scale,operator:r.operator,complete:false}
  if(r.version===2)recipe.when=r.when
  if(bucket!=='month')recipe.bucket=bucket
  for(const key of ['id','period','group','currency','measure','adjust']){
    recipe[key]=r[key]===''?'':label(r[key],512)
  }
  const base={version:2,name:label(name,80),schema:label(schema,16384),recipe,unit,periods,totals,grand,count}
  if(input.version===3)return groupedPivot(input,base)
  if(input.breakdown!==undefined || input.chartGroup!==undefined)throw issue('ineligible')
  return base
}
const rateCurrencies=typeof Intl.supportedValuesOf==='function'?new Set(Intl.supportedValuesOf('currency')):undefined
// Mirror the live pivot's numeric-field restriction when checking a sealed recipe.
function identifier(name){
  const words=name.replace(/([a-z\d])([A-Z])/g,'$1 $2').replace(/[_.-]+/g,' ').trim().toLowerCase()
  return /^(?:year|month|day|quarter|week|period|date|store|branch|region|rate|ratio|percent|percentage)$/.test(words)
    || /\b(?:ids?|identifier|code|zip|postal|account|phone|sku|upc|ean|isbn|vin|barcode|serial|uuid|guid)\b/.test(words)
    || /(?:\b(?:number|no|key)|#)$/.test(words)
    || /^(?:user|customer|product|order|invoice|transaction|employee|item|record)id$/.test(words)
}
const componentKeys=['numerator','denominator','count']
function rateValue({numerator,denominator,count},limit){
  check(Number.isInteger(count) && count>0 && count<=limit && validAmount(numerator) &&
    validAmount(denominator) && denominator>=count)
  const divisor=BigInt(denominator)
  const magnitude=(BigInt(Math.abs(numerator))*10000n+divisor/2n)/divisor
  check(magnitude<=999999999999999n)
  return Number(numerator<0?-magnitude:magnitude)
}
function sumComponents(parts){
  let numerator=0n,denominator=0n,count=0
  for(const part of parts){
    numerator+=BigInt(part.numerator)
    denominator+=BigInt(part.denominator)
    count+=part.count
  }
  return {numerator,denominator,count}
}
function checkComponents(parts,target){
  const {numerator,denominator,count}=sumComponents(parts)
  check(numerator===BigInt(target.numerator) && denominator===BigInt(target.denominator) && count===target.count)
}
function ratePivotRecord(input){
  const {version,name,schema,recipe:r,unit,periods,totals,grand,count,rate,chartGroup,breakdown}=input
  exact(input,['version','name','schema','recipe','unit','periods','totals','grand','count','rate',
    ...(version===3?['chartGroup','breakdown']:[])])
  const key=r?.bucket===undefined?/^\d{4}-(0[1-9]|1[0-2])$/:r.bucket==='quarter'?/^\d{4}-Q[1-4]$/:r.bucket==='year'?/^\d{4}$/:null
  exact(r,['version','op','scale','operator','complete','id','period','group','currency','measure','denominator','adjust',
    ...(r?.bucket===undefined?[]:['bucket'])])
  check(key && r.version===3 && r.op==='rate' && r.operator==='+' && r.adjust==='' && r.complete===false &&
    ['units','cents'].includes(r.scale) && unit==='%' && Number.isInteger(count) && count>0 && count<=100000 &&
    Array.isArray(periods) && periods.length>0 && periods.length<=100 &&
    Array.isArray(totals) && totals.length===periods.length && validAmount(grand))
  const recipe={version:3,op:'rate',scale:r.scale,operator:'+',complete:false}
  if(r.bucket!==undefined)recipe.bucket=r.bucket
  for(const role of ['id','period','group','currency','measure','denominator'])recipe[role]=label(r[role],512)
  recipe.adjust=''
  check(new Set(['id','period','group','currency','measure','denominator'].map(role=>recipe[role].trim().normalize('NFC').toLowerCase())).size===6 &&
    !identifier(recipe.measure) && !identifier(recipe.denominator))
  exact(rate,['currency','periods','grand'])
  check(rateCurrencies?.has(rate.currency) && Array.isArray(rate.periods) && rate.periods.length===periods.length)
  const reviewedPeriods=[]
  for(let i=0;i<periods.length;i++){
    const period=periods[i],component=rate.periods[i]
    check(typeof period==='string' && key.test(period) && (!i || period>periods[i-1]) && validAmount(totals[i]))
    exact(component,componentKeys)
    check(rateValue(component,count)===totals[i])
    reviewedPeriods.push({numerator:component.numerator,denominator:component.denominator,count:component.count})
  }
  exact(rate.grand,componentKeys)
  check(rate.grand.count===count && rateValue(rate.grand,count)===grand)
  checkComponents(reviewedPeriods,rate.grand)
  const base={version,name:label(name,80),schema:label(schema,16384),recipe,unit,periods,totals,grand,count,
    rate:{currency:rate.currency,periods:reviewedPeriods,grand:{numerator:rate.grand.numerator,denominator:rate.grand.denominator,count}}}
  if(version===2)return base
  check(Array.isArray(breakdown) && breakdown.length>0 && breakdown.length<=10000)
  const groups=new Map(),columns=new Map(periods.map(period=>[period,[]])),cells=[]
  for(const cell of breakdown){
    exact(cell,['group','period','value',...componentKeys])
    const {group,period,value,numerator,denominator,count:size}=cell
    check(typeof group==='string' && group && group.length<=160 && group===group.trim().normalize('NFC') &&
      !secret.test(group) && columns.has(period) && validAmount(value) && rateValue(cell,count)===value)
    if(!groups.has(group))groups.set(group,new Map())
    const row=groups.get(group)
    check(groups.size<=100 && (groups.size+1)*(periods.length+1)<=10000 && !row.has(period))
    const reviewed={group,period,value,numerator,denominator,count:size}
    row.set(period,reviewed)
    columns.get(period).push(reviewed)
    cells.push(reviewed)
  }
  check(chartGroup==='' || groups.has(chartGroup))
  for(let i=0;i<periods.length;i++)checkComponents(columns.get(periods[i]),reviewedPeriods[i])
  // Group subtotals must remain valid signed amounts and rates, even when
  // offsetting groups leave the overall period components unchanged.
  for(const row of groups.values()){
    const sum=sumComponents(row.values())
    check(sum.numerator>=-999999999999999n && sum.numerator<=999999999999999n && sum.denominator<=999999999999999n)
    rateValue({numerator:Number(sum.numerator),denominator:Number(sum.denominator),count:sum.count},count)
  }
  return {...base,chartGroup,breakdown:cells}
}
// A range is a separate method version. Older readers must not interpret
// a subset as the full table. No positions, source bodies or implicit grants.
function rangeRecord(input){
  function text(value,max=256){
    check(typeof value==='string' && value.length<=max && !/[\u0000-\u001f\u007f-\u009f]/.test(value) && !secret.test(value))
  }
  exact(input,['version','name','baseline','sourceCount','policy'])
  const {version,name,sourceCount,policy}=input
  const rate=version===5
  check([2,3].includes(input.baseline?.version))
  const baseline=rate?ratePivotRecord(input.baseline):pivotRecord(input.baseline)
  if(!rate && baseline.version===2)checkPivotRoles(baseline)
  exact(input.baseline,Object.keys(baseline))
  exact(input.baseline.recipe,Object.keys(baseline.recipe))
  check(input.baseline.recipe.complete===false && name===baseline.name &&
    Number.isInteger(sourceCount) && sourceCount>=baseline.count && sourceCount<=100000)
  const fields=JSON.parse(baseline.schema)
  check(Array.isArray(fields) && fields.length>0 && fields.length<=256)
  const columns=new Map(),identities=new Set()
  for(const pair of fields){
    check(Array.isArray(pair) && pair.length===2)
    const [column,type]=pair
    text(column,512)
    const key=column.trim().normalize('NFC').toLowerCase()
    check(key && !identities.has(key) && ['auto','text','date','number'].includes(type))
    identities.add(key)
    columns.set(column,type)
  }
  const r=baseline.recipe
  for(const column of [r.id,r.period,r.group,r.measure,r.currency,r.adjust,r.denominator]){
    if(column)check(columns.has(column))
  }
  if(rate)check([r.measure,r.denominator].every(column=>['auto','number'].includes(columns.get(column))))
  let reviewed
  if(rate && policy===null){
    check(sourceCount===baseline.count)
    reviewed=null
  }else if(policy?.kind==='ids'){
    exact(policy,['kind','ids'])
    check(Array.isArray(policy.ids) && policy.ids.length===baseline.count && policy.ids.length<=500)
    const seen=new Set()
    for(const id of policy.ids){
      text(id)
      const key=id.normalize('NFC').toLowerCase()
      check(id && id===id.trim() && !seen.has(key))
      seen.add(key)
    }
    reviewed={kind:'ids',ids:[...policy.ids]}
  }else{
    check(policy?.kind==='filter')
    const {term,rule}=policy
    exact(policy,rule===undefined?['kind','term']:['kind','term','rule'])
    text(term)
    check(term===term.trim() && (term || rule))
    reviewed={kind:'filter',term}
    if(rule!==undefined){
      exact(rule,['column','type','op','value'])
      const {column,type,op,value}=rule
      text(value)
      check(columns.has(column) && ['number','text','date'].includes(type) &&
        ['auto',type].includes(columns.get(column)) && ['eq','lt','gt','blank'].includes(op))
      check(op==='blank'?value==='':value.trim().length>0)
      if(op!=='blank' && type==='number'){
        check(/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.trim()) && Math.abs(Number(value))<=Number.MAX_SAFE_INTEGER)
      }
      if(op!=='blank' && type==='date'){
        check(/^\d{4}-\d\d-\d\d$/.test(value.trim()) && new Date(value.trim()).toISOString().slice(0,10)===value.trim())
      }
      reviewed.rule={column,type,op,value}
    }
  }
  return {version,name,baseline,sourceCount,policy:reviewed}
}
function methodRecord(input){
  if([4,5].includes(input?.version)){
    try{return rangeRecord(input)}catch{throw issue('ineligible')}
  }
  if(input?.version===2 || input?.version===3)return pivotRecord(input)
  if(input?.version!==1)throw issue('ineligible')
  const {name,bindings,plan,value,count,units}=input
  check(!Object.hasOwn(input,'rate') && !Object.hasOwn(input,'numerator') && !Object.hasOwn(input,'denominator') &&
    !Object.hasOwn(plan??{},'denominator'))
  if(!plan || !['sum','count'].includes(plan.op) || plan.scope ||
      !Number.isFinite(value)||Math.abs(value)>1e13||!Number.isSafeInteger(count)||count<1||count>100000||
      typeof units!=='string'||units.length>64||secret.test(units))throw unavailable()
  const recipe={op:plan.op}
  if(plan.op==='sum'){
    recipe.column=label(plan.column,512)
    if(!Number.isSafeInteger(plan.divisor)||plan.divisor<1)throw unavailable()
    recipe.divisor=plan.divisor
  }else if(value!==count||units!=='records')throw unavailable()
  if(plan.groupBy!==undefined)recipe.groupBy=label(plan.groupBy,512)
  return {version:1,name:label(name,80),bindings:label(bindings,16384),plan:recipe,value,count,units}
}
// Static publication receipts are deliberately separate from the saved baseline.
// The source proof comes from the native file inspection, never the renderer.
const receiptFields=['period','amount','count','totalCount','unit','when','digest']
const receiptHash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value)
function receiptBaseline(baseline){
  check([2,3].includes(baseline.version) && baseline.recipe.op==='sum' &&
    /^[A-Z]{3}$/.test(baseline.unit) && baseline.recipe.currency)
  checkPivotRoles(baseline)
  return baseline
}
function receiptRecord(input,baseline){
  const {period,amount,count,totalCount,unit,when,digest}=input
  const bucket=baseline.recipe.bucket
  const key=bucket==='quarter'?/^\d{4}-Q[1-4]$/:bucket==='year'?/^\d{4}$/:/^\d{4}-(0[1-9]|1[0-2])$/
  check(typeof period==='string' && key.test(period) && validAmount(amount) &&
    Number.isSafeInteger(count) && count>0 && Number.isSafeInteger(totalCount) &&
    totalCount>=count && totalCount<=100000 && unit===baseline.unit && receiptHash(digest) &&
    typeof when==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(when) &&
    !Number.isNaN(Date.parse(when)) && new Date(when).toISOString()===when)
  return {period,amount,count,totalCount,unit,when,digest}
}
function reviewedReceipts(record,method){
  if(record.receipts===undefined)return []
  const baseline=receiptBaseline(method)
  check(Array.isArray(record.receipts) && record.receipts.length<=100)
  const seen=new Set()
  return record.receipts.map(receipt=>{
    exact(receipt,[...receiptFields,'revision','sourceHash'])
    const {revision,sourceHash}=receipt
    const reviewed=receiptRecord(receipt,baseline)
    check(Number.isSafeInteger(revision) && revision>0 && receiptHash(sourceHash) && !seen.has(reviewed.period))
    seen.add(reviewed.period)
    return {...reviewed,revision,sourceHash}
  })
}
function answerRecord(input,source){
  try{return checkedAnswer(input,source)}catch{throw issue('ineligible')}
}
function checkedAnswer(input,source){
  const {answer,quotes,model,provider,text}=input
  if(text!==source.text || !['flux','ollama','anthropic'].includes(provider) ||
    !Array.isArray(quotes)||!quotes.length||quotes.length>20||quotes.some(q=>{
      label(q,2048)
      return !text.includes(q)||text.indexOf(q)!==text.lastIndexOf(q)
    }))throw unavailable()
  return {answer:label(answer,4096),quotes,model:label(model),provider,
    question:input.question?label(input.question,2048):undefined}
}
function issue(code){
  return new Error('History unavailable ['+code+']')
}
// A legacy answer is the first turn until the user explicitly opts into
// conversation storage. Never expose names or turns through a status check.
function thread(record){
  if(record.turns)return record.turns
  const {id,when,question,answer,quotes,provider,model}=record
  return [{turnId:id,when,question,answer,quotes,provider,model}]
}
function configureThread(input){
  if(!['default','en-GB','en-US'].includes(input.locale) ||
     !['default','plain','formal','friendly'].includes(input.tone))throw unavailable()
  return {title:label(input.title,80).trim(),tone:input.tone,locale:input.locale}
}

function createKeptWork({directory,protection,openedPaths,inVault=()=>false}) {
  const file=path.join(directory,purpose+'.sealed')
  let epoch=0
  let management
  function invalidate(){
    epoch++
    management=undefined
  }
  const guard=n=>{if(n!==epoch)throw unavailable()}
  // Keep the disk revision out of the serialized record. An external restore
  // can replace this file even while our in-process write queue is held.
  const revisions=new WeakMap()
  async function snapshot(){
    const stat=await fs.lstat(file).catch(e=>{if(e.code!=='ENOENT')throw e})
    if(!stat)return null
    if(!stat.isFile()||stat.nlink!==1||stat.size>4*1024*1024)throw unavailable()
    return files.inspect(file)
  }
  async function read(){
    const prior=await snapshot()
    if(!prior){
      const empty={version:1,generation:0,floor:0,deleted:{},records:[]}
      revisions.set(empty,null)
      return empty
    }
    const sealed=prior.bytes.toString('utf8')
    let data
    try{data=JSON.parse(protection.open(purpose,sealed))}
    catch(error){throw issue(/unlock|credential/i.test(error.message)?'locked':'damaged')}
    if(![1,2].includes(data?.version)||!Number.isSafeInteger(data.generation)||!Array.isArray(data.records)||
      !Number.isSafeInteger(data.floor)||!data.deleted||data.records.length>32||
      data.records.some(r=>!r?.id||!r.location||!r.identity||!Number.isSafeInteger(r.generation)))throw issue('version')
    revisions.set(data,prior.token)
    return data
  }
  async function persist(data,n,verify){
    const expected=revisions.get(data)
    if(expected===undefined)throw issue('stale')
    const plain=JSON.stringify(data)
    const sealed=protection.seal(purpose,plain)
    if(sealed.length>4*1024*1024)throw issue('space')
    if(!sealed.startsWith('H1:')||protection.open(purpose,sealed)!==plain)throw unavailable()
    await files.atomicWrite(file,sealed,{mode:0o600,replace:expected!==null,verify:async()=>{
      await verify()
      if(expected!==null&&(await snapshot())?.token!==expected)throw issue('stale')
      guard(n)
    }})
  }
  function location(name){
    if(!openedPaths.has(name)||!/[.](md|markdown|csv|tsv)$/i.test(name))throw unavailable()
    return digest(name)
  }
  function identity(name,stat){
    return digest(JSON.stringify([name,String(stat.dev),String(stat.ino),String(stat.birthtimeNs)]))
  }
  async function inspect({path:name,token}){
    const key=location(name)
    const table=/[.][ct]sv$/i.test(name)
    const stat=await fs.lstat(name,{bigint:true})
    if(!stat.isFile()||stat.nlink!==1n||stat.size>(table?25165824n:1048576n) ||
      !token.startsWith(stat.dev+':'+stat.ino+':'))throw unavailable()
    const snap=await files.read(name)
    if(snap.path!==name||snap.token!==token)throw unavailable()
    const physical=stat.birthtimeNs>0n && stat.ino>0n && stat.dev>0n
      ? digest(JSON.stringify([path.extname(name).toLowerCase(),String(stat.dev),String(stat.ino),String(stat.birthtimeNs)]))
      : undefined
    return {location:key,identity:identity(name,stat),physical,
      tokenHash:digest(token),hash:digest(snap.text),text:snap.text,table}
  }
  function forgetLocation(data,key){
    data.deleted[key]=++data.generation
    if(Object.keys(data.deleted).length>512){data.deleted={};data.floor=data.generation}
  }
  // One short-lived set of opaque handles per window. Native confirmation
  // happens outside the file queue. Recheck the lease and record on commit.
  async function manage(action,input,approve){
    const n=epoch
    if(action==='list'){
      const lease={id:randomUUID(),items:new Map()}
      management=lease
      if(!await approve())return null
      guard(n)
      return files.serialize(file,async()=>{
        guard(n)
        const data=await read()
        guard(n)
        if(lease!==management)throw issue('stale')
        // Only offer reconnect for a proven match to the explicitly open file.
        // A missing or oversized target must not prevent selective removal.
        const target=input.token&&!inVault()&&data.records.length
          ? await inspect(input).catch(()=>null):null
        guard(n)
        if(lease!==management)throw issue('stale')
        const free=target&&!data.records.some(r=>r.location===target.location)
        lease.until=Date.now()+120000
        const entries=data.records.map(r=>{
          const handle=randomUUID()
          lease.items.set(handle,{id:r.id,generation:r.generation})
          return {handle,canReconnect:!!(free&&r.physical&&r.physical===target.physical&&(r.savedHash??r.hash)===target.hash),kind:r.method?'Method':'Conversation',title:r.method?.name||r.title||'',when:r.when,code:r.id.slice(0,8)}
        })
        return {lease:lease.id,entries}
      })
    }
    if(action==='close'){
      if(management?.id===input.lease)management=undefined
      return null
    }
    const lease=management
    const item=lease?.items.get(input.handle)
    const validate=()=>{
      guard(n)
      if(!item||!lease||management!==lease||Date.now()>=lease.until)throw issue('stale')
    }
    if(!['reconnect','remove'].includes(action))throw unavailable()
    async function matchingSource(record){
      validate()
      if(!record.physical||inVault())throw issue('identity')
      const source=await inspect(input)
      if(record.physical!==source.physical || (record.savedHash??record.hash)!==source.hash ||
         !!record.method!==source.table || inVault())throw issue('identity')
      validate()
      return source
    }
    async function loadTarget(){
      validate()
      const data=await read()
      validate()
      const index=data.records.findIndex(r=>r.id===item.id&&r.generation===item.generation)
      if(index<0)throw issue('stale')
      const record=data.records[index]
      if(action==='remove')return {data,index,record}
      location(input.path)
      await files.requireLocal(path.dirname(input.path))
      const source=await matchingSource(record)
      if(data.records.some(r=>r.location===source.location))throw issue('occupied')
      return {data,index,record,source}
    }
    const prompt=await files.serialize(file,async()=>{
      const {record,source}=await loadTarget()
      return {kind:record.method?'Method':'Conversation',code:record.id.slice(0,8),path:source?input.path:undefined}
    })
    validate()
    if(!await approve(prompt))return null
    validate()
    return files.serialize(file,async()=>{
      const {data,index,record,source}=await loadTarget()
      if(action==='remove'){
        forgetLocation(data,record.location)
        data.records.splice(index,1)
        await persist(data,n,validate)
      }else{
        forgetLocation(data,record.location)
        delete record.receipts
        Object.assign(record,{id:randomUUID(),generation:++data.generation,location:source.location,
          identity:source.identity,tokenHash:source.tokenHash})
        await persist(data,n,()=>matchingSource(record))
      }
      lease.items.delete(input.handle)
      if(action==='reconnect')management=undefined
      return {done:true}
    })
  }
  async function perform(action,input) {
    if(action==='clear' && input?.confirm===true){
      invalidate()
      const n=epoch
      return files.serialize(file,async()=>{
        const data=await read()
        data.floor=++data.generation
        data.deleted={}
        data.records=[]
        await persist(data,n,()=>{})
        return {state:'none'}
      })
    }
    if(!['check','keep','resume','forget','replace','append','configure','removeTurn','recordSnapshot'].includes(action))throw unavailable()
    const key=location(input.path)
    const n=epoch
    return files.serialize(file,async()=>{
      guard(n)
      const data=await read()
      guard(n)
      const index=data.records.findIndex(item=>item.location===key)
      const record=data.records[index]
      const generation=record?.generation??data.deleted[key]??data.floor
      const empty={state:'none',generation}
      if(!record && action==='check')return empty
      if(action==='forget'){
        if(!record||input.id!==record.id)throw issue('stale')
        forgetLocation(data,key)
        data.records.splice(index,1)
        await persist(data,n,()=>{})
        return {state:'none',generation:data.generation}
      }
      const source=await inspect(input).catch(()=>{throw issue('stale')})
      guard(n)
      if(action==='keep'||action==='replace'){
        if(input.generation!==generation || (action==='keep' ? record||input.id :
            !record||record.id!==input.id||source.identity!==record.identity))throw issue('stale')
        const contents=source.table?{method:methodRecord(input.method)}:answerRecord(input,source)
        if(record && ([4,5].includes(record.method?.version) || [4,5].includes(contents.method?.version))){
          const prior=methodRecord(record.method),next=contents.method
          if(![4,5].includes(prior.version) || next?.version!==prior.version || prior.name!==next.name ||
            prior.baseline.schema!==next.baseline.schema || prior.baseline.unit!==next.baseline.unit ||
            prior.baseline.rate?.currency!==next.baseline.rate?.currency ||
            JSON.stringify(prior.baseline.recipe)!==JSON.stringify(next.baseline.recipe) ||
            JSON.stringify(prior.policy)!==JSON.stringify(next.policy))throw issue('ineligible')
        }
        const saved={generation:data.generation+1,id:randomUUID(),when:Date.now(),location:key,identity:source.identity,physical:source.physical,
          hash:source.hash,tokenHash:source.tokenHash,parts:source.table?[]:sections(source.text),...contents}
        if(record)data.records[index]=saved
        else if(data.records.length<32)data.records.push(saved)
        else throw issue('capacity')
        delete data.deleted[key]
        data.generation++
        await persist(data,n,()=>inspect(input))
        guard(n)
        return {state:'current',upgradeRequired:data.version===1,id:saved.id,when:saved.when,generation:data.generation}
      }
      if(!record || (action!=='check' && input.id!==record.id))throw unavailable()
      const status={id:record.id,generation}
      if(record.identity!==source.identity){
        if(action!=='check')throw unavailable()
        return {...status,state:'detached'}
      }
      const changed=source.hash!==record.hash
      if(action==='recordSnapshot'){
        if(!source.table||inVault()||input.generation!==record.generation)throw issue('stale')
        exact(input,['path','token','id','generation','expectedRevision','receipt'])
        await files.requireLocal(path.dirname(input.path))
        guard(n)
        const method=methodRecord(record.method)
        const baseline=receiptBaseline(method)
        exact(input.receipt,receiptFields)
        const receipt=receiptRecord(input.receipt,baseline)
        const receipts=reviewedReceipts(record,method)
        const index=receipts.findIndex(entry=>entry.period===receipt.period)
        const revision=index<0?0:receipts[index].revision
        if(input.expectedRevision!==revision || revision>=Number.MAX_SAFE_INTEGER)throw issue('stale')
        const reviewed={...receipt,revision:revision+1,sourceHash:source.hash}
        if(index>=0)receipts[index]=reviewed
        else if(receipts.length<100)receipts.push(reviewed)
        else throw issue('capacity')
        record.receipts=receipts
        await persist(data,n,async()=>{
          await files.requireLocal(path.dirname(input.path))
          const fresh=await inspect(input)
          if(inVault()||fresh.identity!==source.identity||fresh.hash!==source.hash)throw issue('stale')
        })
        guard(n)
        return {...status,state:changed?'changed':'current',when:record.when}
      }
      const editing=['append','configure','removeTurn'].includes(action)
      if(editing){
        if(changed||source.table||input.generation!==record.generation)throw issue('stale')
        if(data.version===1 && input.upgrade!==true)throw issue('version')
        const turns=thread(record)
        if(action==='append'){
          if(turns.length>=8)throw issue('full')
          turns.push({turnId:randomUUID(),when:Date.now(),...answerRecord(input,source)})
        }else if(action==='configure'){
          Object.assign(record,configureThread(input))
        }else{
          const selected=turns.findIndex(turn=>turn.turnId===input.turnId)
          if(selected<0||turns.length===1)throw issue('stale')
          turns.splice(selected,1)
        }
        const latest=turns[turns.length-1]
        // Keep the summary fields and the actual last turn consistent on deletion.
        Object.assign(record,{answer:latest.answer,question:latest.question,quotes:latest.quotes,
          provider:latest.provider,model:latest.model,when:latest.when,turns,id:randomUUID(),
          generation:++data.generation,tokenHash:source.tokenHash})
        data.version=2
        await persist(data,n,()=>inspect(input))
        guard(n)
        Object.assign(status,{id:record.id,generation:record.generation})
      }
      const locations=[]
      const positions=changed&&!source.table?compare(record.parts,sections(source.text,locations)):[]
      const current={...status,upgradeRequired:data.version===1,state:changed?'changed':'current',when:record.when,changed:positions,
        locations:positions?.slice(0,12).map(i=>locations[i-1])}
      if(action==='check')return current
      if(changed&&!source.table)throw unavailable()
      const publicationCheck=action==='resume' && input.publication===true
      if(publicationCheck){
        if(inVault()||!source.table||input.generation!==record.generation)throw issue('stale')
        await files.requireLocal(path.dirname(input.path))
      }
      const fresh=await inspect(input)
      guard(n)
      if(publicationCheck && (inVault()||fresh.identity!==source.identity||fresh.hash!==source.hash))throw issue('stale')
      if(source.table){
        const method=methodRecord(record.method)
        const receipts=record.receipts===undefined?undefined:reviewedReceipts(record,method)
        if(receipts && input.generation!==record.generation)throw issue('stale')
        const publication=receipts?{receipts}:{}
        if(method.version===4)return {...current,...publication,pivot:method.baseline,rangePolicy:method.policy,rangeSourceCount:method.sourceCount}
        if(method.version===5){
          if(input.generation!==record.generation)throw issue('stale')
          return {...current,pivot:method.baseline,rangeSourceCount:method.sourceCount,
            ...(method.policy===null?{}:{rangePolicy:method.policy})}
        }
        return method.version===1?{...current,method}:{...current,...publication,pivot:method}
      }
      return {...current,turns:thread(record),title:record.title,locale:record.locale,tone:record.tone,answer:record.answer,quotes:record.quotes,model:record.model,provider:record.provider,question:record.question}
    })
  }
  return {
    invalidate,
    async manage(action,input,approve){
      try{return await manage(action,input,approve)}catch(error){
        if(/^History unavailable \[[a-z]+\]$/.test(error.message))throw error
        throw unavailable()
      }
    },
    checkReadable(){return files.serialize(file,async()=>{await read()})},
    drain(){return files.serialize(file,async()=>{})},
    async request(action,input){
      try{return await perform(action,input)}catch(error){
        if(/^History unavailable \[[a-z]+\]$/.test(error.message))throw error
        throw unavailable()
      }
    },
    // Hearth moves create a verified new file and unlink the original.
    // Retain proof only. An explicit reconnect is still required to move history.
    async afterMove(name,token,saved){
      if(!token||!openedPaths.has(name)||inVault()||
        path.extname(name).toLowerCase()!==path.extname(saved.path).toLowerCase())return
      const n=epoch
      await files.serialize(file,async()=>{
        guard(n)
        const data=await read()
        const record=data.records.find(r=>r.location===digest(name))
        if(!record||record.tokenHash!==digest(token))return
        const next=await inspect(saved)
        if(!next.physical||(record.savedHash??record.hash)!==next.hash||data.records.some(r=>r.location===next.location))return
        delete record.receipts
        record.physical=next.physical
        record.generation=++data.generation
        record.id=randomUUID()
        await persist(data,n,()=>inspect(saved))
      })
    },
    async beforeSave({as,copy,path:name,token}){
      if(as||copy||!token||!openedPaths.has(name)||!/[.](md|markdown|csv|tsv)$/i.test(name))return
      const stat=await fs.lstat(name,{bigint:true})
      if(stat.isFile()&&stat.nlink===1n&&token.startsWith(stat.dev+':'+stat.ino+':'))
        return identity(name,stat)
    },
    async afterSave(request,saved,previousIdentity){
      if(request.as||request.copy||!request.token||request.path!==saved.path||
        request.token===saved.token||!/[.](md|markdown|csv|tsv)$/i.test(saved.path))return
      const n=epoch
      await files.serialize(file,async()=>{
        const data=await read()
        const record=data.records.find(r=>r.location===location(saved.path))
        guard(n)
        // files.save validated the exact disk token before atomic replacement.
        // An in-place external edit may change that token without changing identity.
        if(!record || (record.tokenHash!==digest(request.token) && record.identity!==previousIdentity))return
        const next=await inspect(saved)
        record.identity=next.identity
        record.physical=next.physical
        record.savedHash=next.hash
        record.tokenHash=next.tokenHash
        await persist(data,n,()=>inspect(saved))
      })
    }
  }
}
module.exports={createKeptWork}
