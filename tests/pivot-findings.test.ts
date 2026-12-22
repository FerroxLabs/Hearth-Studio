import {it,expect} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import {initialPlan,runPivot,snapshotPivot,comparePivot,pivotFindings,comparePeriods,comparisonRows,type PivotPlan} from '../src/data/pivot'

const header='ID,Month,Category,Gross,Adjustment,Currency'
async function run(records:string[],changes:Partial<PivotPlan>={},indexes?:number[]){
  const text=[header,...records].join('\n')
  return runPivot(parseDelimited(text,'csv'),{...initialPlan(header.split(',')),adjust:'Adjustment',scale:'cents',complete:true,...changes},{},text.length,undefined,indexes)
}
const records=[
  '001,2026-01,Rail,10000,0,USD','002,2026-01,Hotel,25000,-5000,USD',
  '003,2026-02,Rail,15000,0,USD','004,2026-02,Hotel,30000,-2500,USD',
  '005,2026-02,Hotel,0,-2500,USD'
]
it('distinguishes a negative adjustment from a negative result and keeps every tied group',async()=>{
  const r=await run(records)
  expect(r.signs).toEqual({positive:[0,1,2,3],negative:[4],zero:[]})
  expect(pivotFindings(r)).toEqual({leaders:['Hotel','Rail'],missing:[],changed:2})
  expect(snapshotPivot(r,'Net')).not.toHaveProperty('signs')
})
it('keeps missing months distinct from zero, and preserves signs on opposite movements',async()=>{
  const r=await run(['1,2026-01,A,1,0,USD','2,2026-02,A,0,0,USD','3,2026-01,B,0,0,USD','4,2026-02,B,1,0,USD','5,2026-02,C,500,0,USD'])
  expect(r.signs?.zero).toEqual([1,2])
  expect(r.change?.contributions).toEqual([{group:'A',delta:-1},{group:'B',delta:1}])
  expect(pivotFindings(r)).toEqual({leaders:['A','B'],missing:[{group:'C',period:'2026-01'}],changed:2})
})
it('reports no false leader for identical totals and refuses to compare unconfirmed periods',async()=>{
  const same=await run(['1,2026-01,A,3,0,USD','2,2026-02,A,3,0,USD'])
  expect(pivotFindings(same)?.leaders).toEqual([])
  expect(pivotFindings(await run(records,{complete:false}))).toBeUndefined()
  expect(pivotFindings(await run(records,{op:'mean'}))).toBeUndefined()
  expect((await run(records,{op:'count'})).signs).toBeUndefined()
})
it('keeps signed row checks derived from the chosen operator and the saved baseline unchanged',async()=>{
  const r=await run(['1,2026-01,A,100,200,USD','2,2026-02,A,0,0,USD'],{operator:'-'})
  expect(r.signs).toEqual({positive:[],negative:[0],zero:[1]})
  const baseline=snapshotPivot(r,'Net')
  const next=await run(['1,2026-01,A,100,0,USD','2,2026-02,A,0,0,USD'],{operator:'-'})
  expect(comparePivot(baseline,next).map(c=>c.delta)).toEqual([200,0])
  expect(baseline.totals).toEqual([-100,0])
})

const multiPeriodRecords=[
  '1,2026-03,A,4,0,USD','2,2026-01,A,1,0,USD','3,2026-02,A,9000,0,USD',
  '4,2026-01,B,3,0,USD','5,2026-03,B,0,0,USD','6,2026-03,C,1,0,USD',
  '7,2026-02,Outlier,99999,0,USD','8,2026-01,D,2,0,USD'
]
it('compares only the named periods and excludes intervening groups and amounts',async()=>{
  const r=await run(multiPeriodRecords,{complete:false})
  expect(comparePeriods(r,'2026-01','2026-03')).toEqual({
    change:{delta:-1,percent:'-16.67%',contributions:[{group:'A',delta:3},{group:'B',delta:-3}]},
    findings:{leaders:['A','B'],missing:[{group:'C',period:'2026-01'},{group:'D',period:'2026-03'}],changed:2},
    groupCount:4,before:6,after:5,beforeCount:3,afterCount:3
  })
  expect(r.change).toBeUndefined()
  expect(r.totals).toEqual([6,108999,5])
  expect(r.grand).toBe(109010)
  expect(comparisonRows(r,'A','2026-01','2026-03')).toEqual([0,1])
  expect(comparisonRows(r,'C','2026-01','2026-03')).toEqual([5])
  expect(comparisonRows(r,'D','2026-01','2026-03')).toEqual([7])
  expect(comparisonRows(r,'Outlier','2026-01','2026-03')).toEqual([])
})
it('keeps legacy confirmed two-period change and findings identical',async()=>{
  const r=await run(records)
  const result=comparePeriods(r,'2026-01','2026-02')
  expect(result.change).toEqual(r.change)
  expect(result.findings).toEqual(pivotFindings(r))
  expect(result).toMatchObject({before:30000,after:40000,beforeCount:2,afterCount:3,groupCount:2})
  expect(result.change.percent).toBe('33.33%')
})
it('reports signed deltas with unavailable percentages for zero or negative denominators',async()=>{
  for(const before of [0,-3]){
    const r=await run([`1,2026-01,A,${before},0,USD`,'2,2026-02,A,999,0,USD','3,2026-03,A,-5,0,USD'])
    expect(comparePeriods(r,'2026-01','2026-03')).toMatchObject({before,after:-5,change:{delta:-5-before,percent:'unavailable'}})
  }
})
it('rejects absent or unordered periods and nonadditive operations',async()=>{
  const r=await run(multiPeriodRecords)
  for(const [earlier,later] of [['2026-03','2026-01'],['2026-01','2026-01'],['2026-01','2026-04'],['','2026-03']]){
    expect(()=>comparePeriods(r,earlier,later)).toThrow('Choose an earlier and a later period')
    expect(()=>comparisonRows(r,'A',earlier,later)).toThrow('Choose an earlier and a later period')
  }
  expect(()=>comparisonRows(r,'','2026-01','2026-03')).toThrow('Choose a group')
  for(const op of ['mean','min','max','distinct'] as const){
    const next=await run(multiPeriodRecords,{op})
    expect(()=>comparePeriods(next,'2026-01','2026-03')).toThrow('Choose sum or count')
  }
})
it('compares observed quarter and year buckets using exact count denominators',async()=>{
  const rows=['1,2024-03-01,A,1,0,USD','2,2025-05,B,1,0,USD','3,2026-09,A,1,0,USD','4,2026-07,A,1,0,USD']
  for(const bucket of ['quarter','year'] as const){
    const r=await run(rows,{bucket,op:'count'})
    const [earlier,,later]=r.periods
    expect([earlier,later]).toEqual(bucket==='quarter'?['2024-Q1','2026-Q3']:['2024','2026'])
    expect(comparePeriods(r,earlier,later)).toEqual({
      change:{delta:1,percent:'100.00%',contributions:[{group:'A',delta:1}]},
      findings:{leaders:['A'],missing:[],changed:1},groupCount:1,before:1,after:2,beforeCount:1,afterCount:2
    })
    expect(comparisonRows(r,'A',earlier,later)).toEqual([0,2,3])
  }
})
it('keeps comparison denominators and rows within the active scoped original indexes',async()=>{
  const indexes=[7,6,5,3,2,1]
  const r=await run(multiPeriodRecords,{},indexes)
  expect(r.scoped).toBe(true)
  expect(comparePeriods(r,'2026-01','2026-03')).toEqual({
    change:{delta:-5,percent:'-83.33%',contributions:[]},
    findings:{leaders:[],missing:[{group:'A',period:'2026-03'},{group:'B',period:'2026-03'},{group:'C',period:'2026-01'},{group:'D',period:'2026-03'}],changed:0},
    groupCount:4,before:6,after:1,beforeCount:3,afterCount:1
  })
  expect(comparisonRows(r,'A','2026-01','2026-03')).toEqual([1])
  const ordered=await run(multiPeriodRecords,{},[7,6,5,3,2,1,0])
  expect(comparisonRows(ordered,'A','2026-01','2026-03')).toEqual([1,0])
})
