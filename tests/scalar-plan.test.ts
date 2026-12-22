import {expect,it} from 'vitest'
import {parseDelimited} from '../src/data/delimited'
import {runScalar, type ScalarPlan} from '../src/data/scalar-plan'

const source=(text:string, revision=1, datasetId='trips')=>({
  datasetId,revision,table:parseDelimited(text,'csv')
})
const fare=source('Receipt ID,Category,Amount,Currency\n0001,Fuel,480,USD\n0002,Fuel,120,USD\n0003,Food,108,USD\n0004,Food,36,USD\n0005,Other,96,USD')
const next=source('Amount,Currency,Receipt ID,Category\n108,USD,0003,Food\n480,USD,0001,Fuel\n180,USD,0002,Fuel\n36,USD,0004,Food\n96,USD,0005,Other',2)
const plan:ScalarPlan={op:'sum',column:'Amount'}

it('binds the reviewed four-way split by named column through row and column reorder',()=>{
  const split={...plan,divisor:4}
  const prior=runScalar(fare,split)
  expect(prior).toMatchObject({value:210,count:5,units:'USD',formatted:'210 USD'})
  expect(runScalar(next,split,prior)).toMatchObject({value:225,count:5,delta:{baseline:210,value:15,formatted:'15 USD'}})
  expect(runScalar(next,plan,runScalar(fare,plan))).toMatchObject({value:900,delta:{baseline:840,value:60}})
})

it('preserves counts, raw record IDs, filtered scope and one categorical grouping',()=>{
  expect(runScalar(fare,{op:'count',scope:{filter:'fuel'}})).toMatchObject({count:2,value:2})
  const selected={...plan,scope:{key:'Receipt ID',ids:['0001','0002']}}
  const before=runScalar(fare,selected)
  expect(runScalar(next,selected,before)).toMatchObject({count:2,value:660,delta:{baseline:600,value:60}})
  expect(runScalar(fare,{...plan,groupBy:'Category'}).groups).toMatchObject([
    {label:'Fuel',value:600,count:2},{label:'Food',value:144,count:2},{label:'Other',value:96,count:1}
  ])
})

it('refuses incompatible revisions, scopes, schema, units and datasets',()=>{
  const base=runScalar(fare,plan)
  for(const other of [fare,{...next,datasetId:'clone'},source('Name,Amount\nTrain,180',2)])
    expect(()=>runScalar(other,plan,base)).toThrow(/Baseline/)
  expect(()=>runScalar(next,{...plan,scope:{filter:'food'}},base)).toThrow(/Baseline/)
  expect(()=>runScalar(next,{...plan,divisor:3},base)).toThrow(/Baseline/)
  const usd=runScalar(source('Amount,Currency\n1,USD'),plan)
  expect(()=>runScalar(source('Amount,Currency\n2,EUR',2),plan,usd)).toThrow(/units changed/)
  expect(()=>runScalar(source('Amount,Currency\n1,USD\n2,EUR'),{...plan,groupBy:'Currency'})).toThrow(/units/)
})

it('checks zero, blanks, grouped cardinality, ambiguous identifiers and decimal limits',()=>{
  expect(runScalar(source('ID,Amount\n1,0.10\n2,0.20'),plan).value).toBe(0.30)
  expect(runScalar(source('ID,Amount\n1,-0.01'),{...plan,divisor:2}).value).toBe(-0.01)
  const zero=runScalar(source('ID,Amount\n1,0'),plan)
  expect(runScalar(source('ID,Amount\n1,20',2),plan,zero).delta?.percent).toBeNull()
  expect(()=>runScalar(fare,{...plan,divisor:0})).toThrow(/divisor/)
  expect(()=>runScalar(fare,{...plan,column:'Receipt ID'})).toThrow()
  expect(()=>runScalar(fare,{...plan,scope:{key:'Category',ids:['Fuel']}})).toThrow(/ambiguous/)
  expect(()=>runScalar(fare,{...plan,scope:{key:'Receipt ID',ids:['1']}})).toThrow(/missing/)
  for(const str of ['', '0.0001','00001','10000000000000000'])
    expect(()=>runScalar(source('ID,Amount\n1,'+str),plan)).toThrow()
  expect(()=>runScalar(source('ID,Amount\n'+Array.from({length:101},(_,i)=>i+',1').join('\n')),{...plan,groupBy:'ID'})).toThrow(/100 groups/)
})
