import {it,expect} from 'vitest'
import {aggregateBriefWithPreview} from '../src/data/analysis-brief'
import {groundResponse} from '../src/intelligence'
import {supportedSummary} from '../src/data/aggregate-grounding'

const {brief,preview}=aggregateBriefWithPreview('Net_USD,ID\n720000,A\n313718.45,B','csv',['Net_USD'],undefined,true)
const quote=brief.split('\n').at(-1)!
function supported(answer:string){
  return supportedSummary(groundResponse({answer,evidence:[{quote}]},brief,'ask'),preview)
}
it.each(['Refunds_USD totals 1033718.45.','The total is 1033718.45 per row.','The total is 1033718.45 EUR.','The total is 1033718.45 for each customer.','The total is 2.','The median is 1033718.45.','There are extreme outliers.','The mean is 1033718.45.','Sales rose year over year.','There are 1033718.45 rows.','The total is 1033718.45. There is a clear uptrend.'])('does not endorse %s',answer=>expect(supported(answer)).toBe(false))
it.each(['The total is 1033718.45.','The reviewed total is 1033718.45.','The total is 1033718.45 across 2 records.','The summary cannot establish a trend.','There is not enough information to identify outliers.'])('retains %s',answer=>expect(supported(answer)).toBe(true))
it('checks field bindings, not just numbers present anywhere in the quotes',()=>{
  const data=aggregateBriefWithPreview('Net_USD,Refunds_USD\n10,2\n20,1','csv',['Net_USD','Refunds_USD'])
  const evidence=data.brief.split('\n').slice(-2).map(quote=>({quote}))
  const ok=(answer:string)=>supportedSummary(groundResponse({answer,evidence},data.brief,'ask'),data.preview)
  expect(ok('Net_USD totals 3.')).toBe(false)
  expect(ok('Net_USD totals 30.')).toBe(true)
  expect(ok('The total is 30.')).toBe(false)
})

it.each(['All values are identical.','A few large values dominate.','All customers spent the same amount.','The campaign explains the result.','No rows have refunds.'])('does not attach an unproved second statement to a verified total: %s',addition=>{
  expect(supported('The total is 1033718.45. '+addition)).toBe(false)
})

it('consumes every word after a count or limitation',()=>{
  expect(supported('All 2 records are identical.')).toBe(false)
  expect(supported('There is not enough information to identify outliers, although all values are identical.')).toBe(false)
  expect(supported('There are 2 records.')).toBe(true)
  expect(supported('The total is 1033718.45 USD.')).toBe(true)
  expect(supported('The total is 1033718.45 for 9 records.')).toBe(false)
})
