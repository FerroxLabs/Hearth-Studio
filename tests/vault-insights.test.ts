import {expect,it} from 'vitest'
import {compareWording,suggestSources,type EvidenceLine} from '../src/pilot/vault-insights'
import type {VaultFile} from '../src/vault-resolve'

const note=(path:string,changes:Partial<VaultFile>={}):VaultFile=>({path,relative:path,name:path,kind:'note',aliases:[],links:[],...changes})
const line=(id:string,quote:string,status:EvidenceLine['status']='canon'):EvidenceLine=>({id,quote,status,line:1})
it('suggests only indexed notes, without selecting claims or matching an image',()=>{
 const notes=[note('Other'),note('Link',{links:[{target:'Halden',context:'ignored',line:1,embed:false}]}),note('A',{aliases:['Halden']}),note('Halden.md'),note('Halden.png',{kind:'image'}),note('irrelevant')]
 expect(suggestSources(notes,'  HALDEN ',new Set(['Other'])).map(x=>x.reason)).toEqual(['Title','Alias','Link','Linked to current note'])
 expect(suggestSources(notes,'',new Set(['Other']))).toEqual([])
})
it('handles ten thousand indexed notes without exposing link context in the reason',()=>{
 const notes=Array.from({length:10000},(_,i)=>note(String(i),{links:i%1000?[]:[{target:'Person',context:'SECRET Halden',line:3,embed:false}]}))
 expect(suggestSources(notes,'Halden',new Set()).map(x=>x.reason)).toEqual(Array(10).fill('Link context'))
})
it('flags one difference at a time, across notes and with both source indexes',()=>{
 for(const [first,second,reason] of [
  ['It arrived Friday.','It arrived Monday.','Different dates'],
  ['It arrived 2026-05-01.','It arrived 2026-05-02.','Different dates'],
  ['The cost was $200.','The cost was $100.','Different amounts'],
  ['The launch is approved.','The launch is not approved.','Different negation'],
  ['The launch is approved.','The launch is approved.','Same wording']]){
   expect(compareWording([line('a',first),line('b',second,'hypothesis')])).toEqual([{left:0,right:1,reason}])
 }
})
it('does not promote discarded claims, questions, unrelated subjects or duplicates in one note',()=>{
 const left=line('a','Avery left Friday.')
 for(const other of [line('a','Avery left Monday.'),line('b','Avery left Monday.','discarded'),line('c','Avery left Monday.','open question'),line('b','Sam left Monday.'),line('b','Avery left Monday?'),line('b','Avery left Friday and Monday.')]){
  expect(compareWording([left,other])).toEqual([])
 }
})
it('compares exact signed amounts without treating display precision, commas or currency changes as a conflict',()=>{
  const pair=(a:string,b:string)=>compareWording([line('a','The total is '+a+'.'),line('b','The total is '+b+'.')])
  for(const [a,b] of [['$1,000','$1000'],['$1,000','$1,000.00'],['10%','10.0%'],['-$100','$-100'],['€40','$40'],['$1,50','$150'],['$0','-$0'],['$25','25%']]){
    expect(pair(a,b)).toEqual([])
  }
  for(const [a,b] of [['-$100','$100'],['10%','-10%'],['$1,000.00','$1001'],['$9900000000000001','$9900000000000002']]){
    expect(pair(a,b)).toEqual([{left:0,right:1,reason:'Different amounts'}])
  }
})

it('ranks a later assertion of life after death above matching wording, preserving both passage indexes',()=>{
  const death=line('death','Halden passed away in 2081.')
  const alive=line('alive','Halden was alive in 2083.')
  expect(compareWording([line('a','Halden lived near the river.'),line('b','Halden lived near the river.'),death,alive])).toEqual([
    {left:2,right:3,reason:'Conflicting life events'},
    {left:0,right:1,reason:'Same wording'}
  ])
  expect(compareWording([alive,line('death','Halden died in 2081.')])).toEqual([{left:0,right:1,reason:'Conflicting life events'}])
})
it('declines life-event hints from uncertain, indirect or ambiguous claims and excluded roles',()=>{
  const death=line('a','Halden passed away in 2081.')
  for(const other of [
    line('b','Halden was alive in 2080.'),
    line('b','Halden was alive in 2081.'),
    line('b','Haldens was alive in 2083.'),
    line('b','He was alive in 2083.'),
    line('b','Halden may have been alive in 2083.'),
    line('b','If Halden was alive in 2083.'),
    line('b','Halden was not alive in 2083.'),
    line('b','Halden was believed to be alive in 2083.'),
    line('b','“Halden was alive in 2083.”'),
    line('b','Halden was alive in 2083?'),
    line('b','Halden was alive in 2083.','open question'),
    line('b','Halden was alive in 2083.','discarded'),
    line('a','Halden was alive in 2083.')
  ])expect(compareWording([death,other])).toEqual([])
  for(const subject of ['He','One','Another','Each','Someone'])expect(compareWording([line('a',subject+' died in 2081.'),line('b',subject+' was alive in 2083.')])).toEqual([])
})
