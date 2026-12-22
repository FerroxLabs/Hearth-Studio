import {expect,it} from 'vitest'
import {captureWritingTarget,styleChanges} from '../src/editor/writing-review'
import type {Doc} from '../src/shell-types'
import {reviewApplication,reviewGuard} from '../src/review'

function fixture() {
  const text='---\r\nowner: Ava\r\n---\r\n\r\nWait 🙂 here.\n\nWait 🙂 here.\r\n\r\nAda paid $840.\n\n```js\nlet k\n```\n'
  const doc:Doc={id:'a',name:'A.md',revision:3,mode:'Write',path:'/A.md',kind:'md',text,
    encoding:'utf8',saved:text,savedRevision:3,status:'Saved',undo:[],redo:[]}
  const ref={...doc,id:'b',name:'B.md',path:'/B.md',text:'Jon paid $920.'}
  const state={docs:[doc,ref],composing:false}
  const prepare=captureWritingTarget(doc,[ref])
  const change=(expected:string,insert:string,from=text.indexOf(expected))=>
    ({id:expected+from,from,to:from+expected.length,expected,insert})
  const selected=[change('here','nearby',text.lastIndexOf('here')),change('paid','spent')]
  const preview=(edits=selected,purpose:'style'|'rewrite'='style')=>
    prepare(edits,edits.map(e=>e.id),()=>state,purpose)
  return {doc,ref,text,state,change,preview,prepare,selected}
}

it('groups the exact chosen spans once, preserving mixed line endings and repeated text',()=>{
  const {doc,ref,text,state,change,prepare,selected}=fixture()
  const result=prepare([...selected,change('Wait','Go')],selected.map(e=>e.id),()=>state,'style')
  expect(result.text).toBe(text.replace('here.\r','nearby.\r').replace('paid','spent'))
  expect(reviewApplication(state.docs,result).kind).toBe('apply')
  expect(doc.text).toEqual(text)
  expect(ref.text).toEqual('Jon paid $920.')
  expect(doc.undo).toEqual([])
})

it('refuses an entire batch on a mismatched span, overlap, surrogate split or protected block',()=>{
  const {text,change,selected,preview}=fixture()
  for (const bad of [change('BAD','new',text.indexOf('Ada')),change('aid','changed'),
      change('','new',text.indexOf('🙂')+1),change('owner','writer'),change('let','const')])
    expect(()=>preview([...selected,bad],'rewrite')).toThrow()
})

it('checks composing, reopened tabs and stale references again at the apply boundary',()=>{
  const {doc,ref,preview,state}=fixture()
  const result=preview()
  state.composing=true
  expect(()=>preview()).toThrow()
  expect(reviewApplication(state.docs,result).kind).toBe('stale')
  state.composing=false
  state.docs[0]={...doc}
  expect(result.validate?.()).toBe(false)
  state.docs[0]=doc
  ref.revision++
  expect(reviewApplication(state.docs,result).kind).toBe('stale')
})

it('prevents factual marker transfers and partial numeric or proper-name mutations in style-only mode',()=>{
  const {change,preview,text}=fixture()
  for (const edit of [change('840','920'),change('Ada','Jon'),change('40','41'),
      change('da','lex',text.indexOf('Ada')+1),change('paid','paid on 3 May')])
    expect(()=>preview([edit])).toThrow(/factual/)
})

it('aligns separate sentence edits and preserves original gaps and unchanged sentences',()=>{
  const text='We waited 🙂.  They decided to stay. We opted to wait.'
  const changes=styleChanges(text,text,'We stayed 🙂. They stayed. We waited.')
  const {doc}=fixture()
  doc.text=text
  const result=captureWritingTarget(doc)(changes,['0','2'],()=>({docs:[doc],composing:false}),'style')
  expect(result.text).toBe('We stayed 🙂.  They decided to stay. We waited.')
})

it('refuses style changes to negation, protected inline content, repeated spans and merged sentences',()=>{
  for(const [text,rewrite] of [
    ['Maya did not wait.','Maya waited.'],
    ['Maya cannot wait.','Maya can wait.'],
    ['Maya said wait.','Maya said `wait`.'],
    ['See [here](old).','See [here](new).'],
    ['We wait. We leave.','We wait and leave.'],
    ['We paid $5. They paid $6.','We paid $6. They paid $5.']
  ])expect(()=>styleChanges(text,text,rewrite)).toThrow()
  expect(()=>styleChanges('Wait. Wait.','Wait.','Wait here.')).toThrow()
})

it('rejects plain-looking style suggestions inside an enclosing code fence before review',()=>{
  const {doc}=fixture()
  const scope='We waited. They waited.'
  doc.text='~~~text\n'+scope+'\n~~~'
  const changes=styleChanges(doc.text,scope,'We paused. They paused.')
  expect(()=>captureWritingTarget(doc)(changes,changes.map(c=>c.id),()=>({docs:[doc],composing:false}),'style')).toThrow(/protected Markdown/)
})

it('refuses a two-sentence style approval after an amount changes inside the reviewed passage',()=>{
  const {doc,ref,state}=fixture()
  doc.text='Maya made the decision to wait until 12 May. They did not make a payment of $450. We made a choice to leave.'
  const edits=styleChanges(doc.text,doc.text,'Maya decided to wait until 12 May. They did not pay $450. We chose to leave.')
  const proposal=captureWritingTarget(doc,[ref])(edits,edits.slice(0,2).map(edit=>edit.id),()=>state,'style')
  expect(proposal.text).toBe('Maya decided to wait until 12 May. They did not pay $450. We made a choice to leave.')
  expect(reviewApplication(state.docs,proposal).kind).toBe('apply')
  const guard=reviewGuard(()=>state.docs,doc,proposal)
  expect(guard()).toBe(true)
  doc.text=doc.text.replace('$450','$460')
  doc.revision++
  expect(reviewApplication(state.docs,proposal).kind).toBe('stale')
  expect(guard()).toBe(false)
  expect(doc.text).toContain('They did not make a payment of $460.')
})
