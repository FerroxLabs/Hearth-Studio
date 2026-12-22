import { expect, test } from 'vitest';
import { groundResponse } from '../src/intelligence';
import { resultText, resultCsv, resultMarkdown, resultTable, type CopilotResult } from '../src/results';

const source = 'Maya will send the draft by 12 May. Leo will check the figures. The budget is $840.';
const request = { id: 'doc', revision: 4, name: 'Draft.md', scopeId: 'doc:4', text: source, label: 'Selection', kind: 'Extract', question: '', fileKind: 'md' };

test('extracts only alternatives grounded in the captured revision', () => {
  const parsed = groundResponse({
    answer: 'Extracted records.', evidence: [], tasks: [],
    presets: {
      People: [{ value: 'Maya', quote: 'Maya will send the draft by 12 May.' }, { value: 'Lin', quote: 'Leo will check the figures.' }],
      Dates: [{ value: '12 May', quote: 'Maya will send the draft by 12 May.' }],
      Amounts: [{ value: '$840', quote: 'The budget is $840.' }],
    },
  }, source, 'extract');
  const result: CopilotResult = { request, ...parsed, generated: true };
  expect(resultTable(result, 'People')?.rows.map(row => row.values[0])).toEqual(['Maya']);
  expect(resultTable(result, 'Dates')?.rows.map(row => row.values[0])).toEqual(['12 May']);
  expect(resultTable(result, 'Amounts')?.rows.map(row => row.values[0])).toEqual(['$840']);
  expect(parsed.unsupported).toBe(true);
});

test('extract preserves selected table text and serializes formula-like fields as data', () => {
  const result: CopilotResult = {
    request: { ...request, fileKind: 'tsv', text: 'Name\tCost\n0012\t=1+1\n"two\nlines"\t5' },
    answer: '', quotes: [], generated: false, unsupported: false,
  };
  const table = resultTable(result, 'Tasks')!;
  expect(table.rows.map(row => row.values[0])).toEqual(['0012', 'two\nlines']);
  expect(resultCsv(table)).toBe("Name,Cost\r\n0012,'=1+1\r\n\"two\nlines\",5");
  expect(resultCsv({ headers: ['Item'], rows: [{ values: ['  @text'] }, { values: ['ordinary'] }] }))
    .toBe("Item\r\n'  @text\r\nordinary");
});

test('table insertion serializes Markdown cell punctuation as text', () => {
  expect(resultMarkdown({ headers: ['Task'], rows: [{ values: ['Line | <b>\n*Title*'] }] }))
    .toBe('| Task |\n| --- |\n| Line &#124; &#60;b&#62; &#42;Title&#42; |');
});

test('standalone analysis includes its numbered source row lists',()=>{
  const answer='Ferry total (list 1).'
  expect(resultText({answer})).toBe(answer)
  expect(resultText({answer,rowEvidence:['Ferry\n2, 5, 7']})).toBe(answer+'\n\nList 1 · Ferry\n2, 5, 7')
})
