import {identifier,formatSum} from './analysis'
import {scanRowReader} from './table-transfer'
import type {DataTable} from './delimited'
import {typedValue,type TypeChoices} from './explore'

export const operations=['sum','count','mean','min','max','distinct','rate'] as const
export const calendarBuckets=['month','quarter','year'] as const
const rateCurrencies=typeof Intl.supportedValuesOf==='function'?new Set(Intl.supportedValuesOf('currency')):undefined
export const isRateCurrency=(value:string)=>rateCurrencies?.has(value)===true
export type PivotPlan={
  bucket?:typeof calendarBuckets[number]
  when?:'positive'|'negative'
  version:1|2|3;op:typeof operations[number];id:string;period:string;group:string
  denominator?:string
  measure:string;adjust:string;operator:'+'|'-';currency:string;scale:'units'|'cents';complete:boolean
}
type Cell={rows:number[];total:number;min:number;max:number;distinct?:Set<string>;denominator?:number}
export type PivotReport={
  scoped?:boolean
  plan:PivotPlan;schema:string;unit:string;periods:string[];groups:string[];count:number
  rateCurrency?:string
  cells:Map<string,{value:number;rows:number[];numerator?:number;denominator?:number}>;totals:number[];subtotals:number[];grand:number
  // Source row indexes exist only in the active report, never in its baseline.
  adjustments?:{values:Float64Array;applied:Uint8Array;count:number}
  signs?:{positive:number[];negative:number[];zero:number[]}
  change?:{delta:number;percent:string;contributions:{group:string;delta:number}[]}
}
export function pivotLimit(rows:number,width:number,length:number){
  if(!rows)return 'No records to analyze.'
  if(rows>100000||width*rows>1200000||width>256||length>12000000)
    return 'Choose a smaller table. Pivot analysis supports up to 100,000 rows, 256 columns, 1.2 million cells and 12 million characters.'
  return ''
}
const normalizeName=(name:string)=>name.trim().normalize('NFC').toLowerCase()
const recordNames=['receipt id','id','record id','transaction id']
const dateNames=['month','date','period']
const currencyNames=['currency','currency code','ccy']
const named=(names:string[],options:string[])=>names.find(name=>options.includes(normalizeName(name)))??''
function uniqueHeaders(names:string[]){
  if(new Set(names.map(normalizeName)).size!==names.length)
    throw Error('Duplicate column names. Choose a uniquely labelled table.')
}
export function initialPlan(names:string[]):PivotPlan{
  const measure=named(names,['gross','amount','cost','price','revenue'])
  return {version:1,bucket:'month',op:'sum',id:named(names,recordNames),period:named(names,dateNames),
    group:named(names,['category','region','department']),measure,adjust:'',operator:'+',currency:named(names,currencyNames),scale:'units',complete:false}
}
// Only this closed grammar can produce a proposal. Running it is a separate action.
export function proposePivot(query:string,names:string[],base:PivotPlan):PivotPlan{
  uniqueHeaders(names)
  if(query.length>320 || query.trim().split(/\s+and\s+/i).length!==2 || query.trim().split(/\s+by\s+/i).length!==2)
    throw Error('Use one “by” and one “and”, or choose fields manually.')
  const match=query.trim().match(/^(sum|count|mean|min|max|distinct|net|rate) (.+?) by (.+?) and (.+?) in (units|cents)(?: per (month|quarter|year))?(?: when adjustment is (positive|negative))?$/i)
  if(!match)throw Error('Use the example wording with exact column names.')
  const field=(s:string)=>{
    const name=named(names,[normalizeName(s)])
    if(!name)throw Error('Unknown field. Check the column names.')
    return name
  }
  const mode=match[1].toLowerCase()
  const bucket=(match[6]?.toLowerCase()??'month') as PivotPlan['bucket']
  const when=match[7]?.toLowerCase() as PivotPlan['when']
  if(mode==='rate'){
    const operands=match[2].split(/\s+\/\s+/)
    if(operands.length!==2||when)throw Error('Use rate Numerator / Denominator with no adjustment condition.')
    return {...base,version:3,when:undefined,bucket,op:'rate',measure:field(operands[0]),denominator:field(operands[1]),
      adjust:'',operator:'+',period:field(match[4]),group:field(match[3]),scale:match[5].toLowerCase() as PivotPlan['scale'],complete:false}
  }
  const expression=mode==='net'&&match[2].toLowerCase()==='spend'?'Gross + Adjustment':match[2]
  const terms=expression.split(/\s+([+-])\s+/)
  if(terms.length>3 || (mode==='net'&&terms.length!==3))throw Error('Choose one measure or a pair of columns.')
  const op=mode==='net'?'sum':operations.find(op=>op===mode)!
  if((op==='count'||op==='distinct')&&terms.length>1)throw Error('Count one field at a time.')
  if(op==='count'&&expression.toLowerCase()!=='rows')throw Error('Use count rows.')
  if(when&&!terms[2])throw Error('Choose an adjustment column before adding a condition.')
  const proposed:PivotPlan={...base,version:when?2:1,when,bucket,op,measure:op==='count'?'':field(terms[0]),adjust:terms[2]?field(terms[2]):'',
    operator:terms[1]==='-'?'-':'+',period:field(match[4]),group:field(match[3]),scale:match[5].toLowerCase() as PivotPlan['scale'],complete:false}
  delete proposed.denominator
  return proposed
}
export type PivotPair={earlier:string;later:string}
function comparisonPair(plan:PivotPlan,suffix:RegExpMatchArray|null):PivotPair{
  if(plan.op!=='sum'&&plan.op!=='count')throw Error('Choose sum, net or count for period comparisons.')
  const format=plan.bucket==='year'?/^\d{4}$/:plan.bucket==='quarter'?/^\d{4}-Q[1-4]$/:/^\d{4}-(0[1-9]|1[0-2])$/
  if(!suffix||!format.test(suffix[1].toUpperCase())||!format.test(suffix[2].toUpperCase())){
    const example=plan.bucket==='year'?'2025 to 2026':plan.bucket==='quarter'?'2026-Q1 to 2026-Q3':'2026-01 to 2026-03'
    throw Error('Use “compare '+example+'” for '+(plan.bucket??'month')+'s.')
  }
  const pair={earlier:suffix[1].toUpperCase(),later:suffix[2].toUpperCase()}
  if(pair.earlier>=pair.later)throw Error('Choose an earlier and a later period in chronological order.')
  return pair
}

// Natural questions allow connectors which can also be part of a header.
// Consider every exact binding before treating any connector as syntax.
function monthlyFields(query:string,match:RegExpMatchArray,names:string[]){
  const body=query.match(/^show monthly (?:net spend|sum|average) (.+?) in (units|cents)[.?]?$/i)![1]
  const available=new Set(names.map(normalizeName))
  const candidates:{measure:string;group:string;date?:string}[]=[]
  function groupChoices(measure:string,groupText:string){
    if(!available.has(normalizeName(measure)))return
    if(available.has(normalizeName(groupText)))candidates.push({measure,group:groupText})
    for(const boundary of groupText.matchAll(/(?=(,? using ))/gi)){
      const index=boundary.index!
      const group=groupText.slice(0,index)
      const date=groupText.slice(index+boundary[1].length)
      if(available.has(normalizeName(group))&&available.has(normalizeName(date)))candidates.push({measure,group,date})
    }
  }
  if(match[1])groupChoices('Gross',body.slice('by '.length))
  else for(const boundary of body.matchAll(/(?=( by ))/gi)){
    const index=boundary.index!
    const measure=body.slice(0,index),group=body.slice(index+boundary[1].length)
    groupChoices(measure,group)
    if(/^of /i.test(measure))groupChoices(measure.slice(3),group)
  }
  if(candidates.length>1)throw Error('Ambiguous question. Use the exact column names in the supported example wording, or clear the request and choose fields manually.')
  // Preserve the ordinary unknown-field diagnostic when no binding matches.
  return candidates[0]??{measure:match[1]?'Gross':match[3],group:match[4],date:match[5]}
}

// These question forms propose the same reviewed plan, with fresh bindings
// from this table. No previous calculation or manually selected role is reused.
function conversationalPivot(query:string,names:string[]):{plan:PivotPlan;pair?:PivotPair}|undefined{
  const comparison=query.match(/^(?:which categories contributed most to the change in net spend|how did net spend change by category) from (\S+) to ([^,\s]+)(?:,? using (.+?))? in (units|cents)[.?]?$/i)
  const monthly=query.match(/^show monthly (?:(net spend)|(sum|average) (?:of )?(.+?)) by (.+?)(?:,? using (.+?))? in (units|cents)[.?]?$/i)
  if(!comparison&&!monthly)return
  const field=(requested:string)=>{
    const name=named(names,[normalizeName(requested)])
    if(!name)throw Error('Unknown field “'+requested+'”. Use exact column names or clear the request and choose fields manually.')
    return name
  }
  const role=(label:string,options:string[],guidance:string)=>{
    const candidates=names.filter(name=>options.includes(normalizeName(name)))
    if(candidates.length!==1)throw Error((candidates.length?'Ambiguous ':'Missing ')+label+' column. '+guidance)
    return candidates[0]
  }
  const net=!!comparison||!!monthly?.[1]
  const fieldsRequested=comparison?{measure:'Gross',group:'Category',date:comparison[3]}:monthlyFields(query,monthly!,names)
  const requestedDate=fieldsRequested.date
  const plan:PivotPlan={
    version:1,bucket:'month',op:monthly?.[2]?.toLowerCase()==='average'?'mean':'sum',
    id:role('record ID',recordNames,'Clear the request and choose the Record ID field manually.'),
    period:requestedDate?field(requestedDate):role('date',dateNames,'Specify the exact date column with “using Date”, or choose fields manually.'),
    group:field(fieldsRequested.group),
    measure:field(fieldsRequested.measure),adjust:net?field('Adjustment'):'',
    operator:'+',currency:role('currency',currencyNames,'Clear the request and choose the Currency column manually.'),
    scale:(comparison?.[4]??monthly![6]).toLowerCase() as PivotPlan['scale'],complete:false
  }
  const fields=[plan.id,plan.period,plan.group,plan.measure,plan.currency,...(plan.adjust?[plan.adjust]:[])]
  if(new Set(fields).size!==fields.length || identifier(plan.measure))
    throw Error('Choose separate fields for each role and a numeric measure. Clear the request to select fields manually.')
  return comparison?{plan,pair:comparisonPair(plan,comparison)}:{plan}
}
// Keep the requested comparison transient and resolve names against the full
// existing query first, since column names themselves can contain “compare”.
export function preparePivotQuery(query:string,names:string[],base:PivotPlan):{plan:PivotPlan;pair?:PivotPair}{
  if(query.length>320)throw Error('Keep the query within 320 characters.')
  uniqueHeaders(names)
  try{return {plan:proposePivot(query,names,base)}}catch(error){
    const trimmed=query.trim()
    for(const boundary of Array.from(trimmed.matchAll(/\s+compare\b/gi)).reverse()){
      const index=boundary.index!
      let plan:PivotPlan
      try{plan=proposePivot(trimmed.slice(0,index),names,base)}catch{continue}
      const suffix=trimmed.slice(index+boundary[0].length).trim().match(/^(\S+)\s+to\s+(\S+)$/i)
      return {plan,pair:comparisonPair(plan,suffix)}
    }
    const conversational=conversationalPivot(trimmed,names)
    if(conversational)return conversational
    const guidance='See Supported questions and choose row filters separately. Clear the request to use the manual fields.'
    if(/^(sum|count|mean|min|max|distinct|net|rate)\b/i.test(trimmed))
      throw Error((error as Error).message+' Include cents or units. '+guidance)
    if(!/\bin (units|cents)\b/i.test(trimmed))throw Error('Please include cents or units. '+guidance)
    if(/^(why\b|which categories caused\b)/i.test(trimmed))throw Error('Ask which categories contributed to a measured change. '+guidance)
    throw Error('Use a supported calculation question. '+guidance)
  }
}
export function validatePivotPair(pair:PivotPair,periods:readonly string[]):void{
  if(pair.earlier>=pair.later||!periods.includes(pair.earlier)||!periods.includes(pair.later))
    throw Error('Both named comparison periods must be available in the current result, in chronological order.')
}
function amount(value:string,scale:PivotPlan['scale'],row:number){
  const m=value.trim().match(/^([+-]?)(\d{1,12})(?:\.(\d{1,2}))?$/)
  if(!m || (scale==='cents'&&m[3]))throw Error('Row '+row+': use signed integer cents or decimal units with up to two places. Empty amounts are unknown.')
  return (m[1]==='-'?-1:1)*(Number(m[2])*(scale==='units'?100:1)+Number((m[3]??'').padEnd(2,'0')))
}
function calendarPeriod(value:string,row:number,bucket:PivotPlan['bucket']){
  const raw=value.trim()
  if(!/^\d{4}-(0[1-9]|1[0-2])(-\d\d)?$/.test(raw))throw Error('Row '+row+': choose YYYY-MM or YYYY-MM-DD dates.')
  if(raw.length>7){
    const t=Date.parse(raw)
    if(!Number.isFinite(t)||new Date(t).toISOString().slice(0,10)!==raw)throw Error('Invalid date in row '+row+'.')
  }
  if(bucket==='year')return raw.slice(0,4)
  if(bucket==='quarter')return raw.slice(0,4)+'-Q'+Math.ceil(Number(raw.slice(5,7))/3)
  return raw.slice(0,7)
}
const key=(group:string,period:string)=>JSON.stringify([group,period])
const amountCap=999999999999999
const checked=(v:number)=>{
  if(!Number.isSafeInteger(v)||Math.abs(v)>amountCap)throw Error('Total exceeds the supported exact amount range.')
  return v
}
export {amount as pivotAmount, checked as checkedPivotAmount}
function rateValue(numerator:number,denominator:number){
  // Compute basis points from the summed components, rounding ties away from zero.
  const divisor=BigInt(denominator)
  const scaled=(BigInt(Math.abs(numerator))*10000n+divisor/2n)/divisor
  if(scaled>BigInt(amountCap))throw Error('Rate exceeds the supported exact amount range.')
  return Number(numerator<0?-scaled:scaled)
}
function valueOf(c:Cell,op:PivotPlan['op']){
  if(op==='count')return c.rows.length
  if(op==='distinct')return c.distinct!.size
  if(op==='mean')return Math.sign(c.total)*Math.floor((Math.abs(c.total)+Math.floor(c.rows.length/2))/c.rows.length)
  if(op==='rate')return rateValue(c.total,c.denominator!)
  return op==='min'?c.min:op==='max'?c.max:c.total
}
export function cellAt(report:PivotReport,group='',period=''){return report.cells.get(key(group,period))}
// Read totals from the same cells as the grid. Distinct counts and means
// cannot be reconstructed by combining the visible bar values.
export function pivotChart(report:PivotReport,by:'period'|'group',filter:string){
  const periods=by==='period'
  const labels=periods?report.periods:report.groups
  if(labels.length>100)throw Error('Reduce the chart to 100 bars or fewer.')
  const total=periods?cellAt(report,filter,''):cellAt(report,'',filter)
  if(!total)throw Error('Choose a chart filter from the current result.')
  const points=labels.map(label=>{
    const group=periods?filter:label,period=periods?label:filter
    const cell=cellAt(report,group,period)
    return {label,group,period,value:cell?.value,count:cell?.rows.length??0,
      ...(report.plan.op==='rate'&&cell?{numerator:cell.numerator,denominator:cell.denominator}:{})}
  })
  const amounts=points.map(point=>point.value??0)
  const min=Math.min(0,...amounts),max=Math.max(0,...amounts)
  const position=(value:number)=>max===min?50:(value-min)/(max-min)*100
  const zero=position(0)
  const rows=points.map(point=>{
    const end=position(point.value??0)
    return {...point,left:Math.min(zero,end),width:Math.abs(end-zero)}
  })
  return {rows,zero,count:total.rows.length}
}

export function displayAmount(unit:string,value:number){
  if(unit==='%')return (value/100).toFixed(2)+'%'
  return unit==='records'||unit==='distinct'?String(value):formatSum(value/100,unit)
}
export function pivotSchema(table:DataTable,types:TypeChoices){
  return JSON.stringify(table.header.map(({value},i)=>[value,types[i]??'auto']).sort(([a],[b])=>a<b?-1:a>b?1:0))
}
export async function runPivot(table:DataTable,plan:PivotPlan,types:TypeChoices,length:number,alive:()=>boolean=()=>true,indexes?:readonly number[]):Promise<PivotReport>{
  const refusal=pivotLimit(table.rows.length,table.header.length,length)
  if(refusal)throw Error(refusal)
  // Take a snapshot before the first yield. All downstream references stay in
  // the original table's coordinate system, including adjustment evidence.
  let scope:number[]|undefined
  if(indexes!==undefined){
    if(!Array.isArray(indexes)||!indexes.length||indexes.length>table.rows.length)
      throw Error('Choose matching records before running the pivot.')
    scope=indexes.slice()
    const seen=new Uint8Array(table.rows.length)
    for(const index of scope){
      if(!Number.isInteger(index)||index<0||index>=seen.length||seen[index])
        throw Error('Invalid or duplicate source row. Review the selection.')
      seen[index]=1
    }
  }
  const names=table.header.map(h=>h.value)
  uniqueHeaders(names)
  const rate=plan.op==='rate'
  const numeric=plan.op!=='count'&&plan.op!=='distinct'
  const operand=rate?plan.denominator??'':plan.adjust
  const fields=[plan.id,plan.group,plan.period,...(plan.op==='count'?[]:[plan.measure]),...(numeric?[plan.currency,...(rate||operand?[operand]:[])]:[])]
  if(rate){
    if(plan.version!==3||plan.adjust!==''||plan.when!==undefined||plan.complete!==false||plan.operator!=='+')
      throw Error('Review the numerator and denominator. Rates cannot use adjustments, conditions or period comparisons.')
  }else if(plan.denominator || (plan.when===undefined ? plan.version!==1 :
    plan.version!==2 || !numeric || !plan.adjust || !['positive','negative'].includes(plan.when)))
    throw Error('Review the adjustment column and its condition.')
  if((plan.bucket!==undefined&&!calendarBuckets.includes(plan.bucket))||!operations.includes(plan.op)||!['+','-'].includes(plan.operator)||!['units','cents'].includes(plan.scale)||
      fields.some(n=>!n||!names.includes(n))||new Set(fields).size!==fields.length)
    throw Error('Choose separate, existing fields for each role.')
  if(numeric&&[plan.measure,operand].filter(Boolean).some(n=>identifier(n)||types[names.indexOf(n)]&&types[names.indexOf(n)]!=='number'))
    throw Error('Choose numeric measures. Identifiers and text cannot be added.')
  const [id,g,p,m,c,a]=fields.map(n=>names.indexOf(n))
  const ids=new Set<string>(),groups=new Set<string>(),periods=new Set<string>()
  const buckets=new Map<string,Cell>()
  const signs:PivotReport['signs']=numeric&&!rate?{positive:[],negative:[],zero:[]}:undefined
  const adjustments=plan.when?{values:new Float64Array(table.rows.length),applied:new Uint8Array(table.rows.length),count:0}:undefined
  if(rate&&!rateCurrencies)throw Error('Currency codes cannot be verified on this system.')
  let unit=numeric?'':plan.op==='count'?'records':'distinct'
  function contribute(group:string,period:string,i:number,v:number,raw:string,denominator:number){
    const k=key(group,period)
    let cell=buckets.get(k)
    if(!cell){cell={total:0,rows:[],min:v,max:v};buckets.set(k,cell)}
    cell.rows.push(i)
    if(plan.op==='sum'||plan.op==='mean'||rate)cell.total=checked(cell.total+v)
    if(rate)cell.denominator=checked((cell.denominator??0)+denominator)
    if(plan.op==='distinct')(cell.distinct??=new Set()).add(raw.trim().normalize('NFC'))
    cell.min=Math.min(cell.min,v);cell.max=Math.max(cell.max,v)
  }
  const readRow=scanRowReader(table)
  const size=scope?.length??table.rows.length
  for(let pos=0;pos<size;pos++){
    if(pos%2048===0){
      await new Promise(done=>setTimeout(done,0))
      if(!alive())throw Error('Analysis cancelled.')
    }
    const i=scope?scope[pos]:pos
    const row=readRow(i),line=i+2
    if(!row||row.length!==names.length)throw Error('Row '+line+' does not match the headers.')
    const code=row[id].value.trim().normalize('NFC').toLowerCase(), group=row[g].value.trim().normalize('NFC'),period=calendarPeriod(row[p].value,line,plan.bucket)
    if(!code||ids.has(code))throw Error('Missing or duplicate record ID at row '+line+'.')
    if(!group||group.length>160||code.length>256)throw Error('Empty or oversized category or ID in row '+line+'.')
    ids.add(code);groups.add(group);periods.add(period)
    if(groups.size>100||periods.size>100||(groups.size+1)*(periods.size+1)>10000)throw Error('Reduce the categories or periods. The limit is 100 per axis and 10,000 cells.')
    const raw=plan.op==='count'?'':row[m].value
    if(plan.op==='distinct'&&!raw.trim())throw Error('Missing value in row '+line+'.')
    let value=0,denominator=0
    if(numeric){
      const currency=row[c].value.trim().toUpperCase()
      if(!/^[A-Z]{3}$/.test(currency)||unit&&unit!==currency)throw Error('Missing or mixed currency at row '+line+'. No combined total.')
      if(rate&&!isRateCurrency(currency))throw Error('Unsupported currency at row '+line+'. Choose an observed currency code.')
      unit=currency
      value=amount(raw,plan.scale,line)
      if(rate){
        const divisor=row[a].value
        if(typedValue(raw,'number')===undefined||typedValue(divisor,'number')===undefined)
          throw Error('Row '+line+': choose numeric numerator and denominator amounts.')
        denominator=amount(divisor,plan.scale,line)
        if(denominator<=0)throw Error('Row '+line+': rate denominator must be positive.')
      }else if(plan.adjust){
        // Validate even skipped amounts. The sign test precedes subtraction.
        const adjustment=amount(row[a].value,plan.scale,line)
        const apply=plan.when==='positive'?adjustment>0:plan.when==='negative'?adjustment<0:true
        if(apply)value=checked(value+(plan.operator==='+'?1:-1)*adjustment)
        if(adjustments){
          adjustments.values[i]=value
          if(apply){adjustments.applied[i]=1;adjustments.count++}
        }
      }
    }
    if(signs)signs[value<0?'negative':value>0?'positive':'zero'].push(i)
    contribute(group,period,i,value,raw,denominator);contribute(group,'',i,value,raw,denominator)
    contribute('',period,i,value,raw,denominator);contribute('','',i,value,raw,denominator)
  }
  const cells:PivotReport['cells']=new Map()
  for(const [k,cell] of buckets)cells.set(k,{value:valueOf(cell,plan.op),rows:cell.rows,
    ...(rate?{numerator:cell.total,denominator:cell.denominator}:{})})
  const ordered=[...periods].sort(),labels=[...groups].sort()
  const totals=ordered.map(t=>cells.get(key('',t))!.value)
  const report:PivotReport={signs,adjustments,plan:{...plan},schema:pivotSchema(table,types),unit:rate?'%':unit,periods:ordered,groups:labels,count:ids.size,cells,totals,
    subtotals:labels.map(g=>cells.get(key(g,''))!.value),grand:cells.get(key('',''))!.value}
  if(scope)report.scoped=true
  if(rate)report.rateCurrency=unit
  if(plan.complete&&ordered.length===2&&(plan.op==='sum'||plan.op==='count')){
    report.change=comparePeriods(report,ordered[0],ordered[1]).change
  }
  return report
}

function comparisonCells(report:PivotReport,earlier:string,later:string){
  if(report.plan.op!=='sum'&&report.plan.op!=='count')throw Error('Choose sum or count for period comparisons.')
  if(earlier>=later||!report.periods.includes(earlier)||!report.periods.includes(later))
    throw Error('Choose an earlier and a later period from the current result.')
  const first=cellAt(report,'',earlier),second=cellAt(report,'',later)
  if(!first||!second)throw Error('Choose periods with records from the current result.')
  return {first,second}
}

// Confirmation is session-owned. Only the selected periods contribute
// to their totals, comparable movements and missing-group findings.
export function comparePeriods(report:PivotReport,earlier:string,later:string){
  const {first,second}=comparisonCells(report,earlier,later)
  const before=first.value,after=second.value,delta=checked(after-before)
  const groups=report.groups.filter(group=>cellAt(report,group,earlier)||cellAt(report,group,later))
  const contributions=groups.flatMap(group=>{
    const a=cellAt(report,group,earlier),b=cellAt(report,group,later)
    return a&&b?[{group,delta:checked(b.value-a.value)}]:[]
  }).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta))
  let percent='unavailable'
  if(before>0){
    const scaled=(BigInt(Math.abs(delta))*10000n+BigInt(before)/2n)/BigInt(before)
    percent=(delta<0?'-':'')+(scaled/100n)+'.'+String(scaled%100n).padStart(2,'0')+'%'
  }
  const change={delta,percent,contributions}
  return {change,findings:comparisonFindings(report,change,groups,[earlier,later]),groupCount:groups.length,
    before,after,beforeCount:first.rows.length,afterCount:second.rows.length}
}

export function comparisonRows(report:PivotReport,group:string,earlier:string,later:string):number[]{
  comparisonCells(report,earlier,later)
  if(!report.groups.includes(group))throw Error('Choose a group from the current result.')
  const selected=new Set([...(cellAt(report,group,earlier)?.rows??[]),...(cellAt(report,group,later)?.rows??[])])
  return (cellAt(report,group,'')?.rows??[]).filter(index=>selected.has(index))
}

// Order comparable group movements by absolute magnitude. An absent group
// has no baseline, even when a whole period was confirmed.
function comparisonFindings(report:PivotReport,change:NonNullable<PivotReport['change']>,groups:string[],periods:string[]){
  const movements=change.contributions.filter(item=>item.delta!==0)
  const leaders=movements.filter(item=>Math.abs(item.delta)===Math.abs(movements[0].delta)).map(item=>item.group)
  const missing=groups.flatMap(group=>periods
    .filter(period=>!cellAt(report,group,period)).map(period=>({group,period})))
  return {leaders,missing,changed:movements.length}
}

export function pivotFindings(report:PivotReport){
  if(!report.change)return
  return comparisonFindings(report,report.change,report.groups,report.periods)
}

export type RateParts={numerator:number;denominator:number;count:number}
type GroupResult={group:string;period:string;value:number;count:number;numerator?:number;denominator?:number}
export type PivotBaseline={
  name:string;recipe:PivotPlan;schema:string;unit:string;periods:string[];totals:number[];grand:number;count:number
  rate?:{currency:string;periods:RateParts[];grand:RateParts}
} & ({version:2}|{version:3;chartGroup:string;breakdown:GroupResult[]})
function pivotRecipe(plan:PivotPlan){
  const recipe={...plan,complete:false}
  if(recipe.op!=='rate')delete recipe.denominator
  if(recipe.when===undefined)delete recipe.when
  if(recipe.bucket===undefined||recipe.bucket==='month')delete recipe.bucket
  if(recipe.op==='count'||recipe.op==='distinct'){
    if(recipe.op==='count')recipe.measure=''
    recipe.adjust='';recipe.currency='';recipe.operator='+';recipe.scale='units'
  }
  return recipe
}
// Retain the aggregate and denominator, never the source row indexes.
function groupResults(r:PivotReport){
  const values:GroupResult[]=[]
  for(const period of r.periods)for(const group of r.groups){
    const cell=cellAt(r,group,period)
    if(cell)values.push({period,group,value:cell.value,count:cell.rows.length,
      ...(r.plan.op==='rate'?{numerator:cell.numerator,denominator:cell.denominator}:{})})
  }
  return values
}
function requireWholeTable(report:PivotReport){
  if(report.scoped)throw Error('Only full-table pivots can be saved or compared.')
}
export function snapshotPivot(r:PivotReport,name:string,chartGroup?:string):PivotBaseline{
  requireWholeTable(r)
  return totalsSnapshot(r,name,chartGroup)
}
function totalsSnapshot(r:PivotReport,name:string,chartGroup?:string,rate?:PivotBaseline['rate']):PivotBaseline{
  if(r.plan.op==='rate'&&!rate)throw Error('Rates cannot be saved as an ordinary baseline.')
  const base={name:name.trim(),recipe:pivotRecipe(r.plan),schema:r.schema,unit:r.unit,periods:[...r.periods],
    totals:[...r.totals],grand:r.grand,count:r.count,...(rate?{rate}:{})}
  if(chartGroup===undefined)return {version:2,...base}
  if(chartGroup && !r.groups.includes(chartGroup))throw Error('Choose a chart group from the current result.')
  return {version:3,...base,chartGroup,breakdown:groupResults(r)}
}
export function snapshotRatePivot(r:PivotReport,name:string,chartGroup?:string):PivotBaseline{
  requireWholeTable(r)
  return rateSnapshot(r,name,chartGroup)
}
function cellParts(cell:ReturnType<typeof cellAt>):RateParts{
  if(!cell)throw Error('Rate component totals are missing. Run the analysis again.')
  const parts={numerator:cell.numerator!,denominator:cell.denominator!,count:cell.rows.length}
  requireRateParts(parts,cell.value)
  return parts
}
function groupParts(result:GroupResult):RateParts{
  return {numerator:result.numerator!,denominator:result.denominator!,count:result.count}
}
function rateSnapshot(r:PivotReport,name:string,chartGroup?:string):PivotBaseline{
  requireRateRecipe(r.plan,r.schema)
  const rate={currency:r.rateCurrency??'',periods:r.periods.map(period=>cellParts(cellAt(r,'',period))),grand:cellParts(cellAt(r))}
  const snapshot=totalsSnapshot(r,name,chartGroup,rate)
  requireRateBaseline(snapshot)
  return snapshot
}
export function schemaColumns(schema:string){
  const invalid=Error('Cannot compare these fields. Use a table with unique, named columns.')
  let entries:unknown
  try{entries=JSON.parse(schema)}catch{throw invalid}
  if(!Array.isArray(entries)||!entries.length||entries.length>256)throw invalid
  const columns=new Map<string,string>(),seen=new Set<string>()
  for(const pair of entries){
    if(!Array.isArray(pair)||pair.length!==2)throw invalid
    const [name,type]=pair
    if(typeof name!=='string'||!name.trim()||!['auto','number','text','date'].includes(type))throw invalid
    const key=name.trim().normalize('NFC').toLowerCase()
    if(seen.has(key))throw invalid
    seen.add(key)
    columns.set(name,type)
  }
  return columns
}
function requireRateRecipe(recipe:PivotPlan,schema:string){
  const columns=schemaColumns(schema)
  const roles=[recipe.id,recipe.period,recipe.group,recipe.measure,recipe.denominator??'',recipe.currency]
  if(recipe.op!=='rate'||recipe.version!==3||recipe.adjust!==''||recipe.operator!=='+'||recipe.when!==undefined||
    recipe.complete!==false||!['cents','units'].includes(recipe.scale)||
    (recipe.bucket!==undefined&&!calendarBuckets.includes(recipe.bucket))||
    roles.some(role=>!columns.has(role))||new Set(roles).size!==roles.length||
    [recipe.measure,recipe.denominator!].some(role=>identifier(role)||!['auto','number'].includes(columns.get(role)!)))
    throw Error('Rate fields or method changed. Review the numerator and denominator.')
}
function requireRateParts(parts:RateParts,value:number){
  if(!parts||!Number.isInteger(parts.count)||parts.count<1||parts.count>100000||
    checked(parts.denominator)<parts.count||rateValue(checked(parts.numerator),parts.denominator)!==value)
    throw Error('Invalid rate component totals. Review the source.')
}
function partsSumMatches(parts:RateParts[],expected:RateParts){
  // Sums across cells can have a different addition order from the source rows.
  return parts.reduce((sum,part)=>sum+BigInt(part.numerator),0n)===BigInt(expected.numerator)&&
    parts.reduce((sum,part)=>sum+BigInt(part.denominator),0n)===BigInt(expected.denominator)&&
    parts.reduce((sum,part)=>sum+part.count,0)===expected.count
}
function requireRateBaseline(before:PivotBaseline){
  requireRateRecipe(before.recipe,before.schema)
  const rate=before.rate
  const invalid=Error('Invalid rate component totals or coverage. Review the source.')
  const periodPattern=before.recipe.bucket==='year'?/^\d{4}$/:before.recipe.bucket==='quarter'?/^\d{4}-Q[1-4]$/:/^\d{4}-(0[1-9]|1[0-2])$/
  if(before.unit!=='%'||!rate||!isRateCurrency(rate.currency)||!Array.isArray(before.periods)||
    !before.periods.length||before.periods.length>100||!Array.isArray(rate.periods)||
    rate.periods.length!==before.periods.length||!Array.isArray(before.totals)||before.totals.length!==before.periods.length)throw invalid
  requireRateParts(rate.grand,before.grand)
  for(let i=0;i<before.periods.length;i++){
    const period=before.periods[i]
    if(typeof period!=='string'||!periodPattern.test(period)||(i>0&&period<=before.periods[i-1]))throw invalid
    requireRateParts(rate.periods[i],before.totals[i])
  }
  if(rate.grand.count!==before.count||!partsSumMatches(rate.periods,rate.grand))throw invalid
  if(before.version===3){
    const seen=new Set<string>(),groups=new Set<string>(),periods=new Map<string,RateParts[]>()
    if(!Array.isArray(before.breakdown)||before.breakdown.length>10000||typeof before.chartGroup!=='string')throw invalid
    for(const entry of before.breakdown){
      if(!entry)throw invalid
      const id=key(entry.group,entry.period),parts=groupParts(entry)
      if(typeof entry.group!=='string'||!entry.group.trim()||entry.group.length>160||!before.periods.includes(entry.period)||seen.has(id))throw invalid
      requireRateParts(parts,entry.value)
      seen.add(id);groups.add(entry.group)
      if(!periods.has(entry.period))periods.set(entry.period,[])
      periods.get(entry.period)!.push(parts)
    }
    if(groups.size>100||(groups.size+1)*(before.periods.length+1)>10000||
      (before.chartGroup&&!groups.has(before.chartGroup))||
      before.periods.some((period,i)=>!partsSumMatches(periods.get(period)??[],rate.periods[i])))throw invalid
  }else if(before.version!==2)throw invalid
}
const columnRoles=['id','period','group','measure','adjust','currency'] as const
function renameOptions(before:PivotBaseline,current:string){
  if(before.recipe.op==='rate'||before.rate!==undefined)throw Error('Rates cannot be remapped. Review the original fields.')
  const old=schemaColumns(before.schema),next=schemaColumns(current)
  if(columnRoles.some(role=>before.recipe[role]&&!old.has(before.recipe[role])))
    throw Error('Saved fields do not match the saved recipe.')
  if(old.size!==next.size)throw Error('Columns were added or removed. Only renamed columns can be matched.')
  const missing=Array.from(old,([name,type])=>({name,type})).filter(field=>!next.has(field.name))
  const added=[...next.keys()].filter(name=>!old.has(name))
  if([...old].some(([name,type])=>next.has(name)&&next.get(name)!==type)||
    [...old.values()].sort().join()!==[...next.values()].sort().join())
    throw Error('Column types changed. Restore the saved types before comparing.')
  return {missing,added,next}
}
export function pivotRenames(before:PivotBaseline,current:string){
  const {missing,added}=renameOptions(before,current)
  return {missing,added}
}
// Temporary comparison only. Recheck automatic types, amounts and currency on current rows.
export function remapPivot(before:PivotBaseline,current:string,choices:Record<string,string>):PivotBaseline{
  const {missing,added,next}=renameOptions(before,current)
  const remaining=new Set(added),selected=new Map(Object.entries(choices))
  if(selected.size!==missing.length)throw Error('Match only the missing columns.')
  for(const {name,type} of missing){
    const target=selected.get(name)
    if(!target||!remaining.delete(target))
      throw Error('Choose a different new column for each missing field.')
    if(next.get(target)!==type)throw Error('Choose a column with the same type.')
  }
  const recipe={...before.recipe}
  for(const role of columnRoles){
    const name=recipe[role]
    recipe[role]=selected.get(name)??name
  }
  return {...before,schema:current,recipe}
}
function requireComparable(before:PivotBaseline,after:PivotReport){
  const rate=before.recipe.op==='rate'||after.plan.op==='rate'||before.rate!==undefined||after.rateCurrency!==undefined
  if(rate&&(before.recipe.op!=='rate'||after.plan.op!=='rate'||!before.rate||!after.rateCurrency))
    throw Error('Rates cannot be compared with an ordinary baseline.')
  const saved=pivotRecipe(before.recipe),current=pivotRecipe(after.plan)
  if(before.schema!==after.schema||before.unit!==after.unit||saved.bucket!==current.bucket||
    Object.entries(saved).some(([k,v])=>current[k as keyof PivotPlan]!==v)||
    (rate&&before.rate!.currency!==after.rateCurrency))
    throw Error('Fields, method or currency changed. Review the source before replacing any totals.')
  if(rate){
    requireRateBaseline(before)
    // A saved chart group may no longer have records, so validate the current
    // breakdown without requesting that group as the chart filter.
    return rateSnapshot(after,before.name,before.version===3?'':undefined)
  }
}
export function comparePivot(before:PivotBaseline,after:PivotReport){
  requireWholeTable(after)
  const nextRate=requireComparable(before,after)
  return periodChanges(before,after,nextRate)
}
type RateChange={oldParts?:RateParts;nextParts?:RateParts;changed?:boolean}
type PeriodChange={period:string;old?:number;next?:number;delta?:number}&RateChange
function sameParts(old:RateParts|undefined,next:RateParts|undefined){
  return !!old&&!!next&&old.numerator===next.numerator&&old.denominator===next.denominator&&old.count===next.count
}
function periodChanges(before:PivotBaseline,after:PivotReport,nextRate?:PivotBaseline):PeriodChange[]{
  return Array.from(new Set([...before.periods,...after.periods])).sort().map(period=>{
    const oldIndex=before.periods.indexOf(period),nextIndex=after.periods.indexOf(period)
    const old=before.totals[oldIndex],next=after.totals[nextIndex]
    const delta=old===undefined||next===undefined?undefined:nextRate?next-old:checked(next-old)
    if(nextRate){
      const oldParts=before.rate!.periods[oldIndex],nextParts=nextRate.rate!.periods[nextIndex]
      return {period,old,next,delta,oldParts,nextParts,changed:!sameParts(oldParts,nextParts)}
    }
    return {period,old,next,delta}
  })
}

type GroupChange={
  period:string;group:string;old?:number;next?:number;oldCount?:number;nextCount?:number;delta?:number
}&RateChange
export function compareGroups(before:PivotBaseline,after:PivotReport):GroupChange[]|undefined{
  requireWholeTable(after)
  const nextRate=requireComparable(before,after)
  return categoryChanges(before,after,nextRate)
}
function categoryChanges(before:PivotBaseline,after:PivotReport,nextRate?:PivotBaseline):GroupChange[]|undefined{
  if(before.version===2)return undefined
  const cells=new Map<string,GroupChange>()
  for(const entry of before.breakdown){
    const {group,period,value,count}=entry
    cells.set(key(group,period),{group,period,old:value,oldCount:count,
      ...(nextRate?{oldParts:groupParts(entry),changed:true}:{})})
  }
  const current=nextRate?.version===3?nextRate.breakdown:groupResults(after)
  for(const entry of current){
    const {group,period,value,count}=entry
    const id=key(group,period)
    const prior=cells.get(id),nextParts=nextRate?groupParts(entry):undefined
    if(prior?.old===value && prior.oldCount===count && (!nextRate||sameParts(prior.oldParts,nextParts))){
      cells.delete(id)
      continue
    }
    const delta=prior?.old===undefined?undefined:nextRate?value-prior.old:checked(value-prior.old)
    cells.set(id,{group,period,...prior,next:value,nextCount:count,delta,
      ...(nextRate?{nextParts,changed:true}:{})})
  }
  return [...cells.values()].sort((a,b)=>a.period===b.period
    ? (a.group<b.group?-1:a.group>b.group?1:0)
    : (a.period<b.period?-1:1))
}

// A retained range must resolve to precisely the records that produced this
// report. Grid order is presentation only. Positions never enter storage.
export function reviewedRange(report:PivotReport,indexes:readonly number[]){
  const included=cellAt(report,'','')?.rows
  const pending=new Set(indexes)
  if(!report.scoped || !included || indexes.length!==report.count || included.length!==report.count ||
     pending.size!==report.count || !included.every(i=>pending.delete(i)))
    throw Error('The reviewed records changed. Run the analysis again.')
  return {
    snapshot:(name:string,group?:string)=>totalsSnapshot(report,name,group),
    snapshotRate:(name:string,group?:string)=>rateSnapshot(report,name,group),
    compare(before:PivotBaseline){
      const nextRate=requireComparable(before,report)
      return {periods:periodChanges(before,report,nextRate),groups:categoryChanges(before,report,nextRate)}
    }
  }
}
