import {expect,it} from 'vitest'
import {mismatchedAmount} from '../src/amount-check'

it('checks money assignments against named labels and explicit payments',()=>{
  const labels='Vendor A: $40. Vendor B: $90.'
  expect(mismatchedAmount('Vendor A costs $90.',labels)).toBe(true)
  expect(mismatchedAmount('Vendor A costs $40.',labels)).toBe(false)
  expect(mismatchedAmount('Vendor A costs $90 and Vendor B costs $40.',labels)).toBe(true)
  expect(mismatchedAmount('Maya paid $10, and Leo paid $20.','Maya paid $20. Leo paid $10.')).toBe(true)
  expect(mismatchedAmount('Maya paid $20 and Leo paid $10.','Maya paid $20. Leo paid $10.')).toBe(false)
})

it('preserves the named amount sign, currency and decimal value',()=>{
  const source='Maya: -$1,200.50; Leo: $1,200.50; Jon: €40.'
  expect(mismatchedAmount('Maya paid $1200.50.',source)).toBe(true)
  expect(mismatchedAmount('Maya paid $-1200.500.',source)).toBe(false)
  expect(mismatchedAmount('Maya paid $40.',source)).toBe(false)
  expect(mismatchedAmount('Maya paid €40.',source)).toBe(false)
})

it('abstains when chronology, amounts, subjects or the relationship are ambiguous',()=>{
  expect(mismatchedAmount('Vendor A costs $90.','Vendor A: $40. Vendor B: $90. Vendor A: $90.')).toBe(false)
  expect(mismatchedAmount('Vendor A costs $90.','Vendor A: $40 last year. Vendor B: $90.')).toBe(false)
  expect(mismatchedAmount('Vendor A costs $90.','Vendor A: $40. Vendor B: $90. Vendor A now costs $90.')).toBe(false)
  expect(mismatchedAmount('Vendor A and Vendor B cost $90.','Vendor A: $40. Vendor B: $90.')).toBe(false)
  expect(mismatchedAmount('Maya paid $10.','Maya spent $20. Leo paid $10.')).toBe(false)
  expect(mismatchedAmount('Maya received $10.','Maya paid $20. Leo paid $10.')).toBe(false)
  expect(mismatchedAmount('Maya paid $10.','Were the payments Maya: $20 and Leo: $10?')).toBe(false)
  expect(mismatchedAmount('Maya paid $10?','Maya paid $20. Leo paid $10.')).toBe(false)
  expect(mismatchedAmount('Unknown Vendor costs $90.','Vendor A: $40. Vendor B: $90.')).toBe(false)
})

it('withholds an answer or rewrite that swaps two explicitly named prices',async()=>{
  const {groundResponse}=await import('../src/intelligence')
  const source='Vendor A: $40. Vendor B: $90.'
  const evidence=[{quote:'Vendor B: $90.'}]
  for(const response of [{answer:'Vendor A costs $90.'},{answer:'Here is the price.',rewrite:'Vendor A costs $90.'}]){
    expect(groundResponse({...response,evidence},source,'ask')).toMatchObject({
      withheld:true,unsupported:true,rewrite:undefined,citations:[],
    })
  }
  expect(groundResponse({answer:'Vendor B costs $90.',evidence},source,'ask').unsupported).toBe(false)
})
