import {it,expect} from 'vitest'
import {packSource,unpackTable} from '../src/data/table-transfer'
import {parseDelimited} from '../src/data/delimited'
import {initialPlan,proposePivot,runPivot,cellAt,pivotChart,snapshotPivot,comparePivot,compareGroups,pivotLimit,pivotSchema,pivotRenames,remapPivot} from '../src/data/pivot'
const source='Receipt ID,Month,Category,Gross,Adjustment,Currency\n0001,2026-01,Rail,10000,0,USD\n0002,2026-01,Hotel,25000,-5000,USD\n0003,2026-02,Rail,15000,0,USD\n0004,2026-02,Hotel,30000,-2500,USD\n0005,2026-02,Hotel,0,-2500,USD'
const names=source.split('\n')[0].split(',')
const plan={...initialPlan(names),adjust:'Adjustment',scale:'cents' as const,complete:true}
const run=(text:string,p=plan)=>runPivot(parseDelimited(text,'csv'),p,{},text.length)
it('matches manual and language plans, totals, tied causes and negative record drill-down',async()=>{
 const proposed=proposePivot('net spend by Category and Month in cents',names,initialPlan(names))
 expect(proposed).toEqual({...plan,complete:false})
 const result=await run(source)
 expect(result.grand).toBe(70000)
 expect(result.totals).toEqual([30000,40000])
 expect(result.subtotals).toEqual([45000,25000])
 expect(result.change).toEqual({delta:10000,percent:'33.33%',contributions:[{group:'Hotel',delta:5000},{group:'Rail',delta:5000}]})
 expect(cellAt(result,'Hotel','2026-02')).toEqual({value:25000,rows:[3,4]})
 expect((await run(source,{...plan,complete:false})).change).toBeUndefined()
})
it('compares explicitly, by named columns after reordering and never mutates the prior result',async()=>{
 const before=snapshotPivot(await run(source),'Month end')
 const revised=source.replace('0005,2026-02,Hotel,0,-2500','0006,2026-02,Rail,0,-1000').split('\n').map(s=>s.split(',').reverse().join(',')).join('\n')
 const after=await run(revised)
 expect(after.grand).toBe(71500)
 expect(comparePivot(before,after)[1]).toEqual({period:'2026-02',old:40000,next:41500,delta:1500})
 expect(()=>comparePivot(before,{...after,unit:'EUR'})).toThrow()
 expect(before.grand).toBe(70000)
})
for(const [from,to] of [['0002','0001'],['USD','EUR'],['10000',''],['10000','1e3'],['10000','0.005'],['2026-01','2026-02-30'],['2026-01','2026-03-31T23:30-05:00']]){
 it('refuses '+from+' changed to '+to,async()=>{await expect(run(source.replace(from,to))).rejects.toThrow()})
}
it('honours limits, cancellation, blanks and zero denominator',async()=>{
 expect(pivotLimit(99000,13,100)).toBeTruthy()
 expect(pivotLimit(250000,2,100)).toBeTruthy()
 expect(()=>proposePivot('select * from table',names,plan)).toThrow()
 await expect(runPivot(parseDelimited(source,'csv'),plan,{},source.length,()=>false)).rejects.toThrow('cancelled')
 const r=await run(source.replace('10000','-20000'))
 expect(r.change?.percent).toBe('unavailable')
 expect(cellAt(await run(source.replace('Rail','Taxi')),'Taxi','2026-02')).toBeUndefined()
})
it('rejects ambiguous field joins, identifiers as measures, and duplicated headers',async()=>{
 expect(()=>proposePivot('sum Gross by Rail and Hotel and Month in cents',names,plan)).toThrow()
 const table=parseDelimited(source,'csv')
 table.header[2].value='MONTH'
 await expect(runPivot(table,plan,{},source.length)).rejects.toThrow('Duplicate')
 await expect(run(source,{...plan,id:'Gross',measure:'Receipt ID'})).rejects.toThrow('Identifiers')
})
it('computes nonadditive totals from source records rather than adding subtotals',async()=>{
 for(const [op,value] of [['mean',14000],['min',-2500],['max',27500],['count',5]] as const){
    const report=await run(source,{...plan,op})
    expect(report.grand).toBe(value)
 }
 const report=await run(source,{...plan,op:'distinct',measure:'Currency',adjust:''})
 expect(report.grand).toBe(1)
 expect(report.change).toBeUndefined()
})
it('refuses more than 100 groups and checks before any large scan',async()=>{
 const data=names.join(',')+'\n'+Array.from({length:101},(_,i)=>i+',2026-01,Class '+i+',10,0,USD').join('\n')
 await expect(run(data)).rejects.toThrow('Reduce')
 await expect(runPivot({header:[],delimiter:',',rows:Array(250000)},plan,{},1)).rejects.toThrow('smaller')
})
it('drops unused inputs from saved count methods and blocks short rows',async()=>{
 const result=await run(source,{...plan,op:'count'})
 expect(snapshotPivot(result,'Count').recipe).toMatchObject({adjust:'',measure:'',currency:''})
 const table=parseDelimited(source,'csv')
 table.rows[0].pop()
 await expect(runPivot(table,plan,{},source.length)).rejects.toThrow('Row 2')
})
it('retains exact row lineage for 100,000 rows, refunds and cancellation mid-scan',async()=>{
 const records=Array.from({length:100000},(_,i)=>String(i).padStart(6,'0')+','+(i%2?'2026-02':'2026-01')+',Rail,100,'+(i%2?'-1':'0')+',USD')
 const text=names.join(',')+'\n'+records.join('\n')
 const table=parseDelimited(text,'csv')
 let attempts=0
 await expect(runPivot(table,plan,{},text.length,()=>++attempts<3)).rejects.toThrow('cancelled')
 const report=await runPivot(table,plan,{},text.length)
 expect(report.grand).toBe(9950000)
 expect(report.totals).toEqual([5000000,4950000])
 expect(report.change?.percent).toBe('-1.00%')
 expect(cellAt(report,'Rail','2026-02')?.rows.at(-1)).toBe(99999)
},15000)

it('uses validated calendar quarters and years across leap days, quarter boundaries and new year',async()=>{
 const text=names.join(',')+'\n1,2023-12-31,A,105,0,USD\n2,2024-01,A,-1,0,USD\n3,2024-02-29,A,-2,0,USD\n4,2024-04,B,106,0,USD'
 for(const bucket of ['quarter','year'] as const){
   const request=proposePivot('net spend by Category and Month in cents per '+bucket,names,initialPlan(names))
   expect(request).toEqual({...plan,bucket,complete:false})
   const report=await run(text,{...plan,bucket})
   const automatic=await runPivot(parseDelimited(text,'csv'),request,{},text.length)
   expect(automatic.cells).toEqual(report.cells)
   expect(automatic.change).toBeUndefined()
   expect(report.periods).toEqual(bucket==='year'?['2023','2024']:['2023-Q4','2024-Q1','2024-Q2'])
   expect(report.totals).toEqual(bucket==='year'?[105,103]:[105,-3,106])
   expect(cellAt(report,'B',report.periods[0])).toBeUndefined()
   expect(cellAt(report,'A',report.periods[1])?.rows).toEqual([1,2])
   const mean=await run(text,{...plan,bucket,op:'mean'})
   expect(cellAt(mean,'A',report.periods[1])?.value).toBe(-2)
   const revised=text.split('\n').map(line=>line.split(',').reverse().join(',')).join('\n')
   expect(comparePivot(snapshotPivot(report,'Budget'),await run(revised,{...plan,bucket})).every(d=>d.delta===0)).toBe(true)
   await expect(run(text.replace('2024-02-29','2023-02-29'),{...plan,bucket})).rejects.toThrow('Invalid date')
 }
})
it('never silently changes the time basis of a saved pivot',async()=>{
 const monthly=await run(source)
 const quarterly=await run(source,{...plan,bucket:'quarter'})
 const yearly=await run(source,{...plan,bucket:'year'})
 const saved=snapshotPivot(monthly,'Monthly')
 expect(saved.recipe).not.toHaveProperty('bucket')
 expect(comparePivot(saved,monthly)[0].delta).toBe(0)
 expect(()=>comparePivot(saved,quarterly)).toThrow('method')
 expect(()=>comparePivot(snapshotPivot(quarterly,'Quarterly'),yearly)).toThrow('method')
 expect(proposePivot('net spend by Category and Month in cents',names,yearly.plan).bucket).toBe('month')
 expect(()=>proposePivot('net spend by Category and Month in cents per fortnight',names,plan)).toThrow()
})

for(const op of ['count','distinct'] as const)it('compares '+op+' using only the active recipe fields',async()=>{
 const report=await run(source,{...plan,op,bucket:'quarter',operator:'-'})
 const saved=snapshotPivot(report,'Activity')
 expect(comparePivot(saved,report)).toEqual([{period:'2026-Q1',old:report.grand,next:report.grand,delta:0}])
 expect(report.plan).toMatchObject({currency:'Currency',adjust:'Adjustment',operator:'-',scale:'cents'})
 const differentMeasure=await run(source,{...report.plan,measure:'Currency'})
 if(op==='distinct')expect(()=>comparePivot(saved,differentMeasure)).toThrow('method')
 else expect(comparePivot(saved,differentMeasure)[0].delta).toBe(0)
 const changedPeriod=await run(source,{...report.plan,bucket:'month'})
 expect(()=>comparePivot(saved,changedPeriod)).toThrow('method')
})

it('uses the raw adjustment sign before arithmetic and includes skipped rows in every denominator',async()=>{
 const text=[names.join(','),...['-2500','+1000','0','-0'].map((v,i)=>i+',2026-02,Rail,10000,'+v+',USD')].join('\n')
 for(const [when,operator,grand,applied] of [['negative','+',37500,0],['positive','+',41000,1],['negative','-',42500,0],['positive','-',39000,1]] as const){
   const manual={...plan,version:2 as const,operator,when,complete:false}
   const query='sum Gross '+operator+' Adjustment by Category and Month in cents when adjustment is '+when
   expect(proposePivot(query,names,plan)).toEqual(manual)
   const report=await run(text,manual)
   expect(report.grand).toBe(grand)
   expect(report.adjustments?.count).toBe(1)
   expect([...report.adjustments!.applied]).toEqual([0,1,2,3].map(i=>Number(i===applied)))
   expect(report.adjustments!.values[applied]).toBe(grand-30000)
   expect(cellAt(report)!.rows).toEqual([0,1,2,3])
   expect((await run(text,{...manual,op:'mean'})).grand).toBe(grand/4)
   const ordinary=await run(text,proposePivot('net spend by Category and Month in cents',names,manual))
   expect(ordinary.grand).toBe(38500)
   expect(snapshotPivot(ordinary,'Original').recipe).not.toHaveProperty('when')
   expect(()=>comparePivot(snapshotPivot(ordinary,'All'),report)).toThrow('method')
   expect(()=>comparePivot(snapshotPivot(report,'Filtered'),ordinary)).toThrow('method')
 }
})

it('validates skipped adjustments and rejects inconsistent or hidden conditions',async()=>{
 const conditional={...plan,version:2 as const,when:'negative' as const}
 for(const invalid of ['','0.5','bad'])await expect(run(source.replace('10000,0','10000,'+invalid),conditional)).rejects.toThrow('Row 2')
 await expect(run(source.replace('USD','EUR'),conditional)).rejects.toThrow('mixed currency')
 for(const op of ['distinct','count'] as const)await expect(run(source,{...conditional,op})).rejects.toThrow('condition')
 await expect(run(source,{...conditional,adjust:''})).rejects.toThrow('condition')
 await expect(run(source,{...conditional,version:1})).rejects.toThrow('condition')
 expect(()=>proposePivot('sum Gross by Category and Month in cents when adjustment is negative',names,plan)).toThrow('adjustment')
})

it('keeps legacy snapshots totals-only and rejects incompatible comparisons',async()=>{
  const report=await run(source)
  const legacy=snapshotPivot(report,'Old')
  expect(legacy.version).toBe(2)
  expect(legacy).not.toHaveProperty('breakdown')
  expect(compareGroups(legacy,report)).toBeUndefined()
  const saved=snapshotPivot(report,'New','')
  expect(saved).toMatchObject({version:3,chartGroup:''})
  expect(compareGroups(saved,report)).toEqual([])
  expect(()=>snapshotPivot(report,'New','Unknown')).toThrow(/chart group/)
  for(const prior of [legacy,saved]){
    for(const change of [{schema:'different'},{unit:'EUR'},{plan:{...report.plan,op:'mean' as const}}]){
      expect(()=>compareGroups(prior,{...report,...change})).toThrow(/method/)
    }
  }
})

it('exposes offsetting group changes despite flat totals and reordered fields',async()=>{
  const original=await run(source)
  const saved=snapshotPivot(original,'Review','Hotel')
  expect(saved).toMatchObject({version:3,chartGroup:'Hotel'})
  if(saved.version!==3)throw Error('Missing grouped evidence')
  expect(saved.breakdown).toHaveLength(4)
  expect(saved.breakdown[2]).toStrictEqual({period:'2026-02',group:'Hotel',value:25000,count:2})
  const prior=JSON.stringify(saved)
  const reorder=(s:string)=>s.split('\n').map(line=>line.split(',').reverse().join(',')).join('\n')
  expect(compareGroups(saved,await run(reorder(source)))).toEqual([])
  const revised=await run(reorder(source.replace('15000,0','16000,0').replace('30000,-2500','30000,-3500')))
  expect(comparePivot(saved,revised).map(item=>item.delta)).toEqual([0,0])
  expect(compareGroups(saved,revised)).toEqual([
    {period:'2026-02',group:'Hotel',old:25000,next:24000,oldCount:2,nextCount:2,delta:-1000},
    {period:'2026-02',group:'Rail',old:15000,next:16000,oldCount:1,nextCount:1,delta:1000},
  ])
  expect(JSON.stringify(saved)).toBe(prior)
})

it('distinguishes absent cells, explicit zero and count-only changes',async()=>{
  const original=await run(source+'\n0006,2026-01,Rail,0,0,USD\n0007,2026-01,Bus,0,0,USD')
  const revised=await run(source+'\n0008,2026-02,Taxi,0,0,USD')
  const saved=snapshotPivot(original,'Review','Bus')
  expect(compareGroups(saved,revised)).toEqual([
    {period:'2026-01',group:'Bus',old:0,oldCount:1},
    {period:'2026-01',group:'Rail',old:10000,next:10000,oldCount:2,nextCount:1,delta:0},
    {period:'2026-02',group:'Taxi',next:0,nextCount:1},
  ])
})

it('compares recomputed signed means and rejects overflowing group deltas',async()=>{
  const mean={...plan,op:'mean' as const}
  const original=await run(source,mean)
  const revised=await run(source+'\n0006,2026-02,Hotel,0,-2501,USD',mean)
  expect(compareGroups(snapshotPivot(original,'Average',''),revised)).toEqual([
    {period:'2026-02',group:'Hotel',old:12500,next:7500,oldCount:2,nextCount:3,delta:-5000},
  ])
  // Six legal 12-digit amounts per group. Both reports sum to zero, but the
  // swing in a single group exceeds the allowed minor-unit magnitude.
  const large=(sign:number)=>[names.join(','),...Array.from({length:12},(_,i)=>
    [i+1,'2026-02',i<6?'A':'B',sign*(i<6?1:-1)*900000000000,0,'USD'].join(','))].join('\n')
  const units={...plan,scale:'units' as const}
  const before=snapshotPivot(await run(large(1),units),'Large','')
  const after=await run(large(-1),units)
  expect(()=>compareGroups(before,after)).toThrow(/exact amount range/)
})

it('reviews renamed fields before comparing period and grouped baselines without altering the originals',async()=>{
 const conditional=proposePivot('net spend by Category and Month in cents when adjustment is negative',names,plan)
 const report=await runPivot(parseDelimited(source,'csv'),conditional,{},source.length)
 const text=source.replace('Adjustment','Refund').replace('Category','Kind').replace('10000','11000')
   .split('\n').map(line=>line.split(',').reverse().join(',')).join('\n')
 const table=parseDelimited(text,'csv'),schema=pivotSchema(table,{})
 for(const chart of [undefined,'Hotel']){
  const before=snapshotPivot(report,'Monthly',chart),original=structuredClone(before)
  expect(pivotRenames(before,schema)).toEqual({missing:[{name:'Adjustment',type:'auto'},{name:'Category',type:'auto'}],added:['Kind','Refund']})
  const mapped=remapPivot(before,schema,{Adjustment:'Refund',Category:'Kind'})
  expect(mapped.recipe).toEqual({...before.recipe,adjust:'Refund',group:'Kind'})
  const after=await runPivot(table,mapped.recipe,{},text.length)
  expect(comparePivot(mapped,after)[0].delta).toBe(1000)
  if(chart)expect(compareGroups(mapped,after)).toMatchObject([{group:'Rail',period:'2026-01',old:10000,next:11000}])
  else expect(compareGroups(mapped,after)).toBeUndefined()
  const euros=await runPivot(parseDelimited(text.replaceAll('USD','EUR'),'csv'),mapped.recipe,{},text.length)
  expect(()=>comparePivot(mapped,euros)).toThrow(/currency/)
  expect(()=>comparePivot(before,after)).toThrow()
  expect(before).toEqual(original)
 }
})
it('refuses ambiguous, incomplete, inherited, reused and type-changing pivot matches',async()=>{
 const before=snapshotPivot(await run(source),'Month end')
 const current=before.schema.replace('Gross','Price').replace('Adjustment','Refund')
 const valid={Gross:'Price',Adjustment:'Refund'}
 for(const choices of [{},{Gross:'Price'},{...valid,Month:'Month'},{...valid,Gross:'Refund'},
   {...valid,Gross:'Currency'},Object.assign(Object.create({Gross:'Price'}),{Adjustment:'Refund'})])
   expect(()=>remapPivot(before,current,choices)).toThrow()
 for(const schema of ['{','null','[["X","boolean"]]','[["Gross","auto"]]',current.replace('Price',' month '),
   current.replace('Price',' '),current.replace('auto','number'),current.replace('Month","auto','Month","date')])
   expect(()=>pivotRenames(before,schema)).toThrow()
 const typed={...before,schema:before.schema.replace('Gross","auto','Gross","number')}
 const typedCurrent=current.replace('Price","auto','Price","number')
 expect(()=>remapPivot(typed,typedCurrent,{Gross:'Refund',Adjustment:'Price'})).toThrow(/same type/)
 expect(remapPivot(typed,typedCurrent,valid).recipe.measure).toBe('Price')
})

it('keeps packed rows lazy while scanning and preserves the viewport cache',async()=>{
 const text=names.join(',')+'\n'+Array.from({length:6000},(_,i)=>i+',2026-01,"Air, Rail",100,0,USD').join('\n')
 const table=(await unpackTable(text,packSource(text,'csv')))!
 const first=table.rows[0]
 const cached=()=>Object.getOwnPropertyDescriptor(table.rows,'5999')?.value
 expect(cached()).toBeUndefined()
 const result=await runPivot(table,plan,{},text.length)
 expect(cellAt(result,'Air, Rail','2026-01')?.value).toBe(600000)
 expect(cached()).toBeUndefined()
 expect(table.rows[0]).toBe(first)
 expect(table.rows[5999][0].value).toBe('5999')
 expect(cached()).toBe(table.rows[5999])
})

it('uses only the 60 reviewed trips and snapshots their order before yielding',async()=>{
 const text=[names.join(','),'EM,2026-01,Emergency,999999,0,EUR',
   ...Array.from({length:60},(_,i)=>'R'+i+',2026-01,Routine,3087,0,USD')].join('\n')
 const table=parseDelimited(text,'csv')
 const selected=Array.from({length:60},(_,i)=>60-i)
 const pending=runPivot(table,plan,{},text.length,undefined,selected)
 selected[0]=0
 const result=await pending
 expect(result.scoped).toBe(true)
 expect(result.count).toBe(60)
 expect(result.grand).toBe(185220)
 expect(result.groups).toEqual(['Routine'])
 expect(cellAt(result,'Routine','2026-01')?.rows).toEqual(Array.from({length:60},(_,i)=>60-i))
 await expect(runPivot(table,plan,{},text.length,undefined,selected)).rejects.toThrow(/mixed currency at row 61\./)
})

it('keeps source indexes for scoped conditional results and refuses positional persistence',async()=>{
 const table=parseDelimited(source,'csv')
 const conditional=proposePivot('net spend by Category and Month in cents when adjustment is negative',names,initialPlan(names))
 const subset=await runPivot(table,conditional,{},source.length,undefined,[4,3])
 expect(subset.grand).toBe(25000)
 expect(subset.adjustments?.values[4]).toBe(-2500)
 expect(subset.adjustments?.applied[3]).toBe(1)
 expect(subset.signs).toEqual({positive:[3],negative:[4],zero:[]})
 expect(cellAt(subset,'Hotel','2026-02')?.rows).toEqual([4,3])
 const full=await run(source,conditional)
 const all=await runPivot(table,conditional,{},source.length,undefined,[0,1,2,3,4])
 for(const result of [all,subset]){
   expect(()=>snapshotPivot(result,'Filtered')).toThrow('full-table')
   expect(()=>snapshotPivot(result,'Filtered','Hotel')).toThrow('full-table')
   for(const baseline of [snapshotPivot(full,'Full'),snapshotPivot(full,'Full','Hotel')]){
     expect(()=>compareGroups(baseline,result)).toThrow('full-table')
     expect(()=>comparePivot(baseline,result)).toThrow('full-table')
   }
 }
})

it('rejects invalid scoped rows and duplicate normalized IDs within the chosen records',async()=>{
 const table=parseDelimited(source.replace('0005',' 0004 '),'csv')
 const scoped=(indexes:number[])=>runPivot(table,plan,{},source.length,undefined,indexes)
 for(const indexes of [[],[0,1,2,3,4,0],[-1],[5],[NaN],[1.5],[3,3],Array<number>(1)])
   await expect(scoped(indexes)).rejects.toThrow(/matching records|source row/)
 await expect(scoped([3,4])).rejects.toThrow(/duplicate record ID at row 6/)
 expect((await scoped([4])).grand).toBe(-2500)
 await expect(runPivot({...table,rows:Array(100001)},plan,{},source.length,undefined,[4])).rejects.toThrow('smaller')
})

it('observes cancellation by scan position even when the subset omits all yield boundary rows',async()=>{
 const text=names.join(',')+'\n'+Array.from({length:2052},(_,i)=>i+',2026-01,Train,200,0,USD').join('\n')
 const indexes=Array.from({length:2052},(_,i)=>i).filter(i=>i%2048!==0)
 let checks=0
 await expect(runPivot(parseDelimited(text,'csv'),plan,{},text.length,()=>++checks<2,indexes)).rejects.toThrow('cancelled')
 expect(checks).toBe(2)
})

it('uses one signed chart scale, retaining real zero rows and missing groups separately',async()=>{
 const text=names.join(',')+'\n1,2026-01,A,-100,0,USD\n2,2026-01,B,300,0,USD\n3,2026-01,C,0,0,USD\n4,2026-02,D,-200,0,USD'
 const report=await run(text)
 const mixed=pivotChart(report,'group','2026-01')
 expect(mixed.zero).toBe(25)
 expect(mixed.count).toBe(3)
 expect(mixed.rows.map(row=>[row.label,row.left,row.width,row.value,row.count])).toEqual([
   ['A',0,25,-100,1],['B',25,75,300,1],['C',25,0,0,1],['D',25,0,undefined,0],
 ])
 for(const [group,zero,width] of [['A',100,100],['B',0,100],['C',50,0]] as const){
   const chart=pivotChart(report,'period',group)
   expect(chart.zero).toBe(zero)
   expect(chart.rows[0].width).toBe(width)
   expect(chart.rows[1].width).toBe(0)
   expect(chart.rows[1].value).toBeUndefined()
 }
 expect(()=>pivotChart(report,'period','Gone')).toThrow('current result')
 expect(()=>pivotChart(report,'group','2027-01')).toThrow('current result')
})

it('charts each actual cell and its drill count across both axes, including nonadditive totals',async()=>{
 for(const op of ['sum','mean','distinct'] as const){
   const report=await run(source,op==='distinct'?{...plan,op,measure:'Currency',adjust:''}:{...plan,op})
   for(const by of ['period','group'] as const){
     const periods=by==='period'
     for(const filter of ['',...(periods?report.groups:report.periods)]){
       const chart=pivotChart(report,by,filter)
       expect(chart.rows.map(row=>row.label)).toEqual(periods?report.periods:report.groups)
       expect(chart.count).toBe(chart.rows.reduce((n,row)=>n+row.count,0))
       for(const row of chart.rows){
         const group=periods?filter:row.label,period=periods?row.label:filter
         const cell=cellAt(report,group,period)!
         expect(row).toMatchObject({group,period,value:cell.value,count:cell.rows.length})
       }
     }
   }
   if(op==='mean')expect(pivotChart(report,'group','').rows.find(r=>r.label==='Hotel')?.value).toBe(15000)
   if(op==='distinct')expect(pivotChart(report,'period','').rows.map(r=>r.value)).toEqual([1,1])
 }
})

it('includes the hundredth category and refuses a chart over the cap without truncating',async()=>{
 const records=Array.from({length:100},(_,i)=>i+',2026-01,G'+String(i).padStart(2,'0')+',100,0,USD')
 const report=await run([names.join(','),...records].join('\n'))
 const chart=pivotChart(report,'group','')
 expect(chart.rows.length).toBe(100)
 expect(chart.rows[99]).toMatchObject({group:'G99',value:100,count:1})
 expect(()=>pivotChart({...report,groups:[...report.groups,'G100']},'group','')).toThrow('100 bars')
})
