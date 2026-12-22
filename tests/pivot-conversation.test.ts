import {expect,it} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import {cellAt,comparePeriods,initialPlan,preparePivotQuery,proposePivot,runPivot,validatePivotPair,type PivotPlan} from '../src/data/pivot'

const names=['Receipt ID','Date','Category','Gross','Adjustment','Currency']
const prior:PivotPlan={...initialPlan(names),op:'rate',version:3,bucket:'year',group:'Gross',period:'Currency',id:'Category',
  currency:'Date',measure:'Adjustment',scale:'units',denominator:'Gross',complete:true}
const explicit='Which categories contributed most to the change in net spend from 2026-01 to 2026-03, using Date in cents?'
const direct='How did net spend change by category from 2026-01 to 2026-02 in cents?'
const monthly='Show monthly net spend by category in cents'
const expected:PivotPlan={...initialPlan(names),adjust:'Adjustment',scale:'cents',complete:false}

it('prepares the existing typed review from direct questions without carrying a previous rate or its fields',()=>{
  expect(preparePivotQuery(explicit,names,prior)).toEqual({plan:expected,pair:{earlier:'2026-01',later:'2026-03'}})
  expect(preparePivotQuery(direct,names,prior)).toEqual({plan:expected,pair:{earlier:'2026-01',later:'2026-02'}})
  expect(preparePivotQuery(monthly,names,prior)).toEqual({plan:expected})
  expect(preparePivotQuery(monthly,names,prior).plan).not.toHaveProperty('denominator')
  expect(prior).toMatchObject({op:'rate',bucket:'year',complete:true})
  const monthNames=names.map(name=>name==='Date'?'Month':name)
  expect(preparePivotQuery(direct,monthNames,prior).plan).toEqual({...expected,period:'Month'})
  expect(preparePivotQuery(monthly,names,prior).plan).toEqual(proposePivot('net spend by Category and Date in cents',names,initialPlan(names)))
})

it('prepares explicitly named monthly sums and averages with the requested scale',()=>{
  const fields=[...names,'Travel Cost','Region']
  const sum='Show monthly sum of Travel Cost by Region in units'
  const mean='Show monthly average of Travel Cost by Region, using Date in cents.'
  expect(preparePivotQuery(sum,fields,prior)).toEqual({plan:{...expected,measure:'Travel Cost',group:'Region',adjust:'',scale:'units'}})
  expect(preparePivotQuery(mean,fields,prior)).toEqual({plan:{...expected,op:'mean',measure:'Travel Cost',group:'Region',adjust:''}})
  expect(()=>preparePivotQuery('Show monthly sum of Travel Cost by Region in cents',names,prior)).toThrow('Unknown field')
  expect(()=>preparePivotQuery('Show monthly average of Receipt ID by Category in units',names,prior)).toThrow('numeric measure')
})

it('refuses multiple exact interpretations of connectors in natural questions and retains literal legacy field bindings',()=>{
  const usingNames=[...names,'Category using Date']
  const using='Show monthly net spend by Category using Date in cents'
  expect(()=>preparePivotQuery(using,usingNames,prior)).toThrow('Ambiguous question')
  expect(preparePivotQuery(using,names,prior).plan).toEqual(expected)
  expect(preparePivotQuery(using,usingNames.filter(name=>name!=='Category'),prior).plan.group).toBe('Category using Date')
  expect(preparePivotQuery('net spend by Category using Date and Date in cents',usingNames,initialPlan(usingNames)).plan.group)
    .toBe('Category using Date')

  const ofNames=[...names,'of Gross']
  const of='Show monthly average of Gross by Category in cents'
  expect(()=>preparePivotQuery(of,ofNames,prior)).toThrow('Ambiguous question')
  expect(preparePivotQuery(of,names,prior).plan.measure).toBe('Gross')
  expect(preparePivotQuery(of,ofNames.filter(name=>name!=='Gross'),prior).plan.measure).toBe('of Gross')
  expect(preparePivotQuery('mean of Gross by Category and Date in cents',ofNames,initialPlan(ofNames)).plan.measure).toBe('of Gross')

  const by='Show monthly sum Gross by Category by Region in cents'
  expect(()=>preparePivotQuery(by,[...names,'Gross by Category','Region','Category by Region'],prior)).toThrow('Ambiguous question')
  const repeatedUsing='Show monthly net spend by Category using Date using Month in cents'
  expect(()=>preparePivotQuery(repeatedUsing,[...names,'Date using Month','Category using Date','Month'],prior)).toThrow('Ambiguous question')
  const comma='Show monthly net spend by Category, using Date in cents'
  expect(()=>preparePivotQuery(comma,[...names,'Category,'],prior)).toThrow('Ambiguous question')
})

it('requires uniquely labelled headers and uniquely bound implicit roles',()=>{
  for(const duplicate of [' category ','DATE','gross'])expect(()=>preparePivotQuery(monthly,[...names,duplicate],prior)).toThrow('Duplicate column')
  expect(()=>preparePivotQuery(monthly,[...names,'Café','Cafe\u0301'],prior)).toThrow('Duplicate column')
  expect(()=>preparePivotQuery(monthly,[...names,'Month'],prior)).toThrow('Ambiguous date')
  expect(preparePivotQuery(explicit,[...names,'Month'],prior).plan.period).toBe('Date')
  expect(()=>preparePivotQuery(explicit,[...names,'Record ID'],prior)).toThrow('Ambiguous record ID')
  expect(()=>preparePivotQuery(explicit,[...names,'CCY'],prior)).toThrow('Ambiguous currency')
  expect(()=>preparePivotQuery(explicit,names.filter(name=>name!=='Currency'),prior)).toThrow('Missing currency')
  expect(()=>preparePivotQuery(explicit,names.filter(name=>name!=='Adjustment'),prior)).toThrow('Unknown field')
  expect(()=>preparePivotQuery(explicit.replace('using Date','using Unknown'),names,prior)).toThrow('Unknown field')
  expect(()=>preparePivotQuery('net spend by Category and Date in cents',[...names,' category '],prior)).toThrow('Duplicate column')
})

it('refuses omitted scales, arbitrary fields, filters, causes and unapproved date pairs',()=>{
  for(const query of [
    monthly.replace(' in cents',''),direct.replace(' in cents',''),explicit.replace(' in cents',''),
    'Show monthly net spend by category in dollars',
    'Why did net spend increase in cents?',
    'Show monthly net spend by category in cents where Category is Hotel',
    'Which categories caused the change in net spend from 2026-01 to 2026-03 in cents?',
    'Show monthly net spend by category in cents and chart it'
  ])expect(()=>preparePivotQuery(query,names,prior)).toThrow('choose row filters separately')
  for(const query of [monthly.replace(' in cents',''),direct.replace(' in cents',''),explicit.replace(' in cents','')])
    expect(()=>preparePivotQuery(query,names,prior)).toThrow(/^Please include cents or units\./)
  expect(()=>preparePivotQuery('Why did net spend increase in cents?',names,prior)).toThrow('Ask which categories contributed to a measured change')
  for(const dates of ['2026-01 to 2026-01','2026-03 to 2026-01']){
    expect(()=>preparePivotQuery(direct.replace('2026-01 to 2026-02',dates),names,prior)).toThrow('chronological order')
  }
  for(const dates of ['2026-01 to 2026-13','2026-01-01 to 2026-02-01']){
    expect(()=>preparePivotQuery(direct.replace('2026-01 to 2026-02',dates),names,prior)).toThrow('Use “compare')
  }
})

const records=[
  '0001,2026-01-01,Rail,10000,0,USD',
  '0002,2026-01-15,Hotel,25000,-5000,USD',
  '0003,2026-02-01,Rail,15000,0,USD',
  '0004,2026-02-12,Hotel,30000,-2500,USD',
  '0005,2026-02-20,Hotel,0,-2500,USD',
  '0006,2026-03-01,Rail,20000,0,USD',
  '0007,2026-03-25,Hotel,30000,-5000,USD'
]
const source=(rows:string[])=>[names.join(','),...rows].join('\n')
const run=(text:string,plan:PivotPlan)=>runPivot(parseDelimited(text,'csv'),plan,{},text.length)
it('matches the manual ledger, holds findings until comparison approval and drills to the original signed amounts',async()=>{
  const text=source(records),table=parseDelimited(text,'csv')
  const before=structuredClone(table)
  const prepared=preparePivotQuery(direct,names,prior)
  const report=await runPivot(table,prepared.plan,{},text.length)
  const manual=await run(text,expected)
  expect(report).toEqual(manual)
  expect(report.grand).toBe(115000)
  expect(report.totals).toEqual([30000,40000,45000])
  expect(report.change).toBeUndefined()
  validatePivotPair(prepared.pair!,report.periods)
  expect(comparePeriods(report,prepared.pair!.earlier,prepared.pair!.later).change).toEqual({
    delta:10000,percent:'33.33%',contributions:[{group:'Hotel',delta:5000},{group:'Rail',delta:5000}]
  })
  expect(cellAt(report,'Hotel','2026-02')).toEqual({value:25000,rows:[3,4]})
  expect(table).toEqual(before)
})

it('rechecks both named periods after a source change and preserves existing row safety checks',async()=>{
  const prepared=preparePivotQuery(explicit,names,prior)
  const missing=await run(source(records.slice(2,5)),prepared.plan)
  expect(missing.change).toBeUndefined()
  expect(()=>validatePivotPair(prepared.pair!,missing.periods)).toThrow('Both named comparison periods')
  const text=source(records)
  await expect(run(text.replace('0002','0001'),prepared.plan)).rejects.toThrow('duplicate record ID')
  await expect(run(text.replace('USD','EUR'),prepared.plan)).rejects.toThrow('mixed currency')
  await expect(run(text.replace('2026-02-01','2026-02-30'),prepared.plan)).rejects.toThrow('Invalid date')
})
