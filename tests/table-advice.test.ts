import { expect, it } from 'vitest'
import { parseDelimited } from '../src/data/delimited'
import type { VisibleRange } from '../src/data/links'
import { tableAdvice } from '../src/data/table-advice'
import { packedRowWithinLimit, packSource, unpackTable } from '../src/data/table-transfer'

function range(text: string, sourceRows?: number[], kind = 'csv'): VisibleRange {
  const table = parseDelimited(text, kind)
  return { table, sourceRows: sourceRows ?? table.rows.map((_, i) => i + 1), revision: 1, empty: false }
}

it('cites the first qualifying column and first blank in visible record order', () => {
  const input = range('Category,Amount,Quantity\r\n"first\nitem",0,2\r\nsecond,,\r\nthird,3,4\r\nfourth, ,')
  const selected = { ...input, rows: [4, 1, 2, 3], sourceRows: [4, 1, 2, 3] }
  const offset = input.table.rows[3][1].from
  expect(tableAdvice(selected)).toEqual({ offset, column: 'Amount', record: 5, inspected: 4, total: 4 })
  expect(tableAdvice(selected, [offset])).toBeUndefined()
  expect(tableAdvice({ ...input, sourceRows: [2, 1, 3] })).toMatchObject({ record: 3, column: 'Amount' })
})

it('requires two observed numbers, includes zero, excludes identifier and ambiguous measure values', () => {
  expect(tableAdvice(range('Label,Amount\na,0\nb,\nc,-2.5'))).toMatchObject({ record: 3 })
  expect(tableAdvice(range('Label,Amount\na,0\nb,\nc,0'))).toMatchObject({ record: 3 })
  expect(tableAdvice(range('Label,Amount\na,0\nb,\nc,1 kg'))).toBeUndefined()
  expect(tableAdvice(range('Label,Amount\na,0 kg\nb,\nc,1 kg'))).toMatchObject({ record: 3 })
  for (const column of ['Customer ID', 'Record number', 'SKU', 'Year']) {
    expect(tableAdvice(range(column + ',Label\n123,a\n,b\n456,c'))).toBeUndefined()
  }
  for (const value of ['01', '001 kg', '1e3', 'text', '$1', '']) {
    expect(tableAdvice(range('Label,Amount\na,0\nb,\nc,' + value))).toBeUndefined()
  }
  expect(tableAdvice(range('Label,Amount\na,0\nb,0\nc,0'))).toBeUndefined()
})

it('does not inspect rows outside the authorized sample or use an invalid scope', () => {
  const tableRange = range('Group,Amount\na,1\nb,\nc,0\nd,invalid')
  expect(tableAdvice({ ...tableRange, sourceRows: [3, 2, 1] })).toMatchObject({ record: 3, inspected: 3, total: 3 })
  for (const sourceRows of [undefined, [], [1, 1, 2], [0, 2, 3], [1, 2, 5], [1.5, 2, 3]]) {
    expect(tableAdvice({ ...tableRange, sourceRows })).toBeUndefined()
  }
  expect(tableAdvice({ ...tableRange, sourceRows: [1, 2, 3], empty: true })).toBeUndefined()
  expect(tableAdvice({ ...tableRange, sourceRows: [1, 2, 3], rows: [3, 2, 1] })).toBeUndefined()
  const malformed = range('Group,Amount\na,1\nb,\nc,0')
  malformed.table.rows[2].pop()
  expect(tableAdvice(malformed)).toBeUndefined()
})

it('bounds sample to 100 rows and skips widths above 32, unsafe headers and large fields', () => {
  const lines = Array.from({ length: 105 }, (_, i) => 'a,' + (i === 98 || i === 100 ? '' : i))
  const input = range(['Group,Amount', ...lines].join('\n'))
  expect(tableAdvice(input)).toMatchObject({ record: 100, inspected: 100, total: 105 })
  expect(tableAdvice({ ...input, sourceRows: [...Array.from({ length: 98 }, (_, i) => i + 1), 100, 102, 101] })).toBeUndefined()
  const header = Array.from({ length: 33 }, (_, i) => 'Amount ' + i)
  const row = Array(33).fill('1')
  const blank = ['', ...row.slice(1)]
  expect(tableAdvice(range([header, row, blank, row].map(fields => fields.join(',')).join('\n')))).toBeUndefined()
  for (const name of ['Amount\u202e', '<Amount>', 'A'.repeat(129)]) {
    expect(tableAdvice(range('Group,' + name + '\na,0\nb,\nc,2'))).toBeUndefined()
  }
  expect(tableAdvice(range('Group,Amount\na,0\nb,\n' + 'x'.repeat(1025) + ',2'))).toBeUndefined()
})

it('handles packed CSV and TSV in source view order and rejects oversized packed spans', async () => {
  for (const kind of ['csv', 'tsv']) {
    const delimiter = kind === 'csv' ? ',' : '\t'
    const source = [
      ['Group', 'Amount'],
      ['a', '0'],
      ['b', ''],
      ['c', '5'],
      ...Array.from({ length: 16400 }, () => ['a', '9']),
      ['"' + '""'.repeat(1025) + '"', '9'],
    ].map(fields => fields.join(delimiter)).join('\n')
    const table = (await unpackTable(source, packSource(source, kind)))!
    const selected = { table, revision: 1, empty: false, sourceRows: [16403, 2, 1, 3] }
    expect(tableAdvice(selected)).toMatchObject({ column: 'Amount', record: 3, inspected: 4, total: 4 })
    expect(packedRowWithinLimit(table, 16403, 1024)).toBe(false)
    expect(tableAdvice({ ...selected, sourceRows: [1, 2, 16404] })).toBeUndefined()
  }
})

it('checks sampled separate and measure-specific units against the same rules as Analyze', () => {
  expect(tableAdvice(range('Amount,Currency\n1,USD\n,USD\n2,EUR'))).toBeUndefined()
  expect(tableAdvice(range('Amount,Currency\n1,USD\n,\n2,USD'))).toBeUndefined()
  expect(tableAdvice(range('Amount,Currency\n$1,EUR\n,EUR\n$2,EUR'))).toBeUndefined()
  expect(tableAdvice(range('Amount,Currency\n1,USD\n,USD\n2,USD'))).toMatchObject({ column: 'Amount', record: 3 })
  expect(tableAdvice(range('Amount,Currency\n$1,USD\n,USD\n$2,USD'))).toMatchObject({ column: 'Amount', record: 3 })
  expect(tableAdvice(range('Amount,Amount Currency,Other Currency\n1,USD,EUR\n,USD,GBP\n2,USD,USD')))
    .toMatchObject({ column: 'Amount', record: 3 })
  expect(tableAdvice(range('Amount,Amount Currency,Other Currency\n1,USD,EUR\n,USD,EUR\n2,EUR,EUR')))
    .toBeUndefined()
  expect(tableAdvice(range('Weight,Weight Unit\n1,kg\n,kg\n2,kg'))).toMatchObject({ column: 'Weight', record: 3 })
  expect(tableAdvice(range('Weight,Weight Unit\n1,kg\n,kg\n2,g'))).toBeUndefined()
})
