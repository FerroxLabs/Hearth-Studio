import {it,expect} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import type {TypeChoices} from '../src/data/explore'
import {initialPlan,proposePivot,runPivot,cellAt,pivotChart,displayAmount,snapshotPivot,reviewedRange,
  snapshotRatePivot,comparePivot,compareGroups,comparePeriods,comparisonRows,pivotRenames,remapPivot,type PivotPlan,type PivotBaseline} from '../src/data/pivot'

const names=['Receipt ID','Month','Category','Returned','Gross','Currency']
const query='rate Returned / Gross by Category and Month in cents'
const plan:PivotPlan={...initialPlan(names),op:'rate',version:3,measure:'Returned',denominator:'Gross',scale:'cents'}
const source=[names.join(','),'0001,2026-01,A,1,2,USD','0002,2026-01,A,9,90,USD',
  '0003,2026-02,A,-1,8,USD','0004,2026-02,B,8,32,USD'].join('\n')
const run=(text=source,method=plan,types:TypeChoices={},indexes?:number[])=>
  runPivot(parseDelimited(text,'csv'),method,types,text.length,undefined,indexes)

it('computes the weighted rate from exact component sums in every cell, across manual and typed plans',async()=>{
  const report=await run()
  const automatic=await run(source,proposePivot(query,names,initialPlan(names)))
  expect(automatic.cells).toEqual(report.cells)
  expect(report.unit).toBe('%')
  expect(report.rateCurrency).toBe('USD')
  expect(report.signs).toBeUndefined()
  expect(report.adjustments).toBeUndefined()
  expect(report.change).toBeUndefined()
  expect(report.count).toBe(4)
  expect(cellAt(report,'A','2026-01')).toEqual({value:1087,numerator:10,denominator:92,rows:[0,1]})
  expect(displayAmount(report.unit,1087)).toBe('10.87%')
  expect(cellAt(report,'A','2026-02')).toEqual({value:-1250,numerator:-1,denominator:8,rows:[2]})
  expect(cellAt(report,'B','2026-01')).toBeUndefined()
  expect(report.totals).toEqual([1087,1750])
  expect(report.subtotals).toEqual([900,2500])
  expect(report.grand).toBe(1288)
  expect(cellAt(report)).toEqual({value:1288,numerator:17,denominator:132,rows:[0,1,2,3]})
  expect(cellAt(report,'','2026-02')).toEqual({value:1750,numerator:7,denominator:40,rows:[2,3]})
  expect(cellAt(report,'A','')).toEqual({value:900,numerator:9,denominator:100,rows:[0,1,2]})
  expect(pivotChart(report,'period','A').rows.map(row=>[row.value,row.numerator,row.denominator,row.count])).toEqual([
    [1087,10,92,2],[-1250,-1,8,1],
  ])
  expect(pivotChart(report,'group','2026-01').rows.map(row=>[row.value,row.numerator,row.denominator,row.count])).toEqual([
    [1087,10,92,2],[undefined,undefined,undefined,0],
  ])
})

it('uses the same weighted aggregation for calendar quarters and years',async()=>{
  const dated=source.replace('2026-02,A','2026-04,A').replace('2026-02,B','2027-02,B')
  for(const bucket of ['quarter','year'] as const){
    const method=proposePivot(query+' per '+bucket,names,plan)
    expect(method.bucket).toBe(bucket)
    const report=await run(dated,method)
    expect(report.periods).toEqual(bucket==='quarter'?['2026-Q1','2026-Q2','2027-Q1']:['2026','2027'])
    expect(report.totals).toEqual(bucket==='quarter'?[1087,-1250,2500]:[900,2500])
    expect(report.grand).toBe(1288)
    expect(report.cells).toEqual((await run(dated,{...plan,bucket})).cells)
  }
})

it('rounds signed rate ties away from zero with BigInt and keeps displayed decimal places',async()=>{
  for(const [scale,numerator,denominator,expected] of [
    ['cents','1','20000',1],['cents','-1','20000',-1],
    ['cents','-1','30000',0],['cents','0','13',0],
    ['units','0.01','0.32',313],['units','-0.01','0.32',-313],
    ['units','800040000000.00','800000000000',10001],
    ['units','800039999999.99','800000000000',10000],
    ['units','-800040000000.00','800000000000',-10001],
  ] as const){
    const text=names.join(',')+'\n1,2026-01,A,'+numerator+','+denominator+',USD'
    expect((await run(text,{...plan,scale})).grand).toBe(expected)
  }
  expect(displayAmount('%',5000)).toBe('50.00%')
  expect(displayAmount('%',-1)).toBe('-0.01%')
  expect(displayAmount('%',0)).toBe('0.00%')
  expect(displayAmount('%',999999999999999)).toBe('9999999999999.99%')
})

it('refuses invalid, unknown and ambiguous rate component values and currencies',async()=>{
  for(const bad of ['','0','-0','-2','0.005','1e2','001','EUR 1']){
    await expect(run(source.replace('A,1,2,USD','A,1,'+bad+',USD'))).rejects.toThrow(/Row 2/)
  }
  for(const bad of ['','001','1.5','1e2','1 USD']){
    await expect(run(source.replace('A,1,2,USD','A,'+bad+',2,USD'))).rejects.toThrow(/Row 2/)
  }
  await expect(run(source.replace('USD','EUR'))).rejects.toThrow(/mixed currency/)
  await expect(run(source.replaceAll('USD','XYZ'))).rejects.toThrow(/Unsupported currency/)
  await expect(run(source.replace('USD',''))).rejects.toThrow(/Missing or mixed currency/)
  expect((await run(source.replaceAll('USD','usd'))).rateCurrency).toBe('USD')
  await expect(run(source.replace('0002',' 0001 '))).rejects.toThrow(/duplicate record ID/)
})

it('validates different existing non-identifier operands and numeric overrides for both roles',async()=>{
  for(const denominator of ['',undefined,'Unknown','Returned','Currency','Month','Category','Receipt ID']){
    await expect(run(source,{...plan,denominator})).rejects.toThrow(/separate, existing fields/)
  }
  const coded=source.replace('Gross','Account Number').replace('Returned','Returned ID')
  await expect(run(coded,{...plan,measure:'Returned ID',denominator:'Account Number'})).rejects.toThrow(/Identifiers/)
  await expect(run(source.replace('Gross','Gross ID'),{...plan,denominator:'Gross ID'})).rejects.toThrow(/Identifiers/)
  for(const column of [3,4])for(const type of ['text','date'] as const){
    await expect(run(source,plan,{[column]:type})).rejects.toThrow(/numeric measures/)
  }
  expect((await run(source,plan,{3:'number',4:'number'})).grand).toBe(1288)
})

it('refuses incompatible rate recipes and removes rate-only fields when changing typed operation',async()=>{
  for(const changes of [{version:1},{version:2},{adjust:'Gross'},{when:'positive'},{complete:true},{operator:'-'}] as const){
    await expect(run(source,{...plan,...changes})).rejects.toThrow(/Rates cannot/)
  }
  for(const expression of ['rate Returned','rate Returned + Gross','rate Returned / Gross / Gross']){
    expect(()=>proposePivot(expression+' by Category and Month in cents',names,plan)).toThrow(/rate Numerator/)
  }
  expect(()=>proposePivot(query+' when adjustment is negative',names,plan)).toThrow(/no adjustment condition/)
  expect(()=>proposePivot(query.replace('Returned','Missing'),names,plan)).toThrow(/Unknown field/)
  const conditional=proposePivot('sum Returned + Gross by Category and Month in cents when adjustment is negative',names,plan)
  expect(conditional.version).toBe(2)
  expect(conditional).not.toHaveProperty('denominator')
  const restored=proposePivot(query,names,conditional)
  expect(restored).toMatchObject({version:3,op:'rate',measure:'Returned',denominator:'Gross',adjust:'',when:undefined,complete:false,operator:'+'})
  const ordinary=proposePivot('sum Returned by Category and Month in cents',names,restored)
  expect(ordinary).not.toHaveProperty('denominator')
  expect(ordinary.version).toBe(1)
  expect((await run(source,ordinary)).grand).toBe(17)
  await expect(run(source,{...ordinary,denominator:'Gross'})).rejects.toThrow()
})

it('uses only reviewed rows and refuses ordinary saved baselines and period comparisons',async()=>{
  const text=source+'\n0005,2026-02,Excluded,100,0,EUR'
  const selected=[1,0]
  const pending=run(text,plan,{},selected)
  selected[0]=4
  const report=await pending
  expect(report.scoped).toBe(true)
  expect(report.groups).toEqual(['A'])
  expect(report.count).toBe(2)
  expect(report.grand).toBe(1087)
  expect(cellAt(report)?.rows).toEqual([1,0])
  await expect(run(text)).rejects.toThrow(/mixed currency/)
  await expect(run(text,plan,{},[0,0])).rejects.toThrow(/duplicate source row/)
  const whole=await run()
  const prior=snapshotPivot(await run(source,proposePivot('sum Returned by Category and Month in cents',names,plan)),'Sum','')
  for(const chartGroup of [undefined,'A']){
    expect(()=>snapshotPivot(whole,'Rate',chartGroup)).toThrow(/cannot be saved/)
    expect(()=>snapshotPivot(report,'Rate',chartGroup)).toThrow(/full-table/)
    expect(()=>reviewedRange(report,[1,0]).snapshot('Rate',chartGroup)).toThrow(/cannot be saved/)
  }
  expect(()=>comparePivot(prior,whole)).toThrow(/Rates cannot/)
  expect(()=>compareGroups(prior,whole)).toThrow(/Rates cannot/)
  expect(()=>reviewedRange(report,[1,0]).compare(prior)).toThrow(/Rates cannot/)
  expect(()=>comparePeriods(whole,'2026-01','2026-02')).toThrow(/sum or count/)
  expect(()=>comparisonRows(whole,'A','2026-01','2026-02')).toThrow(/sum or count/)
})

it('retains reviewed rate component totals and optional breakdown without source row indexes',async()=>{
  const whole=await run()
  const totals=snapshotRatePivot(whole,' Reviewed rate ')
  expect(totals).toEqual({version:2,name:'Reviewed rate',recipe:{version:3,op:'rate',id:'Receipt ID',period:'Month',group:'Category',measure:'Returned',denominator:'Gross',
    currency:'Currency',adjust:'',operator:'+',scale:'cents',complete:false},schema:whole.schema,
    unit:'%',periods:['2026-01','2026-02'],totals:[1087,1750],grand:1288,count:4,
    rate:{currency:'USD',periods:[{numerator:10,denominator:92,count:2},{numerator:7,denominator:40,count:2}],
      grand:{numerator:17,denominator:132,count:4}}})
  expect(totals.recipe).not.toHaveProperty('bucket')
  expect(totals.recipe).not.toHaveProperty('when')
  const implicitMonth=snapshotRatePivot(await run(source,{...plan,bucket:undefined,when:undefined}),'Reviewed rate')
  expect(implicitMonth).toEqual(totals)
  expect(implicitMonth.recipe).not.toHaveProperty('bucket')
  expect(implicitMonth.recipe).not.toHaveProperty('when')
  expect(totals).not.toHaveProperty('breakdown')
  expect(totals).not.toHaveProperty('chartGroup')
  const detailed=snapshotRatePivot(whole,'Reviewed rate','A')
  expect(detailed).toEqual({...totals,version:3,chartGroup:'A',breakdown:[
    {period:'2026-01',group:'A',value:1087,count:2,numerator:10,denominator:92},
    {period:'2026-02',group:'A',value:-1250,count:1,numerator:-1,denominator:8},
    {period:'2026-02',group:'B',value:2500,count:1,numerator:8,denominator:32},
  ]})
  expect(compareGroups(totals,whole)).toBeUndefined()
  expect(compareGroups(detailed,whole)).toEqual([])
  expect(comparePivot(detailed,whole).map(change=>[change.changed,change.delta])).toEqual([[false,0],[false,0]])
  expect(()=>snapshotRatePivot(whole,'Rate','Missing')).toThrow(/chart group/)
})

it('replays changed components even when the displayed percentage or aggregate amounts match',async()=>{
  const before=snapshotRatePivot(await run(),'Rates','')
  const doubled=await run(source.replace('A,1,2,USD','A,2,4,USD').replace('A,9,90,USD','A,18,180,USD'))
  const change={old:1087,next:1087,delta:0,changed:true,
    oldParts:{numerator:10,denominator:92,count:2},nextParts:{numerator:20,denominator:184,count:2}}
  expect(comparePivot(before,doubled)).toEqual([
    {period:'2026-01',...change},
    {period:'2026-02',old:1750,next:1750,delta:0,changed:false,
      oldParts:{numerator:7,denominator:40,count:2},nextParts:{numerator:7,denominator:40,count:2}},
  ])
  expect(compareGroups(before,doubled)).toEqual([{period:'2026-01',group:'A',oldCount:2,nextCount:2,...change}])
  const split=await run(source.replace('A,1,2,USD','A,1,1,USD')+'\n0005,2026-01,A,0,1,USD')
  expect(comparePivot(before,split)[0]).toMatchObject({delta:0,changed:true,nextParts:{numerator:10,denominator:92,count:3}})
  expect(compareGroups(before,split)).toMatchObject([{period:'2026-01',group:'A',delta:0,changed:true,oldCount:2,nextCount:3}])
  const fractional=names.join(',')+'\n0001,2026-01,A,1,10001,USD'
  const rounded=snapshotRatePivot(await run(fractional),'Rounded','')
  const revised=await run(fractional.replace('10001','10002'))
  expect(comparePivot(rounded,revised)).toMatchObject([{old:1,next:1,delta:0,changed:true,
    oldParts:{numerator:1,denominator:10001,count:1},nextParts:{numerator:1,denominator:10002,count:1}}])
  expect(compareGroups(rounded,revised)).toMatchObject([{old:1,next:1,delta:0,changed:true}])
})

it('compares changed groups and calendar coverage with signed percentage-point differences',async()=>{
  const before=snapshotRatePivot(await run(),'Rates','B')
  const rows=source.split('\n').filter(row=>!row.startsWith('0004,'))
  const revised=await run(rows.join('\n').replaceAll('2026-01,A','2026-03,C').replace('A,-1,8,USD','A,-2,8,USD'))
  expect(comparePivot(before,revised)).toEqual([
    {period:'2026-01',old:1087,next:undefined,delta:undefined,changed:true,
      oldParts:{numerator:10,denominator:92,count:2},nextParts:undefined},
    {period:'2026-02',old:1750,next:-2500,delta:-4250,changed:true,
      oldParts:{numerator:7,denominator:40,count:2},nextParts:{numerator:-2,denominator:8,count:1}},
    {period:'2026-03',old:undefined,next:1087,delta:undefined,changed:true,
      oldParts:undefined,nextParts:{numerator:10,denominator:92,count:2}},
  ])
  expect(compareGroups(before,revised)).toEqual([
    {period:'2026-01',group:'A',old:1087,oldCount:2,oldParts:{numerator:10,denominator:92,count:2},changed:true},
    {period:'2026-02',group:'A',old:-1250,next:-2500,oldCount:1,nextCount:1,delta:-1250,changed:true,
      oldParts:{numerator:-1,denominator:8,count:1},nextParts:{numerator:-2,denominator:8,count:1}},
    {period:'2026-02',group:'B',old:2500,oldCount:1,oldParts:{numerator:8,denominator:32,count:1},changed:true},
    {period:'2026-03',group:'C',next:1087,nextCount:2,delta:undefined,nextParts:{numerator:10,denominator:92,count:2},changed:true},
  ])
  // Both rates can be within the supported range even when their difference is larger.
  const units={...plan,scale:'units' as const}
  const high=names.join(',')+'\n0001,2026-01,A,600000000.00,0.01,USD'
  const positive=snapshotRatePivot(await run(high,units),'Large')
  const negative=await run(high.replace('600000000','-600000000'),units)
  expect(comparePivot(positive,negative)[0].delta).toBe(-1200000000000000)
})

it('only snapshots and compares a scoped rate using its exact reviewed row indexes',async()=>{
  const text=source+'\n0005,2026-01,Excluded,100,0,EUR'
  const scoped=await run(text,plan,{},[0,1])
  expect(()=>snapshotRatePivot(scoped,'Rates')).toThrow(/full-table/)
  expect(()=>reviewedRange(scoped,[0,2]).snapshotRate('Rates')).toThrow(/reviewed records changed/)
  const before=reviewedRange(scoped,[1,0]).snapshotRate('Rates','')
  expect(before.rate).toEqual({currency:'USD',periods:[{numerator:10,denominator:92,count:2}],grand:{numerator:10,denominator:92,count:2}})
  const after=await run(text.replace('A,1,2,USD','A,2,4,USD').replace('A,9,90,USD','A,18,180,USD'),plan,{},[1,0])
  expect(()=>comparePivot(before,after)).toThrow(/full-table/)
  const changes=reviewedRange(after,[0,1]).compare(before)
  expect(changes.periods).toMatchObject([{period:'2026-01',delta:0,changed:true,nextParts:{numerator:20,denominator:184,count:2}}])
  expect(changes.groups).toMatchObject([{group:'A',period:'2026-01',delta:0,changed:true,nextParts:{numerator:20,denominator:184,count:2}}])
})

it('rejects incomplete or inconsistent components and refuses method, schema, role and currency rebinding',async()=>{
  const report=await run()
  const before=snapshotRatePivot(report,'Rates','A')
  const mutations:Array<(baseline:PivotBaseline)=>void>=[
    baseline=>delete baseline.rate,
    baseline=>baseline.rate!.periods.pop(),
    baseline=>baseline.rate!.periods[0].denominator=0,
    baseline=>baseline.rate!.periods[0].count=3,
    baseline=>baseline.rate!.periods[0].numerator=11,
    baseline=>baseline.rate!.grand.denominator=133,
    baseline=>baseline.totals[0]=1086,
    baseline=>baseline.recipe.denominator=baseline.recipe.measure,
    baseline=>baseline.rate!.currency='XYZ',
    baseline=>{if(baseline.version===3)baseline.breakdown[0].denominator=184},
    baseline=>{if(baseline.version===3)baseline.breakdown.push(baseline.breakdown[0])},
  ]
  for(const mutate of mutations){
    const corrupt=structuredClone(before)
    mutate(corrupt)
    expect(()=>comparePivot(corrupt,report)).toThrow()
    expect(()=>compareGroups(corrupt,report)).toThrow()
  }
  for(const after of [await run(source.replaceAll('USD','EUR')),await run(source,plan,{3:'number'}),
    await run(source,{...plan,bucket:'quarter'})]){
    expect(()=>comparePivot(before,after)).toThrow(/Fields, method or currency changed/)
  }
  const alternate=source.split('\n').map((row,i)=>row+(i?',100':',Other')).join('\n')
  const exact=snapshotRatePivot(await run(alternate),'Exact')
  const rebound=await run(alternate,{...plan,denominator:'Other'})
  expect(()=>comparePivot(exact,rebound)).toThrow(/Fields, method/)
  expect(()=>pivotRenames(before,report.schema)).toThrow(/cannot be remapped/)
  expect(()=>remapPivot(before,report.schema,{})).toThrow(/cannot be remapped/)
  const ordinary=await run(source,proposePivot('sum Returned by Category and Month in cents',names,plan))
  expect(()=>snapshotRatePivot(ordinary,'Rate')).toThrow(/Rate fields or method/)
  expect(()=>comparePivot(before,ordinary)).toThrow(/Rates cannot/)
  expect(()=>snapshotRatePivot({...report,rateCurrency:'XYZ'},'Rate')).toThrow()
  expect(()=>snapshotRatePivot({...report,totals:[1086,1750]},'Rate')).toThrow()
})

it('bounds each component sum and the scaled ratio before producing a report',async()=>{
  const units={...plan,scale:'units' as const}
  for(const [numerator,denominator] of [['999999999999','1'],['1','999999999999']]){
    const text=[names.join(','),...Array.from({length:11},(_,i)=>i+',2026-01,A,'+numerator+','+denominator+',USD')].join('\n')
    await expect(run(text,units)).rejects.toThrow(/exact amount range/)
  }
  const excessive=names.join(',')+'\n1,2026-01,A,999999999999,0.01,USD'
  await expect(run(excessive,units)).rejects.toThrow(/Rate exceeds/)
})

it('obeys the input cap and observes cancellation during a large weighted scan',async()=>{
  const text=[names.join(','),...Array.from({length:100000},(_,i)=>i+',2026-01,A,1,2,USD')].join('\n')
  const table=parseDelimited(text,'csv')
  let checks=0
  await expect(runPivot(table,plan,{},text.length,()=>++checks<3)).rejects.toThrow(/cancelled/)
  expect(checks).toBe(3)
  const completed=await runPivot(table,plan,{},text.length)
  expect(completed.grand).toBe(5000)
  expect(cellAt(completed)).toMatchObject({numerator:100000,denominator:200000})
  expect(cellAt(completed)?.rows.at(-1)).toBe(99999)
  await expect(runPivot({...table,rows:Array(100001)},plan,{},text.length,undefined,[0])).rejects.toThrow(/smaller table/)
},15000)
