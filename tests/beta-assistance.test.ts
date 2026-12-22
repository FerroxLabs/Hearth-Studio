import {expect,it,vi} from 'vitest'
import {CopilotSession,type SessionAI} from '../src/copilot-session'
import {followUps} from '../src/copilot-followup'
import {captureWritingTarget,styleChanges} from '../src/editor/writing-review'
import {reviewApplication} from '../src/review'
import type {Doc} from '../src/shell-types'
import type {ResultRequest} from '../src/results'

function plan(id:string,text:string):Doc {
  return {id,name:'Plan.md',path:'/'+id+'/Plan.md',revision:1,kind:'md',text,mode:'Write',
    saved:text,savedRevision:1,status:'Saved',encoding:'utf8',undo:[],redo:[]}
}

it('grounds a selected reversal and its follow-up separately from the budget, retiring both on revision',async()=>{
  const launch='The launch was approved.'
  const budget='The budget was approved.'
  const withdrawal='The launch approval was withdrawn.'
  const scope=[launch,budget,withdrawal].join('\n')
  const doc=plan('target','Excluded preface.\n'+scope+'\nExcluded postscript.')
  const other=plan('other',launch)
  const session=new CopilotSession(()=>[doc,other],()=>0,vi.fn())
  const request:ResultRequest={id:doc.id,name:doc.name,fileKind:'md',revision:1,kind:'Summarize',
    scopeId:'selection',label:'Selection',identity:'range-1',question:'',text:scope}
  const evidence=(quotes:string[])=>quotes.map(quote=>({quote,claim:quote}))
  let quotes=[launch,budget,withdrawal]
  const run=vi.fn<SessionAI['run']>(async()=>JSON.stringify({answer:quotes.join('\n'),evidence:evidence(quotes)}))
  const ai:SessionAI={run,cancel:vi.fn()}
  await session.run(doc,request,ai,'fixture','offline')
  const first=session.answer(doc)!
  expect(first).toMatchObject({unsupported:false,citations:evidence(quotes)})
  expect(session.answer(other)).toBeNull()
  const [next]=followUps(first,request)
  expect(next.label).toBe('Check the latest decision')
  const ask={...request,kind:'Ask',question:next.prompt}
  quotes=[budget,withdrawal]
  await session.run(doc,ask,ai,'fixture','offline')
  const second=session.answer(doc)!
  expect(second).toMatchObject({unsupported:false,quotes,citations:evidence(quotes)})
  expect(run.mock.calls.map(([input])=>input.text)).toEqual([scope,scope])
  expect(run.mock.calls[1][0].question).not.toContain(launch)
  expect(followUps(second,ask).map(item=>item.prompt)).not.toContain(next.prompt)
  doc.revision++
  doc.text=doc.text.replace(withdrawal,'The launch was not approved.')
  expect(session.answer(doc)).toBeNull()
  const changed={...ask,revision:doc.revision,text:scope.replace(withdrawal,'The launch was not approved.')}
  expect(followUps(second,changed)).toEqual([])
  await session.run(doc,ask,ai,'fixture','offline')
  expect(run).toHaveBeenCalledTimes(2)
  quotes=[launch,'The launch was not approved.']
  run.mockResolvedValueOnce(JSON.stringify({answer:launch,evidence:evidence(quotes)}))
  await session.run(doc,changed,ai,'fixture','offline')
  const unsafe=session.answer(doc)!
  expect(unsafe).toMatchObject({unsupported:true,decisionConflict:true,citations:[]})
  expect(followUps(unsafe,changed)).toEqual([])
})

it('keeps only two selected style edits with an identically named reference and protected surroundings',()=>{
  const repeated='We made a choice to leave.'
  const scope='Maya made the decision to wait until 12 May 🙂.  They did not make a payment of $450. '+repeated
  const rewrite='Maya decided to wait until 12 May 🙂. They did not pay $450. We chose to leave.'
  const text=repeated+'\r\n\r\n'+scope+'\n\n[Costs](costs.csv)\r\n\r\n```\n'+repeated+'\n```\n'
  const target=plan('target',text)
  const exemplar='Maya paid $820 on 19 June.'
  const reference=plan('other',exemplar)
  const state={docs:[target,reference],composing:false}
  const prepare=captureWritingTarget(target,[reference])
  const edits=styleChanges(text,scope,rewrite)
  expect(edits).toHaveLength(3)
  const proposal=prepare(edits,edits.slice(0,2).map(edit=>edit.id),()=>state,'style')
  expect(proposal.text).toBe(text.replace(scope,'Maya decided to wait until 12 May 🙂.  They did not pay $450. '+repeated))
  expect(proposal.dependencies).toEqual([{id:reference.id,revision:reference.revision}])
  expect(reviewApplication(state.docs,proposal).kind).toBe('apply')
  expect(()=>styleChanges(text,scope,rewrite.replace('did not pay','paid'))).toThrow(/negation/)
  expect(()=>styleChanges(text,scope,rewrite.replace('$450','$820'))).toThrow(/factual/)
  state.composing=true
  expect(reviewApplication(state.docs,proposal).kind).toBe('stale')
  state.composing=false
  state.docs[1]={...reference}
  expect(reviewApplication(state.docs,proposal).kind).toBe('stale')
  state.docs[1]=reference
  reference.revision++
  expect(reviewApplication(state.docs,proposal).kind).toBe('stale')
  expect(reference.text).toBe(exemplar)
  expect(target.text).toBe(text)
})
