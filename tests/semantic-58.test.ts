import {expect,it} from 'vitest'
import {groundResponse} from '../src/intelligence'

function project(source:string,quote=source,task='send the draft',owner='Maya',date=''){
  return groundResponse({answer:'Tasks.',evidence:[],tasks:[{task,owner,date,quote}]},source,'extract')
}
it.each([
  ['Should Maya send the draft?', 'Maya send the draft'],
  ['If authorized, Maya will send the draft.', 'Maya will send the draft.'],
  ['Maya will not send the draft.', 'send the draft'],
  ['The note said “Maya will send the draft.”', 'Maya will send the draft.'],
  ['Maya will send the draft. That task was cancelled.', 'Maya will send the draft.'],
  ['Maya could send the draft.', 'Maya could send the draft.'],
  ['Maya may send the draft by 12 May.', 'send the draft'],
  ['Maya may send the draft by May 12.', 'send the draft'],
  ['Maya will send the draft by May 12 if approved.', 'send the draft'],
  ['Maya will send the draft. Maya will not send the draft.', 'Maya will send the draft.'],
])('rejects non-assignment %s', (source,quote)=>{
  expect(project(source,quote)).toMatchObject({tasks:[],unsupported:true})
})
it('preserves the local task clause and omits unrelated metadata in a broad quote',()=>{
  const source='Maya will send the draft by 12 May. Leo will check figures by 20 May.'
  expect(project(source,source,'send the draft','Maya','12 May')).toMatchObject({unsupported:false,tasks:[{owner:'Maya',date:'12 May'}]})
  expect(project(source,source,'send the draft','Leo','20 May')).toMatchObject({unsupported:true,tasks:[{owner:'',date:''}]})
})
it.each(['12 May','May 12'])('recognizes the month in a deadline %s',(date)=>{
  expect(project(`Maya will send the draft by ${date}.`,undefined,'send the draft','Maya',date)).toMatchObject({unsupported:false,tasks:[{owner:'Maya',date}]})
})
it('accepts a direct imperative and a declarative commitment',()=>{
  expect(project('Please send the draft.',undefined,'send the draft','')).toMatchObject({unsupported:false,tasks:[{owner:''}]})
  expect(project('Maya must send the draft.')).toMatchObject({unsupported:false,tasks:[{owner:'Maya'}]})
})
it('keeps approval chronology, even when a later withdrawal has an adverb',()=>{
  const first='The launch was approved.',second='Approval was subsequently withdrawn.'
  const source=first+' '+second
  const evidence=[{quote:first},{quote:second}]
  expect(groundResponse({answer:source,evidence},source,'analyze').unsupported).toBe(false)
  expect(groundResponse({answer:first,evidence},source,'analyze').decisionConflict).toBe(true)
  expect(groundResponse({answer:second,evidence:[{quote:'Approval was not subsequently withdrawn.'}]},'Approval was not subsequently withdrawn.','ask').decisionConflict).toBe(true)
})
it('permits optional paraphrased annotations for answers, preserving numeric warnings and rewrite guard',()=>{
  const source='No minutes are attached.'
  const answer='The voting outcome is unknown.'
  const evidence=[{quote:source,claim:'the minutes are missing'}]
  expect(groundResponse({answer,evidence},source,'ask')).toMatchObject({answer,unsupported:false,citations:[]})
  expect(groundResponse({answer,evidence,rewrite:answer},source,'ask').rewrite).toBeUndefined()
  expect(groundResponse({answer,evidence:[{quote:source,claim:'3 votes'}]},source,'ask').unsupported).toBe(true)
})

it.each(['send','send the'])('does not turn a clipped task into a commitment: %s',task=>{
  expect(project('Maya will send the draft.',undefined,task).tasks).toEqual([])
})
it('checks coordinated assignments and does not attach the second deadline to the first',()=>{
  const source='Maya will send the draft and Leo will check figures by Friday.'
  expect(project(source,source,'send the draft','Maya','Friday').tasks[0]).toMatchObject({owner:'Maya',date:''})
  expect(project(source,source,'check figures','Leo','Friday').tasks[0]).toMatchObject({owner:'Leo',date:'Friday'})
  expect(project('Maya will send.',undefined,'send').tasks).toEqual([])
})
it.each(['Cancel that.',"Maya won’t send the draft."])('respects cancellation: %s',later=>{
  expect(project('Maya will send the draft. '+later,'Maya will send the draft.').tasks).toEqual([])
})
it('keeps another owner separate and hides unsupported task prose',()=>{
  expect(project('Maya will send the draft. Leo will not send the draft.','Maya will send the draft.').tasks).toHaveLength(1)
  const quote='Should Kim book a room?'
  expect(groundResponse({answer:'Kim will book a room.',evidence:[{quote}],tasks:[{owner:'Kim',task:'book a room',quote}]},quote,'extract').answer).not.toContain('Kim')
})
