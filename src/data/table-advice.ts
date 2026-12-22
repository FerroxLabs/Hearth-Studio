import { identifier, measureUnits, number } from './analysis'
import type { Field } from './delimited'
import type { VisibleRange } from './links'
import { packedRowWithinLimit, scanRowReader } from './table-transfer'

const maxFieldLength = 1024
const maxHeaderLength = 128

function validField(field: Field | undefined): field is Field {
  return !!field && typeof field.value === 'string' && field.value.length <= maxFieldLength
    && Number.isSafeInteger(field.from) && Number.isSafeInteger(field.to)
    && field.from >= 0 && field.to >= field.from && field.to - field.from <= maxFieldLength
}

export function tableAdvice(range: VisibleRange, hidden: readonly number[] = []): {
  offset: number; column: string; record: number; inspected: number; total: number
} | undefined {
  const { table, sourceRows } = range
  if (range.empty || !Array.isArray(sourceRows) || sourceRows.length > table.rows.length
      || sourceRows.length < 3 || (range.rows && range.rows.length !== sourceRows.length)) return
  const width = table.header.length
  if (width < 2 || width > 32) return
  const names = new Set<string>()
  for (const field of table.header) {
    if (!validField(field) || field.value.length > maxHeaderLength
        || !field.value.trim() || /[^\p{L}\p{M}\p{N} _.,()/$€£%+#-]/u.test(field.value)) return
    const name = field.value.trim().toLowerCase()
    if (names.has(name)) return
    names.add(name)
  }

  const read = scanRowReader(table)
  const inspected = Math.min(sourceRows.length, 100)
  const seen = new Set<number>()
  const rows: Field[][] = []
  for (let i = 0; i < inspected; i++) {
    const id = sourceRows[i]
    if (!Number.isSafeInteger(id) || id < 1 || id > table.rows.length || seen.has(id)
        || (range.rows && range.rows[i] !== id) || !packedRowWithinLimit(table, id - 1, maxFieldLength)) return
    seen.add(id)
    const row = read(id - 1)
    if (!row || row.length !== width) return
    for (const field of row) if (!validField(field)) return
    rows.push(row)
  }

  for (let index = 0; index < width; index++) {
    const column = table.header[index].value
    if (identifier(column)) continue
    let blank = -1
    let units: string | undefined
    let count = 0
    for (let i = 0; i < rows.length; i++) {
      const value = rows[i][index].value.trim()
      if (!value) {
        if (blank < 0) blank = i
        continue
      }
      const parsed = number(value)
      if (!parsed || /^[+-]?[$€£]?0\d/.test(value) || (units !== undefined && parsed.units !== units)) {
        count = 0
        break
      }
      units = parsed.units
      count++
    }
    if (blank < 0 || count < 2) continue
    try {
      measureUnits(table, index, rows, units ?? '')
    } catch {
      continue
    }
    const offset = rows[blank][index].from
    if (hidden.includes(offset)) return
    return { offset, column, record: sourceRows[blank] + 1, inspected, total: sourceRows.length }
  }
}
