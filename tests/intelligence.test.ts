import { expect, it } from 'vitest';
import { groundResponse } from '../src/intelligence';

const exemplar = 'Maya will send the draft by 12 May. Leo will check the figures. The launch was not approved. The budget remains $840.';

it('retains supported summary facts and exact supporting passages', () => {
  const answer = 'The launch was not approved and the budget remains $840.';
  const quotes = ['The launch was not approved.', 'The budget remains $840.'];
  expect(groundResponse({ answer, evidence: quotes.map(quote => ({ quote })) }, exemplar, 'summarize'))
    .toMatchObject({ answer, quotes, unsupported: false });
});

it('uses only the supplied selection to verify dates and claims', () => {
  const selection = exemplar.split('. ')[0] + '.';
  const response = { answer: 'The budget remains $840.', evidence: [{ quote: 'The budget remains $840.' }] };
  expect(groundResponse(response, selection, 'summarize')).toMatchObject({ quotes: [], unsupported: true });
});

it('provides two explicit tasks and leaves an unknown date blank', () => {
  const tasks = [
    { task: 'send the draft', owner: 'Maya', date: '12 May', quote: 'Maya will send the draft by 12 May.' },
    { task: 'check the figures', owner: 'Leo', date: '', quote: 'Leo will check the figures.' },
  ];
  expect(groundResponse({ answer: 'Here are the tasks.', evidence: [], tasks }, exemplar, 'extract'))
    .toMatchObject({ tasks, unsupported: false });
  const invented = { ...tasks[1], owner: 'Ana', date: '2026' };
  const result = groundResponse({ answer: 'Here are the tasks.', evidence: [], tasks: [invented] }, exemplar, 'extract');
  expect(result.tasks).toEqual([{ ...tasks[1], owner: '' }]);
  expect(result.unsupported).toBe(true);
});

it('flags unsupported numbers and withholds unsupported rewrites', () => {
  const evidence = [{ quote: 'The budget remains $840.' }];
  expect(groundResponse({ answer: 'Update prepared.', evidence, rewrite: 'The budget is $850.' }, exemplar, 'ask'))
    .toMatchObject({ unsupported: true, rewrite: undefined });
  expect(groundResponse({ answer: '$850 total.', evidence }, exemplar, 'analyze').unsupported).toBe(true);
  expect(groundResponse({ answer: 'Update prepared.', evidence, rewrite: 'Budget: $840.' }, exemplar, 'ask').rewrite)
    .toBe('Budget: $840.');
  expect(groundResponse({ answer: 'Draft reviewed.', evidence, rewrite: 'Budget: $840.' }, exemplar, 'summarize').rewrite)
    .toBeUndefined();
});

it('pairs answer fragments with exact passages and flags invented pairings', () => {
  const answer = 'The launch was not approved. The budget is $840.';
  const quote = 'The budget remains $840.';
  const entry = { claim: 'The budget is $840.', quote };
  const evidence = [entry, { claim:'The budget is $850.', quote }, { claim:entry.claim, quote:'The launch was not approved.' }];
  expect(groundResponse({answer,evidence},exemplar,'analyze')).toMatchObject({ citations:[entry], unsupported:true });
});

it.each([
  ['The launch was not approved.', 'The launch was approved.'],
  ['The launch was **not approved**.', 'The launch was approved.'],
  ['The board did not approve the launch.', 'The board approved the launch.'],
  ['Approval has been withdrawn. Do not launch.', 'The launch was approved.'],
  ['The launch was approved.', 'The launch was not approved.'],
  ['Approval was withheld.', 'Approval was granted.'],
])('withholds an answer contradicting its decision evidence: %s', (quote,answer) => {
  const result=groundResponse({answer,evidence:[{claim:answer,quote}],rewrite:answer},quote,'ask')
  expect(result).toMatchObject({unsupported:true,decisionConflict:true,quotes:[quote],citations:[]})
  expect(result.answer).not.toContain(answer)
  expect(result.rewrite).toBeUndefined()
})

it('detects a dropped negation around a clipped quote and ignores other source scopes',()=>{
  const evidence=[{quote:'approved.'}]
  const answer='The launch was approved.'
  expect(groundResponse({answer,evidence},'The launch was not approved.','summarize').decisionConflict).toBe(true)
  expect(groundResponse({answer,evidence},'The launch was approved.','summarize').unsupported).toBe(false)
})

it('flags an omitted withdrawal in mixed evidence without suppressing an accurate chronology',()=>{
  const earlier='Dispatch approved the launch.'
  const later='Approval was withdrawn.'
  const source=earlier+'\n'+later
  const evidence=[{quote:earlier},{quote:later}]
  expect(groundResponse({answer:earlier,evidence},source,'summarize').decisionConflict).toBe(true)
  expect(groundResponse({answer:source,evidence},source,'summarize').unsupported).toBe(false)
  expect(groundResponse({answer:'Was this approved?',evidence:[{quote:later}]},later,'ask').unsupported).toBe(false)
})

it.each(['was declined','has not been approved','hasn’t yet been approved',"wasn't approved",'was rejected','was refused'])('recognizes a launch that %s',status=>{
  const quote='The launch '+status+'.'
  const evidence=[{quote}]
  expect(groundResponse({answer:'The launch was approved.',evidence},quote,'ask').decisionConflict).toBe(true)
  expect(groundResponse({answer:'The launch was not approved.',evidence},quote,'ask').unsupported).toBe(false)
})

it('keeps an independently cited budget approval separate from a launch decision',()=>{
  const approved='The budget was approved.'
  const refused='The launch was not approved.'
  const evidence=[{quote:approved,claim:approved},{quote:refused}]
  const result=groundResponse({answer:approved,evidence,rewrite:approved},approved+' '+refused,'ask')
  expect(result).toMatchObject({answer:approved,rewrite:approved,unsupported:false})
})

it('does not let one matching fragment mask an uncited reversal or ignored withdrawal',()=>{
  const quote='The budget was approved.'
  for(const other of ['The launch was not approved.', 'Approval was withdrawn.']){
    const evidence=[{quote,claim:quote},{quote:other}]
    const answer=other.startsWith('Approval')?quote:quote+' The launch was approved.'
    expect(groundResponse({answer,evidence},quote+' '+other,'summarize').decisionConflict).toBe(true)
  }
})

it('does not treat a decline in sales as rejection of a launch',()=>{
  const quote='Sales declined. The launch was approved.'
  expect(groundResponse({answer:'The launch was approved.',evidence:[{quote}]},quote,'ask').unsupported).toBe(false)
})

it.each(['No approval was granted.', 'Approval was not granted.', 'The launch remains unapproved.'])('keeps a negative decision negative: %s',quote=>{
  const evidence=[{quote}]
  expect(groundResponse({answer:'The launch was approved.',evidence},quote,'ask').decisionConflict).toBe(true)
  expect(groundResponse({answer:'The launch was not approved.',evidence},quote,'ask').unsupported).toBe(false)
})
