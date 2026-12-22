import {expect,it} from 'vitest'
import {rankSuggestions,type SuggestionFacts,type SuggestionState} from '../src/pilot/suggestion-policy'

const active={session:'s1',project:'book',file:'chapter',revision:3,scope:'paragraph'}
const state:SuggestionState={
  active,user:'author',now:100,mode:'ready',idleMs:2000,temporary:false,
  personalization:true,preferences:[],dismissed:new Set(),muted:new Set(),
}
const facts:SuggestionFacts={captured:active,accessible:true,findings:['missingDeadline'],reviewedCompletions:0}
const rank=(change:Partial<SuggestionState>={},evidence:Partial<SuggestionFacts>={})=>
  rankSuggestions({...state,...change},{...facts,...evidence})

it('never interrupts blank, typing, composition, busy or recovery states',()=>{
  for(const mode of ['blank','typing','composing','busy','recovering'] as const)
    expect(rank({mode})).toEqual({alternatives:[]})
  for(const idleMs of [0,1999,NaN])expect(rank({idleMs}).primary).toBeUndefined()
  expect(rank({}, {findings:[]}).primary).toBeUndefined()
})

it('drops late, stale and out-of-scope input before ranking',()=>{
  for(const change of [{file:'other'},{project:'another'},{session:'s2'},{revision:4},{scope:'all'}])
    expect(rank({active:{...active,...change}}).primary).toBeUndefined()
  expect(rank({currentLanguage:'en-US'}, {accessible:false,spellingMismatch:'en-US'}).primary).toBeUndefined()
})

it('prioritizes consequences, never exceeds three, and gives no authority to execute',()=>{
  const result=rank({}, {findings:['missingDeadline','dataQuality','brokenSource','brokenSource','changedSource'],reviewedCompletions:80})
  expect(result.primary?.kind).toBe('brokenSource')
  expect(result.alternatives.map(c=>c.kind)).toEqual(['changedSource','dataQuality'])
  expect(Object.keys(result.primary!).sort()).toEqual(['dismissKey','kind','muteKey','why'])
  expect(rank({}, {findings:['conflictingEvidence'],reviewedCompletions:2}).alternatives).toEqual([])
})

it('suppresses unchanged dismissals, allows explicit restore and respects mute across revisions',()=>{
  const item=rank().primary!
  const dismissed=new Set([item.dismissKey])
  for(let repeat=0;repeat<5;repeat++)expect(rank({dismissed}).primary).toBeUndefined()
  const next={...active,revision:4}
  expect(rank({dismissed,active:next},{captured:next}).primary?.kind).toBe(item.kind)
  const muted=new Set([item.muteKey])
  expect(rank({muted,active:next},{captured:next}).primary).toBeUndefined()
  muted.clear()
  expect(rank({muted}).primary).toEqual(item)
})

it('offers a review only after two qualifying repeats and never learns implicitly',()=>{
  const noFindings={findings:[] as const,reviewedCompletions:2}
  expect(rank({},noFindings).primary?.kind).toBe('keepCheck')
  expect(rank({}, {...noFindings,reviewedCompletions:1}).primary).toBeUndefined()
  expect(rank({temporary:true},noFindings).primary).toBeUndefined()
  expect(rank({personalization:false},noFindings).primary).toBeUndefined()
  expect(state.preferences).toEqual([])
})

it('resolves confirmed rules by scope and excludes expired, ambiguous or temporary preferences',()=>{
  const project={source:'project' as const,owner:'book',language:'en-GB' as const,confirmed:true,expiresAt:150}
  const file={...project,source:'file' as const,owner:'chapter',language:'en-US' as const}
  const preferences=[project,file]
  const gb={findings:[] as const,spellingMismatch:'en-GB' as const}
  expect(rank({preferences},gb).primary).toBeUndefined()
  expect(rank({preferences,currentLanguage:'en-GB'},gb).primary?.why).toContain('this request')
  expect(rank({preferences:[project]},gb).primary?.why).toContain('project')
  for(const overrides of [{temporary:true},{personalization:false},{now:150}])
    expect(rank({preferences:[project],...overrides},gb).primary).toBeUndefined()
  for(const rules of [[{...project,owner:'other'}],[{...project,confirmed:false}],[project,{...project,language:'en-US' as const}]])
    expect(rank({preferences:rules},gb).primary).toBeUndefined()
})
