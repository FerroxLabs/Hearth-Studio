import {it,expect} from 'vitest'
import {localOverview} from '../src/overview'
it('extracts explicit markers with line numbers, ignoring code, metadata and completed items',()=>{
  const text=['---','Decision: not content','---','~~~','Question: ignore','~~~','    - [ ] ignore','- [x] done','- [ ] Call Jo','Decision: defer','Open question: who?','Decision: defer'].join('\r\n')
  expect(localOverview(text)).toMatchObject({tasks:1,questions:1,decisions:2,partial:false,skipped:0})
  expect(localOverview(text).entries.map(e=>e.line)).toEqual([9,10,11,12])
})
it('discloses bounded coverage, ignores cut lines and caps excerpts',()=>{
  const text='Question: '+ 'z'.repeat(500)+'\n'+'- [ ] task\n'.repeat(9)+'Decision: '+'a'.repeat(250000)
  const result=localOverview(text)
  expect(result).toMatchObject({partial:true,tasks:9,decisions:0,questions:1,skipped:2})
  expect(result.entries).toHaveLength(8)
})
it('keeps nested tasks and text after inline backticks and a thematic break',()=>{
  const result=localOverview(['---','Title','```sample```','- Plan','    - [ ] Call','\t- [ ] Write','Question: Why?','    - [ ] code'].join('\n'))
  expect(result.entries.map(e=>e.line)).toEqual([5,6,7])
})

import {decisionPassages} from '../src/decision-passages'
it('keeps the final reversal beyond the idle scan and reports omissions',()=>{
  const prefix=Array.from({length:199},(_,i)=>'## Page '+(i+1)+'\r\nDecision: approved.\r\n'+'Text. '.repeat(240)).join('\r\n')
  const reversal='Approval has been withdrawn. Do not launch.'
  const source=[prefix,'## Page 200',reversal,'~~~','Launch approved.','~~~'].join('\r\n')
  expect(localOverview(source).partial).toBe(true)
  const result=decisionPassages(source)
  expect(result.total).toBe(200)
  expect(result.matches).toHaveLength(8)
  expect(result.matches.at(-1)).toMatchObject({line:599,section:'Page 200',text:reversal})
  expect(result.matches[0].line).toBe(2)
})
it('refuses oversized text and excludes metadata, code and partial quotes',()=>{
  expect(decisionPassages('Approved. '+'x'.repeat(2000001)).complete).toBe(false)
  const result=decisionPassages('---\nDecision: yes\n---\n    Approved\nDecision: '+'x'.repeat(900)+'\nRejected.\n```js\nDecision: yes')
  expect(result.total).toBe(2)
  expect(result.unclosed).toBe(true)
  expect(result.matches[0].text).toBeNull()
  expect(result.matches[1].text).toBe('Rejected.')
})
it('includes nested decision bullets and a withdrawal after a leading thematic break',()=>{
  const result=decisionPassages('---\n- Notes\n    - Approval withdrawn.\n\nDo not launch.')
  expect(result.matches.map(m=>m.line)).toEqual([3,5])
})
