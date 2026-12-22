import { expect, test } from 'vitest'
import { render } from 'svelte/server'
import { JSDOM } from 'jsdom'
import AnswerText from '../src/pilot/AnswerText.svelte'
import { answerBlocks, answerInline, answerSubtitle } from '../src/pilot/answer-blocks'

const plain = (text: string) => [{ kind: 'plain', text }]

test('simple answers remain a single literal block, including empty and multiline content', () => {
  for (const answer of ['', 'A single answer.', 'First line.\n\nSecond line.', '  Spaces\twithin text.\r\n'])
    expect(answerBlocks(answer)).toEqual(plain(answer))
})

test('explicit headings and lists preserve all spelling, numbering, and source whitespace', () => {
  const answer = '## Main finding\r\nThe meeting is Friday.\n\n- Review the draft.\r\n* Retain the original.\n7. Call Alice.\n2. Ask Bob.\n\n### Sources\nA precise quote.'
  const blocks = answerBlocks(answer)
  expect(blocks.map(block => block.kind)).toEqual(['heading', 'plain', 'list', 'plain', 'heading', 'plain'])
  expect(blocks[0].text).toBe('## Main finding\r\n')
  expect(blocks[2]).toEqual({kind:'list', text:'- Review the draft.\r\n* Retain the original.\n7. Call Alice.\n2. Ask Bob.\n', items:[
    '- Review the draft.\r\n','* Retain the original.\n','7. Call Alice.\n','2. Ask Bob.\n'
  ]})
  expect(blocks.map(block => block.text).join('')).toBe(answer)
})

test('fenced code stays literal and does not recognize heading or list syntax inside', () => {
  const code = '````ts\r\n  const text = "<script>alert(1)</script>";  \r\n\t# Literal comment\n- literal bullet\n```\n````\n'
  const answer = '## Example\n'+code+'- Next step.\n'
  const blocks = answerBlocks(answer)
  expect(blocks.map(block => block.kind)).toEqual(['heading','code','list'])
  expect(blocks[1].text).toBe(code)
  expect(blocks.map(block => block.text).join('')).toBe(answer)
  const unclosed = '~~~text\n\tIndented\n# This is still code\n'
  expect(answerBlocks(unclosed)).toEqual([{kind:'code',text:unclosed}])
})

test('escaped markup, inline code, URLs, monetary quantities and indented code remain literal', () => {
  const answer = String.raw`\# Escaped heading
\- Escaped list
[Click](https://example.invalid)
<img src="fixture.invalid" onerror="alert(1)">
&amp; &lt;script&gt;
`+'```inline```\n3.14 percent\n    # Indented literal\n\t1. Indented code\n'
  expect(answerBlocks(answer)).toEqual(plain(answer))
  expect(answerBlocks('    - Code\n    ## Comment\n')).toEqual(plain('    - Code\n    ## Comment\n'))
})

test('reply subtitles describe the task and context without asserting a result or evidence', () => {
  expect(answerSubtitle('Analyze','writing')).toBe('Findings from the reviewed writing')
  expect(answerSubtitle('Summarize','writing')).toBe('Summary of the reviewed writing')
  expect(answerSubtitle('Ask','vault')).toBe('Answer about the reviewed vault text')
  expect(answerSubtitle('Ask','table')).toBe('Answer about the reviewed table')
  expect(answerSubtitle('Extract','document')).toBe('Details from the reviewed text')
  expect(answerSubtitle('Extrapolate','table')).toBe('Estimates from the reviewed table')
})


test('very long structured replies fall back to one exact block', () => {
  const answer = '# Heading\n'.repeat(2001)
  expect(answerBlocks(answer)).toEqual(plain(answer))
})

test('rendering keeps the simple pre and structured content inert, with no hyperlinks or HTML', () => {
  const simple = 'One <script>danger()</script> & literal https://example.invalid'
  const rendered = (answer: string) => new JSDOM(render(AnswerText, {props:{answer,kind:'Ask',context:'writing'}}).body).window.document.body
  const plainBody = rendered(simple)
  expect(plainBody.querySelector(':scope > pre')?.textContent).toBe(simple)
  expect(plainBody.querySelector('script,a,img')).toBeNull()
  const code = '```html\n  <img src="foo" onerror="danger()">  \n\t<iframe src="https://example.invalid">\n```\n'
  const structuredBody = rendered('# Heading\n- [Click](https://example.invalid)\n'+code)
  expect(structuredBody.querySelector('h4')?.textContent).toBe('# Heading')
  expect(structuredBody.querySelector('li')?.textContent).toBe('- [Click](https://example.invalid)')
  expect(structuredBody.querySelector('pre')?.textContent).toBe(code)
  expect(structuredBody.querySelector('script,a,img,iframe')).toBeNull()
})


test('inline emphasis preserves exact text while leaving literal Markdown intact', () => {
  const literal = String.raw`\**escaped** ***literal*** `+'`**code**`    literal\n    **indented**\n**unmatched\n'
  const text = literal + '**First key** then **second**.'
  const spans = answerInline(text)
  expect(spans.map(span=>span.text).join('')).toBe(text)
  expect(spans.filter(span=>span.kind==='bold').map(span=>span.text)).toEqual(['**First key**','**second**'])
  expect(answerInline('**x**')).toEqual([{kind:'bold',text:'**x**'}])
  expect(answerInline('** spaced **')).toEqual([{kind:'plain',text:'** spaced **'}])
})

test('bold inside headings, list items and plain prose renders only inert text and retains markers', () => {
  const rendered = (answer: string) => new JSDOM(render(AnswerText, {props:{answer,kind:'Ask',context:'writing'}}).body).window.document.body
  const prose = 'A **key point** and **<img src=x onerror="danger()">**.'
  const plainBody = rendered(prose)
  expect(plainBody.querySelector('pre')?.textContent).toBe(prose)
  expect([...plainBody.querySelectorAll('pre strong')].map(node=>node.textContent)).toEqual(['key point','<img src=x onerror="danger()">'])
  const structuredBody = rendered('## **Important** finding\n- **Check** [link](https://example.invalid)\n```\n**code**\n```\n')
  expect(structuredBody.querySelector('h4 strong')?.textContent).toBe('Important')
  expect(structuredBody.querySelector('h4')?.textContent).toBe('## **Important** finding')
  expect(structuredBody.querySelector('li strong')?.textContent).toBe('Check')
  expect(structuredBody.querySelector('li')?.textContent).toBe('- **Check** [link](https://example.invalid)')
  expect(structuredBody.querySelector('.answer-code strong')).toBeNull()
  expect(structuredBody.querySelector('.answer-code')?.textContent).toBe('```\n**code**\n```\n')
  expect(plainBody.querySelector('img,script,a')).toBeNull()
  expect(structuredBody.querySelector('img,script,a')).toBeNull()
})
