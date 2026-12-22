import {expect,it} from 'vitest'
import {groundResponse} from '../src/intelligence'

const observation='Orders rose in May. A campaign began in May.'
const cause='The campaign caused the increase in orders.'
const independent='Lower prices caused the fall in margins.'
const reason='Check the cause and effect in the source. The quoted passages do not clearly support the proposed causal claim.'

function check(source:string,answer:string,quotes:string[],rewrite?:string){
  return groundResponse({answer,evidence:quotes.map(quote=>({quote})),rewrite},source,'ask')
}
function rejected(result:ReturnType<typeof groundResponse>,quotes:string[]){
  expect(result).toMatchObject({answer:reason,withheld:true,unsupported:true,quotes,citations:[],tasks:[]})
  expect(result.rewrite).toBeUndefined()
}

it.each(['ask','summarize','analyze'])('withholds co-occurrence promoted to causation by %s',action=>{
  const result=groundResponse({answer:cause,evidence:[{quote:observation,claim:cause}]},observation,action)
  rejected(result,[observation])
})

it.each([
  ['Orders rose in May. A campaign began in May.',cause],
  ['Absence increased. A shift change began.','The shift change caused the increase in absence.'],
  ['The server restarted. The queue grew.','The server restart led to the growing queue.'],
  ['Demand fell. The prices increased.','Demand fell because the prices increased.'],
  ['Demand fell. The prices increased.','The fall in demand was due to increased prices.'],
])('refuses invented explanations from observations: %s',(source,answer)=>{
  rejected(check(source,answer,[source]),[source])
})

it.each([
  [cause,cause],
  [independent,independent],
  ['The increase in orders was caused by the campaign.',cause],
  ['The campaign led to the increase in orders.',cause],
  [cause,'The increase in orders resulted from the campaign.'],
  ['Demand fell because the prices increased.','Demand fell because the prices increased.'],
])('retains explicitly linked cause and effect: %s',(source,answer)=>{
  expect(check(source,answer,[source])).toMatchObject({answer,unsupported:false})
})

it.each([
  'The increase in orders caused the campaign.',
  'The discount caused the increase in orders.',
  'The campaign caused the fall in margins.',
])('requires the same directional pair: %s',answer=>{
  rejected(check(cause,answer,[cause]),[cause])
})

it('requires the submitted quotation itself to link the same cause and effect',()=>{
  const source=cause+' '+independent
  rejected(check(source,cause,[independent]),[independent])
  rejected(check(source,cause,['The increase in orders.']),[])
  const fragment='increase in orders.'
  rejected(check(source,cause,[fragment]),[fragment])
  rejected(check(cause+' '+cause,cause,[cause]),[])
})

it.each([
  'The campaign may have caused the increase in orders.',
  'The campaign did not cause the increase in orders.',
  'Hypothesis: The campaign caused the increase in orders.',
  'It is unclear whether the campaign caused the increase in orders.',
  'The claim that the campaign caused the increase in orders was disputed.',
  'The campaign caused the increase in orders, but this finding was disputed.',
])('does not promote qualified source wording: %s',source=>{
  rejected(check(source,cause,[source]),[source])
  expect(check(source,source,[source])).toMatchObject({answer:source,unsupported:false})
})

it('catches a qualification clipped from an otherwise exact quotation',()=>{
  const source='Hypothesis: '+cause
  rejected(check(source,cause,[cause]),[cause])
})

it.each([
  'The campaign did not cause the increase in orders.',
  'The claim that the campaign caused the increase in orders was disputed.',
  'This causal claim was disputed.',
])('checks contradictions outside the submitted quote: %s',contradiction=>{
  rejected(check(cause+' '+contradiction,cause,[cause]),[cause])
})

it('keeps a distinct disputed explanation separate from the supported pair',()=>{
  const dispute='Lower prices did not cause the fall in margins.'
  expect(check(cause+' '+dispute,cause,[cause])).toMatchObject({answer:cause,unsupported:false})
})

it.each([
  'The campaign might have caused the increase in orders.',
  'The campaign did not cause the increase in orders.',
  'Hypothesis: The campaign caused the increase in orders.',
  'It is unclear whether the campaign caused the increase in orders.',
  'The cause of the increase is unknown.',
  'The outcome is unknown because the evidence is incomplete.',
  'Did the campaign cause the increase in orders?',
])('preserves questions, denials and explicit uncertainty: %s',answer=>{
  expect(check(observation,answer,[observation])).toMatchObject({answer,unsupported:false})
})

it('preserves an accurate explanation of a recorded decision',()=>{
  const source='The proposal was approved. Approval was withdrawn. Do not proceed.'
  const answer='No, the proposal cannot proceed because the approval was withdrawn.'
  expect(check(source,answer,[source])).toMatchObject({answer,unsupported:false})
})

it.each([', but ', ' and ', '; '])('checks the next affirmative causal assertion after %s',separator=>{
  const answer='The campaign might have caused the increase in orders'+separator+independent
  rejected(check(observation,answer,[observation]),[observation])
  const source=observation+' '+independent
  expect(check(source,answer,[observation,independent])).toMatchObject({answer,unsupported:false})
})

it('checks each causal citation against its own quotation',()=>{
  const answer=cause+' '+independent
  const source=answer
  rejected(groundResponse({answer,evidence:[{quote:independent,claim:cause},{quote:cause}]},source,'ask'),[independent,cause])
  const evidence=[{quote:independent,claim:independent},{quote:cause,claim:cause}]
  expect(groundResponse({answer,evidence},source,'ask')).toMatchObject({answer,unsupported:false,citations:evidence.map(({quote,claim})=>({claim,quote}))})
})

it('discards a causal rewrite with insufficient evidence and preserves a supported replacement',()=>{
  rejected(check(observation,'Edit ready.',[observation],cause),[observation])
  expect(check(cause,'Edit ready.',[cause],cause)).toMatchObject({answer:'Edit ready.',rewrite:cause,unsupported:false})
})

// Round 12 controls for the explicit misses observed in round 11.
it.each([
  'Because of the campaign, orders rose.',
  'Due to the campaign, orders rose.',
])('checks leading causal clauses: %s',answer=>{
  rejected(check(observation,answer,[observation]),[observation])
  const direct='Orders rose because of the campaign.'
  expect(check(direct,answer,[direct])).toMatchObject({answer,unsupported:false})
  const hypothesis='Hypothesis: '+answer
  expect(check(observation,hypothesis,[observation])).toMatchObject({answer:hypothesis,unsupported:false})
  rejected(check(hypothesis,answer,[answer]),[answer])
})

it('preserves explicit uncertainty in a leading causal clause',()=>{
  const answer='Because of the campaign, orders might have risen.'
  expect(check(observation,answer,[observation])).toMatchObject({answer,unsupported:false})
})

it('checks an affirmative causal assertion inside the explanation of a decline',()=>{
  const answer='No, because the campaign caused the increase in orders.'
  rejected(check(observation,answer,[observation]),[observation])
  expect(check(cause,answer,[cause])).toMatchObject({answer,unsupported:false})
})

it.each(['This is disputed.','This has not been confirmed.','This was retracted.'])('checks an adjacent, explicit qualification: %s',qualification=>{
  const direct='The storm caused flooding.'
  const source=direct+' '+qualification
  rejected(check(source,direct,[direct]),[direct])
  expect(check(source,source,[source])).toMatchObject({answer:source,unsupported:false})
  const separate=direct+' The inspection report arrived. '+qualification
  expect(check(separate,direct,[direct])).toMatchObject({answer:direct,unsupported:false})
})

it('keeps a decimal quantity inside a causal clause',()=>{
  const observed='Picking errors fell by 18.5%. The lighting was upgraded.'
  const answer='Because of the lighting upgrade, picking errors fell by 18.5%.'
  rejected(check(observed,answer,[observed]),[observed])
  const direct='Picking errors fell by 18.5% because of the lighting upgrade.'
  expect(check(direct,answer,[direct])).toMatchObject({answer,unsupported:false})
})

const effectFirst='The cause of the increase in orders was the campaign.'
const actorFirst='The campaign was the cause of the increase in orders.'
const nominal=[effectFirst,actorFirst,
  'The root cause of the increase in orders is the campaign.',
  'The campaign is a cause of the increase in orders.']

it.each(nominal)('requires an evidenced directional pair for %s',answer=>{
  for(const action of ['ask','analyze','summarize']){
    rejected(groundResponse({answer,evidence:[{quote:observation}]},observation,action),[observation])
  }
  rejected(check(observation,'Orders rose in May.',[observation],answer),[observation])
  for(const quote of [cause,effectFirst,actorFirst]){
    expect(check(quote,answer,[quote])).toMatchObject({answer,unsupported:false})
    expect(check(answer,quote,[answer])).toMatchObject({answer:quote,unsupported:false})
  }
  rejected(check('The increase in orders caused the campaign.',answer,['The increase in orders caused the campaign.']),['The increase in orders caused the campaign.'])
})

it('requires the citation for a nominal claim to stand on its own',()=>{
  const source=cause+' '+independent
  rejected(groundResponse({answer:effectFirst,evidence:[{claim:effectFirst,quote:independent},{quote:cause}]},source,'ask'),[independent,cause])
  rejected(check('Hypothesis: '+effectFirst,effectFirst,[effectFirst]),[effectFirst])
  rejected(check(effectFirst+' This claim was retracted.',cause,[effectFirst]),[effectFirst])
  rejected(check(cause+' The campaign was not the cause of the increase in orders.',effectFirst,[cause]),[cause])
  expect(check(cause,cause,[cause],actorFirst)).toMatchObject({unsupported:false,rewrite:actorFirst})
})

it.each([
  'The cause of the increase in orders is unknown.',
  'The cause of the increase in orders is not known.',
  'The cause of the increase in orders remains unclear.',
  'We cannot establish the cause of the increase in orders.',
  'Was the campaign the cause of the increase in orders?',
  'The campaign might have been the cause of the increase in orders.',
  'The cause of the increase in orders may be the campaign.',
  'The campaign was not the cause of the increase in orders.',
  'The cause of the increase in orders was not the campaign.',
  'It is unclear whether the campaign was the cause of the increase in orders.',
  'Hypothesis: '+effectFirst,
])('preserves a non-affirmative statement without treating it as support: %s',answer=>{
  expect(check(observation,answer,[observation])).toMatchObject({answer,unsupported:false})
  rejected(check(answer,cause,[answer]),[answer])
})

it.each([
  'No, because the cause of the increase in orders was the campaign.',
  'The cause of the delay is unknown, but the campaign was the cause of the increase in orders.',
  'The campaign might have caused the increase in orders and the cause of the fall in margins was lower prices.',
  'The campaign was the cause of the increase in orders, but the reason for the delay is unknown.',
])('does not let a separate qualification hide an assertion: %s',answer=>{
  rejected(check(observation,answer,[observation]),[observation])
})

it('keeps qualification boundaries across conjunctions and line breaks',()=>{
  const mixed='The campaign might have caused the increase in orders, and the cause of the fall in margins was lower prices.'
  rejected(check(observation,mixed,[observation]),[observation])
  rejected(check('Hypothesis:\n'+effectFirst,effectFirst,[effectFirst]),[effectFirst])
  rejected(check('Hypothesis:\r\n'+actorFirst,cause,[actorFirst]),[actorFirst])
  rejected(check(observation,'The result is unknown because the campaign caused the increase in orders.',[observation]),[observation])
  rejected(check(observation,'The result is unknown because the cause of the increase in orders was the campaign.',[observation]),[observation])
})

it.each([
  'The main cause of the increase in orders was the campaign.',
  'The campaign was the primary cause of the increase in orders.',
  'Notably, the cause of the increase in orders was the campaign.',
  'Investigators found the cause of the increase in orders was the campaign.',
  'The causes of the increase in orders were the campaign and the discounts.',
])('inspects a causal attribution even with a modifier or lead-in: %s',answer=>{
  rejected(check(observation,answer,[observation]),[observation])
})

it('does not promote one contributing cause into the primary cause',()=>{
  const quote='The campaign was a cause of the increase in orders.'
  rejected(check(quote,'The root cause of the increase in orders was the campaign.',[quote]),[quote])
})

it.each([
  ['We are investigating the delay.','The cause of the delay is still being investigated.'],
  ['The invoice is payable tomorrow.','The invoice is due to be paid tomorrow.'],
  [observation,'The source does not state that the campaign caused the increase in orders.'],
  [observation,'The possible causes of the increase were the campaign and the discounts.'],
  ['Neither site had a control group.','Causation cannot be confirmed due to the lack of a control group.'],
  ['The report has not arrived.','The source does not state what the repeat test established because the report has not arrived.'],
  ['There was no comparison group.','The available comparison is limited because the evaluation had no comparison group.'],
  ['The logs disagree.','The result is ambiguous because the logs disagree.'],
])('retains a non-causal statement or limitation: %s',(source,answer)=>{
  expect(check(source,answer,[source])).toMatchObject({answer,unsupported:false})
})
