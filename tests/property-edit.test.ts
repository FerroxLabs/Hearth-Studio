import { expect, test } from 'vitest'
import { editableProperties, changeProperties } from '../src/property-edit'

test('edits only the requested scalar ranges and keeps mixed line endings and comments', () => {
  const text = "\uFEFF---\r\ntitle:  'Joe''s map'  # owner\nrank: 4\r\nactive: true\nrelated: \"[[Log#Start]]\" # link\n---\r\ntitle: Joe"
  expect(editableProperties(text).map(f => f.value)).toEqual(["Joe's map","4","true","[[Log#Start]]"])
  expect(changeProperties(text,new Map([['title',"Lee's map"],['rank','5'],['active','false'],['related','[[Note]]']]))).toBe(
    text.replace("Joe''s","Lee''s").replace('rank: 4','rank: 5').replace('true','false').replace('Log#Start','Note'))
  expect(()=>changeProperties(text,new Map([['rank','oops']]))).toThrow('number')
})

test('skips nested, multiline and collection data, quotes punctuation in new strings', () => {
  const text = '---\nparent:\n  title: untouched\naliases: [One, Two]\nnotes: |\n  chapter: first\nname: Mary\n  Jones\nstate: draft # keep\n---\n# Body'
  expect(editableProperties(text).map(f=>f.key)).toEqual(['state'])
  expect(changeProperties(text,new Map([['state','final: #1'],['title','bad']]))).toBe(text.replace('draft','"final: #1"'))
})

test('rejects ambiguous, duplicate and unclosed fields', () => {
  for(const content of ['title: Body', '---\nname: X', '---\na: one\na: two\n---', '---\na: [\nb: test\n]\n---', '---\na: "open\nb: test\n---']) {
    expect(editableProperties(content)).toEqual([])
  }
})
