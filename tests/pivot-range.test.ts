import {it,expect} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import {resolveRange,type RangePolicy} from '../src/data/pivot-range'
import {packSource,unpackTable} from '../src/data/table-transfer'
import {initialPlan,runPivot} from '../src/data/pivot'

const header='Receipt ID,Month,Category,Gross,Currency,Type'
const routine=Array.from({length:60},(_,i)=>[String(i+1).padStart(4,'0'),'2026-01','Rail',i<30?3000:3174,'USD','Routine'].join(','))
const emergency='0000,2026-02,Hotel,90000,EUR,Emergency'
const table=(lines:string[])=>parseDelimited([header,...lines].join('\n'),'csv')
const alive=()=>true
const filter:RangePolicy={kind:'filter',term:'rail',rule:{column:'Type',type:'text',op:'eq',value:'Routine'}}
const id='Receipt ID'

it('separates repeating a filter from revisiting fixed IDs on a reordered month',async()=>{
  const first=table([emergency,...routine])
  const matched=await resolveRange(first,id,{},filter,alive)
  expect(matched.indexes).toEqual(Array.from({length:60},(_,i)=>i+1))
  const selected=await resolveRange(first,id,{}, {kind:'selection',indexes:[...matched.indexes].reverse()},alive)
  expect(selected.policy).toEqual({kind:'ids',ids:routine.map(line=>line.slice(0,4))})
  const plan={...initialPlan(first.header.map(f=>f.value)),scale:'cents' as const}
  expect((await runPivot(first,plan,{},10000,alive,matched.indexes)).grand).toBe(185220)
  const newMonth=table(['0061,2026-02,Rail,500,USD,Routine',emergency,...routine.slice().reverse()])
  const repeated=await resolveRange(newMonth,id,{},matched.policy,alive)
  const fixed=await resolveRange(newMonth,id,{},selected.policy,alive)
  expect(repeated.indexes).toEqual([0,...fixed.indexes])
  expect(fixed.policy).toEqual(selected.policy)
  expect((await runPivot(newMonth,plan,{},10000,alive,fixed.indexes)).grand).toBe(185220)
  expect((await runPivot(newMonth,plan,{},10000,alive,repeated.indexes)).grand).toBe(185720)
  const changed=table([routine[0].replace('Routine','Other'),...routine.slice(1)])
  expect((await resolveRange(changed,id,{},matched.policy,alive)).indexes).toHaveLength(59)
  expect((await resolveRange(changed,id,{},selected.policy,alive)).indexes).toHaveLength(60)
})

it('requires exact raw IDs and rejects duplicate identities even in excluded records',async()=>{
  const entry=(value:string)=>routine[0].replace('0001',value)
  for(const [old,current] of [['0001','1'],['Alpha','alpha'],['Café','Cafe\u0301']]){
    const policy:RangePolicy={kind:'ids',ids:[old]}
    await expect(resolveRange(table([entry(current)]),id,{},policy,alive)).rejects.toThrow(/missing/)
  }
  const source=table([entry('Café'),entry('Cafe\u0301').replace('Routine','Other')])
  await expect(resolveRange(source,id,{},filter,alive)).rejects.toThrow(/Duplicate/)
  for(const value of ['', ' padded','A\u0001','x'.repeat(257)])
    await expect(resolveRange(table([entry(value)]),id,{},filter,alive)).rejects.toThrow(/record IDs/)
  for(const ids of [[],['a','A'],Array(501).fill('a')])
    await expect(resolveRange(source,id,{}, {kind:'ids',ids},alive)).rejects.toThrow()
  for(const indexes of [[],[-1],[2],[1.2],[0,0]])
    await expect(resolveRange(source,id,{}, {kind:'selection',indexes},alive)).rejects.toThrow()
})

it('uses named typed columns with text matching and refuses type drift, empty and invalid filters',async()=>{
  const data=parseDelimited('Gross,Receipt ID,Type\n120,003,Routine\n100,004,Routine\n250,005,Other\n,006,Routine','csv')
  const choice:RangePolicy={kind:'filter',term:'ROUTINE',rule:{column:'Gross',type:'number',op:'gt',value:'100'}}
  expect((await resolveRange(data,id,{},choice,alive)).indexes).toEqual([0])
  expect((await resolveRange(data,id,{}, {...choice,rule:{...choice.rule!,op:'blank',value:''}},alive)).indexes).toEqual([3])
  await expect(resolveRange(data,id,{0:'text'},choice,alive)).rejects.toThrow(/type changed/)
  await expect(resolveRange(data,id,{},filter,alive)).rejects.toThrow(/No records/)
  await expect(resolveRange(data,id,{}, {kind:'filter',term:''},alive)).rejects.toThrow(/valid filter/)
  await expect(resolveRange(data,id,{}, {...choice,rule:{...choice.rule!,column:'Old'}},alive)).rejects.toThrow(/typed filter/)
  await expect(resolveRange(data,'Missing',{},choice,alive)).rejects.toThrow(/record ID/)
})

it('captures selection before yielding, infers over all batches and keeps packed rows lazy on cancellation',async()=>{
  const text='ID,Value,Type\n'+Array.from({length:12000},(_,i)=>[i,i===11999?'text':'10',i===11999?'Other':'Routine'].join(',')).join('\n')
  const data=(await unpackTable(text,packSource(text,'csv')))!
  const choice:RangePolicy={kind:'filter',term:'Routine',rule:{column:'Value',type:'number',op:'eq',value:'10'}}
  const indexes=[2]
  const pending=resolveRange(data,'ID',{}, {kind:'selection',indexes},alive)
  indexes[0]=1
  expect((await pending).indexes).toEqual([2])
  await expect(resolveRange(data,'ID',{},choice,alive)).rejects.toThrow(/type changed/)
  expect((await resolveRange(data,'ID',{1:'number'},choice,alive)).indexes).toHaveLength(11999)
  let calls=0
  await expect(resolveRange(data,'ID',{},choice,()=>++calls<3)).rejects.toThrow(/cancelled/)
  expect(Object.getOwnPropertyDescriptor(data.rows,'11999')?.value).toBeUndefined()
})

it('refuses unsafe retained filter values and identifiers before preview',async()=>{
 const table=parseDelimited('Receipt ID,Type\n0001,Routine\n0002,Other','csv')
 for(const term of ['sk-flux-testonlysynthetic','a\tb']){
   await expect(resolveRange(table,'Receipt ID',{}, {kind:'filter',term},alive)).rejects.toThrow(/possible private keys/)
 }
 const bad=parseDelimited('Receipt ID,Type\nsk-flux-testonlysynthetic,Routine','csv')
 await expect(resolveRange(bad,'Receipt ID',{}, {kind:'selection',indexes:[0]},alive)).rejects.toThrow(/possible private keys/)
})
