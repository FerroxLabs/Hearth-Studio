import {expect,it} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import {baseline,blocked,check,forget,retain,reviewRenames,replayMethod,saveMethod,type CheckInput} from '../src/pilot/scalar-check'

function input(text:string,tabKey={},revision=0):CheckInput{
  return {tabKey,text,table:parseDelimited(text,'csv'),path:'/Trip.csv',kind:'csv',revision,restricted:false,overrides:{}}
}
const source='Item,Amount,Currency\nBoat,480,USD\nFuel,120,USD\nFood,108,USD\nFood,36,USD\nBooking,96,USD'
const sum={op:'sum',column:'Amount',divisor:4,groupBy:'Item'} as const

it('previews a same-file refresh then replaces the baseline only on user action',()=>{
  const before=input(source)
  const prior=check(before,sum)
  expect(prior.result.value).toBe(210)
  expect(prior.result.groups.find(item=>item.label==='Food')?.value).toBe(36)
  expect(baseline(before)).toBeUndefined()
  retain(before,prior)
  const next=input(source.replace('120','180'),before.tabKey,1)
  const preview=check(next)
  expect(preview.result.delta).toMatchObject({baseline:210,value:15})
  expect(baseline(next)?.value).toBe(210)
  expect(retain(next,preview).value).toBe(225)
  expect(baseline(next)?.delta).toBeUndefined()
  forget(next.tabKey)
  expect(baseline(next)).toBeUndefined()
  expect(()=>check(next)).toThrow()
})

it('does not leak across identities, path changes, type changes or filtered scopes',()=>{
  const before=input(source)
  const prior=check(before,sum)
  retain(before,prior)
  for(const other of [input(source),{...before,path:'/Next.csv'},{...before,kind:'tsv'}]){
    expect(baseline(other)).toBeUndefined()
    expect(()=>retain(other,prior)).toThrow()
  }
  for(const other of [{...before,restricted:true},{...before,tabKey:undefined},{...before,path:null}]){
    expect(blocked(other)).toBeTruthy()
    expect(()=>check(other,sum)).toThrow()
    expect(()=>retain(other,prior)).toThrow()
  }
  expect(()=>check({...before,overrides:{1:'text'}},sum)).toThrow(/numeric/)
  expect(()=>check({...before,overrides:{1:'number'},revision:1})).toThrow(/types changed/)
  expect(()=>retain({...before,revision:1},prior)).toThrow(/source changed/)
  expect(()=>check(before,{op:'count',scope:{filter:'Boat'}})).toThrow(/full-table/)
  expect(baseline(before)?.value).toBe(210)
})

it('refuses incompatible refreshes and excessive scope without storing source data',()=>{
  const before=input(source)
  retain(before,check(before,{op:'sum',column:'Amount'}))
  expect(()=>check(input(source.replace('120,USD','120,EUR'),before.tabKey,1))).toThrow(/units/)
  expect(()=>check(input(source.replace('Item','Other'),before.tabKey,1))).toThrow(/Baseline/)
  expect(JSON.stringify(baseline(before))).not.toContain('Booking')
  expect(blocked({...before,table:{...before.table,rows:Array(100001)}})).toMatch(/100,000/)
  expect(check(before,{op:'count'}).result.value).toBe(5)
})

it('rechecks all 100,000 records by field name and keeps the last accepted value after a currency error',()=>{
  const initial=input('Item,Amount,Currency\n'+'Boat,4,USD\nFuel,8,USD\n'.repeat(50000))
  const result=retain(initial,check(initial,sum))
  expect(result.value).toBe(150000)
  const reordered='Currency,Item,Amount\n'+'USD,Boat,4\nUSD,Fuel,8\n'.repeat(49999)+'USD,Boat,4\nUSD,Fuel,28'
  const update=input(reordered,initial.tabKey,1)
  const preview=check(update)
  expect(preview.result.value).toBe(150005)
  expect(preview.result.delta?.value).toBe(5)
  expect(preview.result.groups.map(g=>[g.label,g.value])).toEqual([['Boat',50000],['Fuel',100005]])
  expect(baseline(initial)?.value).toBe(150000)
  retain(update,preview)
  const bad=input(reordered.replace('USD,Fuel,28','EUR,Fuel,28'),initial.tabKey,2)
  expect(()=>check(bad)).toThrow(/units/)
  expect(baseline(update)?.value).toBe(150005)
},15000)

function methodFixture(){
  const old={...input(source),token:'old'}
  const method=saveMethod(old,check(old,sum),'Four travellers')
  const revised=(text:string)=>({...input(text,old.tabKey,1),token:'new'})
  return {method,revised}
}

it('reviews amount and group renames explicitly and preserves the baseline until replacement',()=>{
  const {method,revised}=methodFixture()
  const current=revised('Currency,Fare,Service\nUSD,960,Boat\nUSD,-60,Refund')
  const review=reviewRenames(current,method)!
  expect(review.missing).toEqual([['Amount','auto'],['Item','auto']])
  expect(()=>replayMethod(current,method)).toThrow(/names/)
  for(const names of [['Fare','Fare'],['Fare','Currency'],['Fare',''],['Service','Fare'],['Fare']])
    expect(()=>review.run(current,names)).toThrow()
  const preview=review.run(current,['Fare','Service'])
  expect(preview.result.groups.map(g=>g.value)).toEqual([240,-15])
  expect(preview.result.delta).toMatchObject({value:15,baseline:210})
  expect(method.plan).toEqual(sum)
  expect(method.value).toBe(210)
  const saved=saveMethod(current,preview,method.name)
  expect(saved.plan).toEqual({...sum,column:'Fare',groupBy:'Service'})
  const reorder=revised('Service,Currency,Fare\nBoat,USD,960\nRefund,USD,-60')
  expect(reviewRenames(reorder,saved)).toBeUndefined()
  expect(replayMethod(reorder,saved).result.delta?.value).toBe(0)
})

it('refuses stale mapping, retyping, unit changes, metadata changes and identifier operands',()=>{
  const {method,revised}=methodFixture()
  const text=source.replace('Amount','Fare')
  const current=revised(text)
  const review=reviewRenames(current,method)!
  const preview=review.run(current,['Fare'])
  for (const changed of [{restricted:true},{tabKey:{}},{path:'copy.csv'},{revision:2},{kind:'tsv'},{overrides:{1:'text' as const}}]){
    expect(()=>review.run({...current,...changed},['Fare'])).toThrow()
    expect(()=>saveMethod({...current,...changed},preview,'New')).toThrow()
  }
  expect(()=>review.run({...current,token:'replaced'},['Fare'])).toThrow()
  for(const incompatible of [text.replaceAll('USD','EUR'),text.replace('USD','GBP'),text.replace('480','00480'),text.replace('480','late')]){
    const next=revised(incompatible)
    expect(()=>reviewRenames(next,method)!.run(next,['Fare'])).toThrow()
  }
  const ids=revised(text.replace('Fare','Record ID'))
  expect(()=>reviewRenames(ids,method)!.run(ids,['Record ID'])).toThrow(/numeric/)
  for(const incompatible of [text.replace('Currency','Other'),text.replaceAll(',Currency','').replaceAll(',USD',''),text.split('\n').map((s,i)=>s+','+(i?'USD':'Unit')).join('\n')])
    expect(()=>reviewRenames(revised(incompatible),method)).toThrow()
  expect(()=>reviewRenames({...current,overrides:{1:'text'}},method)!.run({...current,overrides:{1:'text'}},['Fare'])).toThrow()
  expect(()=>replayMethod(revised(source.replace('480','text')),method)).toThrow()
  expect(()=>revised(text.replace('Fare','Item'))).toThrow()
})

it('refuses an impossible remap before presenting a picker',()=>{
  const {method,revised}=methodFixture()
  const current=revised(source.replace('Amount','Fare'))
  expect(()=>reviewRenames({...current,token:undefined},method)).toThrow()
  expect(()=>reviewRenames({...current,overrides:{1:'text'}},method)).toThrow()
})
