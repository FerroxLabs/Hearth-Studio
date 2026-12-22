import {expect,it,vi} from 'vitest'
import {CopilotSession,tableScope,type SessionAI} from '../src/copilot-session'
import type {Doc} from '../src/shell-types'
import type {ResultRequest} from '../src/results'
import {parseDelimited} from '../src/data/delimited'
import {followUps} from '../src/copilot-followup'

function fixture(){
  const east:Doc={id:'a',revision:1,name:'Plan.md',text:'East train',path:'/East/Plan.md',kind:'md',encoding:'utf8',
    savedRevision:1,saved:'East train',status:'Saved',mode:'Write',undo:[],redo:[]}
  const west:Doc={...east,id:'b',text:'West train',path:'/West/Plan.md'}
  const docs=[east,west]
  let epoch=0
  const activate=vi.fn()
  const session=new CopilotSession(()=>docs,()=>epoch,activate)
  const request:ResultRequest={id:east.id,revision:1,name:east.name,text:east.text,scopeId:'document',label:'East',kind:'Summarize',fileKind:'md',question:''}
  const releases:((text:string)=>void)[]=[]
  const ai:SessionAI={run:async()=>new Promise<string>(resolve=>releases.push(resolve)),cancel:vi.fn(async()=>{})}
  function finish(i:number,answer:string){
    releases[i](JSON.stringify({answer,evidence:[{quote:'East train'}]}))
  }
  function run(){return session.run(east,request,ai,'flux','auto')}
  return {session,east,west,docs,request,activate,run,finish,ai,change:()=>epoch++}
}

it('retains validated answers across cancellation, rejects late replacement and freezes captured request',async()=>{
  const {session,east,west,request,run,finish,ai}=fixture()
  const initial=run()
  finish(0,'First')
  await initial
  const cancelled=run()
  const fresh=run()
  expect(ai.cancel).toHaveBeenCalledOnce()
  finish(1,'Outdated')
  await cancelled
  expect(session.answer(east)?.answer).toBe('First')
  expect(session.answer(west)).toBeNull()
  request.text='changed'
  finish(2,'Replacement')
  await fresh
  expect(session.answer(east)).toMatchObject({answer:'Replacement',provider:'flux',model:'auto',request:{text:'East train'}})
})

it('rejects a late multi-document result after another tab is closed and reopened with reused ID',async()=>{
  const {session,east,request,run,finish,docs,activate}=fixture()
  request.sources=docs.map(({name,id,revision})=>({name,id,revision}))
  const pending=run()
  docs[1]={...docs[1]}
  finish(0,'Late')
  await pending
  expect(activate).not.toHaveBeenCalled()
  expect(session.answer(east)).toBeNull()
  expect(session.tabs.size).toBe(0)
})

it('checks workspace on resolution and expires permission and job state independently of the panel',async()=>{
  const {session,east,run,finish,change}=fixture()
  const pending=run()
  change()
  finish(0,'Old workspace')
  await pending
  expect(session.answer(east)).toBeNull()
  session.grants.set('grant',Date.now()+1000)
  const next=run()
  session.revoke()
  finish(1,'Revoked')
  await next
  expect(session.grants.size).toBe(0)
  expect(session.answer(east)).toBeNull()
})

it('drops long report tabs on source closure and refuses to transfer to a replacement path',async()=>{
  const {session,east,west,run,finish,docs,activate}=fixture()
  const active=run()
  finish(0,'X'.repeat(901))
  await active
  expect(activate).toHaveBeenCalledOnce()
  expect(session.tabs.size).toBe(1)
  docs.shift()
  session.reconcile(west,'',null)
  expect(session.tabs.size).toBe(0)
  docs.push(east)
  const other=run()
  east.path='/Other/Plan.md'
  finish(1,'Wrong path')
  await other
  expect(session.answer(east)).toBeNull()
})

it('cancels changes to the selected source row even with identical displayed text',async()=>{
  const {session,east,request,run,finish,ai}=fixture()
  east.mode='Table'
  const range={sourceRows:[1],table:parseDelimited('Trip,Cost\nEast,10\nEast,10','csv'),revision:1,empty:false}
  request.scopeId=tableScope(range)
  const next=run()
  session.reconcile(east,request.text,{...range,sourceRows:[2]})
  expect(ai.cancel).toHaveBeenCalledOnce()
  finish(0,'Stale')
  await next
  expect(session.answer(east)).toBeNull()
})

it('clears an obsolete provider error after the source is edited',async()=>{
  const {ai,east,session,run}=fixture()
  ai.run=async()=>{throw Error('Provider declined the request')}
  await run()
  expect(session.failure(east)).toContain('declined')
  east.revision++
  session.reconcile(east,'',null)
  expect(session.failure(east)).toBeUndefined()
})

it('retains local analysis evidence without pinning the serialized grid in a report',()=>{
  const {session,east,request}=fixture()
  session.publish(east,{request:{...request,kind:'Analyze',fileKind:'csv',text:'Copied raw table'},
    generated:false,answer:'Total 25',rowEvidence:['Source rows 2–5'],quotes:[],unsupported:false})
  const [report]=session.tabs.values()
  expect(report.value.request.text).toBe('')
  expect(report.value.rowEvidence).toEqual(['Source rows 2–5'])
})

it('invalidates the old consent identity on a byte-identical replacement',async()=>{
  const {session,east,run,finish,ai}=fixture()
  const first=session.key(east)
  const pending=run()
  session.detach(east)
  expect(session.key(east)).not.toBe(first)
  expect(ai.cancel).toHaveBeenCalledOnce()
  finish(0,'Wrong file')
  await pending
  expect(session.answer(east)).toBeNull()
})

it('keeps five prior short whole-document replies on one revision across scopes and clears them on identity changes',async()=>{
  const {session,east,west,request,run,finish}=fixture()
  for(let i=0;i<7;i++){
    const job=run()
    finish(i,'Answer '+i)
    await job
  }
  expect(session.previous(east).map(r=>r.answer)).toEqual([5,4,3,2,1].map(i=>'Answer '+i))
  expect(session.previous(west)).toEqual([])
  east.revision++
  expect(session.previous(east)).toEqual([])
  session.reconcile(east,'',null)
  east.revision--
  expect(session.previous(east)).toEqual([])
  const publish=(scopeId:string)=>session.publish(east,{request:{...request,scopeId},answer:'Example',generated:true,quotes:[],unsupported:false})
  publish('selection')
  publish('document')
  expect(session.previous(east)).toEqual([])
  publish('document')
  expect(session.previous(east)).toHaveLength(1)
  publish('selection')
  publish('document')
  expect(session.previous(east)).toHaveLength(2)
  session.detach(east)
  expect(session.previous(east)).toEqual([])
})

it('scopes dismissed advice to its revision and mute to one open tab',()=>{
  const {session,east,west}=fixture()
  session.changeAdvice(east,10)
  session.changeAdvice(west,10)
  session.changeAdvice(west,'restore')
  expect(session.adviceFor(east).hidden).toEqual([10])
  session.changeAdvice(east,'mute')
  expect(session.adviceFor(west).muted).toBe(false)
  east.revision++
  expect(session.adviceFor(east)).toMatchObject({muted:true,hidden:[]})
  session.detach(east)
  expect(session.adviceFor(east).muted).toBe(false)
})

it('removing a kept turn preserves a different active answer and a paused tab stays isolated',async()=>{
  const {session,east,west,run,finish}=fixture()
  const one=run()
  finish(0,'Old reply')
  await one
  const two=run()
  finish(1,'Current reply')
  await two
  expect(session.previous(east)).toHaveLength(1)
  session.forgetTurn(east,'Old reply','')
  expect(session.previous(east)).toHaveLength(0)
  expect(session.answer(east)?.answer).toBe('Current reply')
  session.setHistoryPaused(east,true)
  expect(session.answer(east)).toBeNull()
  expect(session.historyPaused(west)).toBe(false)
  east.revision++
  session.reconcile(east,'',null)
  expect(session.historyPaused(east)).toBe(true)
})

it('keeps a style example local, rejects stale dispatch and discards late edits on replacement',async()=>{
  const {session,docs,east,west,request,run,finish,ai}=fixture()
  west.text='East train and private example.'
  Object.assign(request,{kind:'Ask',scopeId:'selection',styleOnly:true,styleReference:session.styleReference(west)})
  const provider=vi.spyOn(ai,'run')
  const first=run()
  expect(JSON.stringify(provider.mock.calls)).not.toMatch(/West|private example|styleReference/)
  finish(0,'First')
  await first
  expect(session.answer(east)?.quotes).toEqual(['East train'])
  const late=run()
  docs[1]={...west}
  finish(1,'Late')
  await late
  expect(session.answer(east)).toBeNull()
  await run()
  expect(provider).toHaveBeenCalledTimes(2)
  docs[1]=west
  west.revision++
  await run()
  expect(provider).toHaveBeenCalledTimes(2)
})

it.each([
  ['long answer','The proposed wording is concise. '.repeat(30)],
  ['many-line answer',Array(11).fill('Suggested wording.').join('\n')],
])('keeps a %s in the style review with its reference binding',async(_label,answer)=>{
  const {session,east,west,request,run,ai,activate}=fixture()
  const rewrite='East rail'
  const styleReference=session.styleReference(west)
  Object.assign(request,{kind:'Ask',scopeId:'selection',styleOnly:true,styleReference})
  ai.run=async()=>JSON.stringify({answer,rewrite,evidence:[{quote:'East train'}]})
  await run()
  expect(session.answer(east)).toMatchObject({answer,rewrite,request:{styleOnly:true,styleReference}})
  expect(activate).not.toHaveBeenCalled()
  expect(session.tabs.size).toBe(0)
  west.revision++
  expect(session.answer(east)).toBeNull()

  Object.assign(request,{styleOnly:false,styleReference:undefined})
  await run()
  expect(session.answer(east)).toBeNull()
  expect(activate).toHaveBeenCalledOnce()
  expect(session.tabs.size).toBe(1)
  expect([...session.tabs.values()][0].value.answer).toBe(answer)
})

function referenceFixture(){
  const setup=fixture()
  const {east,request}=setup
  east.token='saved-file-token'
  Object.assign(request,{kind:'Ask',question:'What does the source say now?',usesReference:true,freshConsent:true})
  return {...setup,reference:{answer:'Previous generated discussion',valid:vi.fn(async()=>true)}}
}

it('dispatches one separately authorized reference and keeps the dependent result transient',async()=>{
  const {session,east,request,ai,reference,activate}=referenceFixture()
  const prior={...request,usesReference:undefined,freshConsent:false}
  session.publish(east,{request:prior,answer:'Ordinary answer',generated:true,quotes:['East train'],unsupported:false})
  const answer='The train is discussed. '.repeat(50)
  const send=vi.spyOn(ai,'run').mockResolvedValue(JSON.stringify({answer,rewrite:'Edit',evidence:[{quote:'East train'}]}))
  await session.run(east,request,ai,'flux','auto',reference)
  expect(reference.valid).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledExactlyOnceWith({id:expect.any(String),provider:'flux',model:'auto',action:'ask',scopeId:'document',
    text:'East train',question:request.question,reference:reference.answer,consent:true})
  const result=session.answer(east)!
  expect(result).toMatchObject({answer,quotes:['East train'],unsupported:false,request:{usesReference:true}})
  expect(JSON.stringify(result.request)).not.toContain(reference.answer)
  expect(result.rewrite).toBeUndefined()
  expect(followUps(result,request)).toEqual([])
  expect(session.tabs.size).toBe(0)
  expect(activate).not.toHaveBeenCalled()
  expect(session.previous(east).map(reply=>reply.answer)).toEqual(['Ordinary answer'])

  session.publish(east,{request:prior,answer:'Another ordinary answer',generated:true,quotes:['East train'],unsupported:false})
  expect(session.previous(east).map(reply=>reply.answer)).toEqual(['Ordinary answer'])
})

it('grounds a discussion only in the captured original source and question',async()=>{
  const {session,east,request,ai,reference}=referenceFixture()
  ai.run=async()=>JSON.stringify({answer:'The previous discussion suggests another train.',evidence:[{quote:reference.answer}]})
  await session.run(east,request,ai,'flux','auto',reference)
  expect(session.answer(east)).toMatchObject({quotes:[],citations:[],unsupported:true})
  expect(session.answer(east)?.rewrite).toBeUndefined()
})

it('never dispatches a reference without a current clean whole-file request and its separate proof',async()=>{
  const {session,east,request,ai,reference}=referenceFixture()
  const send=vi.spyOn(ai,'run')
  await session.run(east,request,ai,'flux','auto')
  await session.run(east,{...request,usesReference:false},ai,'flux','auto',reference)
  await session.run(east,{...request,freshConsent:false},ai,'flux','auto',reference)
  await session.run(east,{...request,scopeId:'selection'},ai,'flux','auto',reference)
  await session.run(east,{...request,kind:'Summarize'},ai,'flux','auto',reference)
  await session.run(east,{...request,text:'Different text'},ai,'flux','auto',reference)
  east.saved='Prior saved text'
  await session.run(east,request,ai,'flux','auto',reference)
  expect(reference.valid).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  expect(session.answer(east)).toBeNull()
})

it('refuses a stale reference before dispatch and discards a response after a failed second validation',async()=>{
  const {session,east,request,ai,reference}=referenceFixture()
  const send=vi.spyOn(ai,'run').mockResolvedValue(JSON.stringify({answer:'Late answer',evidence:[{quote:'East train'}]}))
  reference.valid.mockResolvedValueOnce(false)
  await session.run(east,request,ai,'flux','auto',reference)
  expect(send).not.toHaveBeenCalled()
  expect(session.answer(east)).toBeNull()
  reference.valid.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  await session.run(east,request,ai,'flux','auto',reference)
  expect(send).toHaveBeenCalledOnce()
  expect(session.answer(east)).toBeNull()
  expect(session.failure(east)).toContain('Choose it again')
})

it('refuses a just-revalidated reference when forgotten during the second validation',async()=>{
  const {session,east,request,ai,reference}=referenceFixture()
  ai.run=async()=>JSON.stringify({answer:'Late answer',evidence:[{quote:'East train'}]})
  let release:(current:boolean)=>void=()=>{}
  reference.valid.mockResolvedValueOnce(true).mockImplementationOnce(()=>new Promise(resolve=>release=resolve))
  const pending=session.run(east,request,ai,'flux','auto',reference)
  await vi.waitFor(()=>expect(reference.valid).toHaveBeenCalledTimes(2))
  session.forgetTurn(east,'Different saved answer','')
  release(true)
  await pending
  expect(session.answer(east)).toBeNull()
  expect(session.failure(east)).toBeUndefined()
  expect(session.tabs.size).toBe(0)
})

it('removes displayed reference discussions when their saved binding or session authority changes',async()=>{
  const {session,east,west,request,ai,reference}=referenceFixture()
  ai.run=async()=>JSON.stringify({answer:'Discussion',evidence:[{quote:'East train'}]})
  const run=()=>session.run(east,request,ai,'flux','auto',reference)
  await run()
  expect(session.answer(east)).not.toBeNull()
  session.forgetTurn(east,'Different kept answer','')
  expect(session.answer(east)).toBeNull()

  await run()
  expect(session.answer(east)).not.toBeNull()
  east.token='new-file-token'
  expect(session.answer(east)).toBeNull()
  session.reconcile(east,'',null)
  east.token='saved-file-token'
  expect(session.answer(east)).toBeNull()

  await run()
  session.reconcile(west,'',null)
  expect(session.answer(east)).toBeNull()
  await run()
  session.revokeProviderGrants()
  expect(session.answer(east)).toBeNull()
})

it.each(['Recovered','Conflict','File missing','File changed on disk','Recovery paused'])(
  'refuses reference discussions while the file status is %s, even with unchanged text and token',async status=>{
    const {session,east,request,ai,reference}=referenceFixture()
    const send=vi.spyOn(ai,'run').mockResolvedValue(JSON.stringify({answer:'Discussion',evidence:[{quote:'East train'}]}))
    const run=()=>session.run(east,request,ai,'flux','auto',reference)
    await run()
    expect(session.answer(east)).not.toBeNull()
    east.status=status
    expect(session.answer(east)).toBeNull()
    session.reconcile(east,'',null)
    await run()
    expect(send).toHaveBeenCalledOnce()
    east.status='Saved'
    expect(session.answer(east)).toBeNull()
  },
)

it('does not carry a withheld causal explanation into previous answers',async()=>{
  const {session,east,run,finish}=fixture()
  const first=run()
  finish(0,'The cause of the increase in orders was the campaign.')
  await first
  expect(session.answer(east)?.withheld).toBe(true)
  const next=run()
  finish(1,'East train')
  await next
  expect(session.answer(east)?.answer).toBe('East train')
  expect(session.previous(east)).toEqual([])
})
