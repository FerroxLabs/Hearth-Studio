import {it,expect} from 'vitest'
import {initialPlan,preparePivotQuery,proposePivot,validatePivotPair} from '../src/data/pivot'

const names=['Receipt ID','Month','Category','Gross','Adjustment','Currency']
const base={...initialPlan(names),complete:true}
const ordinary='sum Gross by Category and Month in cents'

it('keeps ordinary queries and prepared plans identical apart from the transient pair',()=>{
  expect(preparePivotQuery(ordinary,names,base)).toEqual({plan:proposePivot(ordinary,names,base)})
  const prepared=preparePivotQuery(ordinary+' compare 2026-01 to 2026-03',names,base)
  expect(prepared).toEqual({plan:proposePivot(ordinary,names,base),pair:{earlier:'2026-01',later:'2026-03'}})
  expect(prepared.plan.complete).toBe(false)
  expect(base.complete).toBe(true)
})
it('accepts net with a condition, quarters and years, and count',()=>{
  const conditional='net spend by Category and Month in cents per quarter when adjustment is negative'
  expect(preparePivotQuery(conditional+' COMPARE 2026-q1 TO 2026-Q3',names,base)).toEqual({
    plan:proposePivot(conditional,names,base),pair:{earlier:'2026-Q1',later:'2026-Q3'}
  })
  const count='count rows by Category and Month in units per year'
  expect(preparePivotQuery(count+' compare 2025 to 2026',names,base)).toEqual({
    plan:proposePivot(count,names,base),pair:{earlier:'2025',later:'2026'}
  })
})
it('preserves legitimate field names containing comparison words',()=>{
  const extended=[...names,'Compare results','Compare 2026-01 to 2026-03','Month in cents compare 2025-01 to 2025-03']
  const query='sum Compare 2026-01 to 2026-03 by Compare results and Month in cents'
  expect(preparePivotQuery(query,extended,base)).toEqual({plan:proposePivot(query,extended,base)})
  expect(preparePivotQuery(query+' compare 2026-01 to 2026-03',extended,base)).toEqual({
    plan:proposePivot(query,extended,base),pair:{earlier:'2026-01',later:'2026-03'}
  })
  const dateQuery='sum Gross by Category and Month in cents compare 2025-01 to 2025-03 in cents'
  expect(preparePivotQuery(dateQuery+' compare 2026-01 to 2026-03',extended,base)).toEqual({
    plan:proposePivot(dateQuery,extended,base),pair:{earlier:'2026-01',later:'2026-03'}
  })
})
it('requires a strict chronological pair matching the requested calendar bucket',()=>{
  for(const suffix of ['compare','compare 2026-01','compare 2026-01 and 2026-03','compare 2026-01 to 2026-13',
    'compare 2026-00 to 2026-02','compare 2026-01 to 2026-Q2','compare 2026-01-01 to 2026-03-01',
    'compare 2026-01 to 2026-03 extra','compare 2026-01 to 2026-03 compare 2026-02 to 2026-03']){
    expect(()=>preparePivotQuery(ordinary+' '+suffix,names,base)).toThrow('Use “compare')
  }
  for(const suffix of ['compare 2026-03 to 2026-01','compare 2026-01 to 2026-01']){
    expect(()=>preparePivotQuery(ordinary+' '+suffix,names,base)).toThrow('chronological order')
  }
  expect(()=>preparePivotQuery(ordinary+' per quarter compare 2026-Q1 to 2026-Q5',names,base)).toThrow('Use “compare')
  expect(()=>preparePivotQuery(ordinary+' per year compare 2026-01 to 2026-03',names,base)).toThrow('Use “compare')
  expect(()=>preparePivotQuery(ordinary+' compare 2026-01 to 2026-03'+' '.repeat(320),names,base)).toThrow('320 characters')
})
it('refuses named comparison with every unsupported operation while keeping ordinary plans',()=>{
  for(const measure of ['mean Gross','distinct Gross','min Gross','max Gross','rate Adjustment / Gross']){
    const query=measure+' by Category and Month in cents'
    expect(preparePivotQuery(query,names,base)).toEqual({plan:proposePivot(query,names,base)})
    expect(()=>preparePivotQuery(query+' compare 2026-01 to 2026-03',names,base)).toThrow('Choose sum, net or count')
  }
  expect(()=>preparePivotQuery('sum Unknown by Category and Month in cents compare 2026-01 to 2026-03',names,base)).toThrow()
})
it('requires the exact observed pair and refuses missing or reordered pairs',()=>{
  const pair={earlier:'2026-01',later:'2026-03'}
  expect(()=>validatePivotPair(pair,['2026-01','2026-02','2026-03'])).not.toThrow()
  expect(()=>validatePivotPair(pair,['2026-01','2026-02'])).toThrow('named comparison periods')
  expect(()=>validatePivotPair(pair,['2026-02','2026-03'])).toThrow('named comparison periods')
  expect(()=>validatePivotPair({earlier:pair.later,later:pair.earlier},['2026-01','2026-03'])).toThrow('chronological order')
})
