import {expect,it} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import {initialPlan,proposePivot,runPivot,snapshotPivot,snapshotRatePivot,reviewedRange} from '../src/data/pivot'
import {pivotSteps} from '../src/data/pivot-steps'

const source='Receipt ID,Month,Category,Gross,Adjustment,Currency\n0001,2026-01,Rail,10000,-500,USD\n0002,2026-02,Hotel,20000,1000,USD'
const names=source.split('\n')[0].split(',')
const plan=initialPlan(names)
const run=(query:string)=>runPivot(parseDelimited(source,'csv'),proposePivot(query,names,plan),{0:'text',3:'number'},source.length)

it('describes the saved field roles, conditional arithmetic, scale, bucket and comparison in order',async()=>{
  const baseline=snapshotPivot(await run('sum Gross - Adjustment by Category and Month in cents per quarter when adjustment is negative'),'Net','Rail')
  const steps=pivotSteps(baseline)
  expect(steps).toHaveLength(6)
  expect(steps[0]).toContain('All current rows. Saved coverage is 2 rows. Record ID is Receipt ID (text)')
  expect(steps[1]).toContain('Gross (number) - Adjustment (auto) only when the raw adjustment is negative. Otherwise keep the measure')
  expect(steps[1]).toContain('Validate both amounts')
  expect(steps[2]).toContain('Integer cents')
  expect(steps[2]).toContain('Currency (auto) must contain one currency matching saved USD')
  expect(steps[2]).toContain('Check that the current file uses the saved scale')
  expect(steps[3]).toContain('Category (auto) and calendar quarter of Month (auto)')
  expect(steps[4]).toContain('Sum the row amounts')
  expect(steps[4]).toContain('operation sum, version 2')
  expect(steps[5]).toContain('period totals and group values and row counts')
  expect(steps[5]).toContain('baseline version 3')
  expect(steps[5]).toContain('Comparisons use aggregates')
  expect(steps[5]).toContain('Chart · Rail')
})

it('describes unconditional adjustment, decimal conversion, and annual buckets',async()=>{
  const steps=pivotSteps(snapshotPivot(await run('sum Gross + Adjustment by Category and Month in units per year'),'Annual'))
  expect(steps[1]).toContain('Gross (number) + Adjustment (auto) for every row')
  expect(steps[2]).toContain('Decimal units')
  expect(steps[2]).toContain('minor units × 100')
  expect(steps[3]).toContain('calendar year')
  expect(steps[4]).toContain('version 1')
  expect(steps[5]).toContain('period totals only')
})

for(const [operation,aggregation] of [['mean','Mean of row amounts'],['min','Minimum row amount'],['max','Maximum row amount']] as const){
  it(`describes ${operation} without additive aggregation`,async()=>{
    const steps=pivotSteps(snapshotPivot(await run(`${operation} Gross by Category and Month in cents`),'Amounts'))
    expect(steps[1]).toBe('Use Gross (number) as the row amount.')
    expect(steps[4]).toContain(aggregation)
    expect(steps[5]).toContain('period totals only')
  })
}

it('describes count and distinct without unused measure, currency or scale fields',async()=>{
  const count=pivotSteps(snapshotPivot(await run('count rows by Category and Month in cents'),'Count'))
  const distinct=pivotSteps(snapshotPivot(await run('distinct Adjustment by Category and Month in cents'),'Distinct'))
  expect(count[1]).toBe('Use each included row as one record.')
  expect(count[3]).toContain('Count rows')
  expect(count.join(' ')).not.toMatch(/Gross|Adjustment|Currency|Input scale/)
  expect(distinct[1]).toContain('distinct values of Adjustment (auto)')
  expect(distinct[1]).toContain('Stop if a value is blank')
  expect(distinct[3]).toContain('Count distinct values')
  expect(distinct.join(' ')).not.toMatch(/Gross|Currency|Input scale/)
})

it('uses the weighted rate formula, saved denominator, currency and component comparison',async()=>{
  const report=await run('rate Adjustment / Gross by Category and Month in cents')
  const steps=pivotSteps(snapshotRatePivot(report,'Rate',''))
  expect(steps[1]).toContain('numerator Adjustment (auto) and denominator Gross (number)')
  expect(steps[1]).toContain('Every denominator must be positive')
  expect(steps[2]).toContain('matching saved USD')
  expect(steps[4]).toContain('sum numerator ÷ sum denominator × 100')
  expect(steps[4]).toContain('operation rate, version 3')
  expect(steps[5]).toContain('period and group rates, component totals and row counts')
  expect(pivotSteps(snapshotRatePivot(report,'Rate'))[5]).toContain('period rates, component totals and row counts')
})

it('distinguishes repeated filters and fixed IDs from full table scope',async()=>{
  const report=await runPivot(parseDelimited(source,'csv'),proposePivot('sum Gross by Category and Month in cents',names,plan),{0:'text',3:'number'},source.length,()=>true,[0])
  const baseline=reviewedRange(report,[0]).snapshot('Range')
  const filter=pivotSteps(baseline,{kind:'filter',term:'Rail',rule:{column:'Gross',type:'number',op:'gt',value:'500'}},2)
  expect(filter[0]).toContain('any field contains “Rail” (ignoring case) and Gross (number) > “500”')
  expect(filter[0]).toContain('Include new matching rows and drop rows that no longer match')
  expect(filter[0]).toContain('Saved coverage is 1 of 2 rows')
  const blank=pivotSteps(baseline,{kind:'filter',term:'',rule:{column:'Adjustment',type:'text',op:'blank',value:''}},2)
  expect(blank[0]).toContain('Adjustment (text) is blank')
  const ids=pivotSteps(baseline,{kind:'ids',ids:['0001']},2)
  expect(ids[0]).toContain('Only the 1 exact saved IDs. Stop if an ID is missing or changed')
  expect(ids[0]).toContain('Saved coverage is 1 of 2 rows')
})

it('fails visibly for opaque or invalid saved schema without inventing types',async()=>{
  const baseline=snapshotPivot(await run('sum Gross by Category and Month in cents'),'Amounts')
  for(const schema of ['fields','{}','[["Gross","auto"]]','[["Gross","invented"]]']){
    expect(pivotSteps({...baseline,schema})).toEqual(['Saved field types could not be verified. Restore the original saved schema before rechecking.'])
  }
})
