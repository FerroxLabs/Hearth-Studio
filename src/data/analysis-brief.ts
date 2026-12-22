import { exactAnalysisStatistics, identifier, linkedSum, nonadditiveAnalysisMeasure, parseAnalysisTable } from './analysis'

export interface AggregatePreview {
  count: number
  excluded: number
  scattered: boolean
  fields: {
    name: string
    populated: number
    total?: string
    mean?: string
    median?: string
    min?: string
    max?: string
    concentration?: { rows: number; total: string; share: string; tied: boolean }
    unit?: string
    unitHint?: string
    reason?: string
  }[]
}

// Numeric aggregates only. Selected field labels, units and source record
// references are visible in the brief before the caller can approve sending it.
export function aggregateBriefWithPreview(text: string, kind: string, columns: readonly string[], sourceRows?: readonly number[], comparison = false) {
  const table = parseAnalysisTable(text, kind)
  const count = table.rows.length
  if (count < 2) throw new Error('Choose at least two records for an aggregate brief.')
  if (sourceRows && (sourceRows.length !== count || new Set(sourceRows).size !== count ||
      sourceRows.some(row => !Number.isSafeInteger(row) || row < 1 || row >= Number.MAX_SAFE_INTEGER)))
    throw new Error('The source rows changed. Select the rows again.')
  if (!columns.length || columns.length > 20 || new Set(columns).size !== columns.length ||
      columns.some(name => !table.header.some(field => field.value === name)))
    throw new Error('Choose up to 20 current source columns for this brief.')
  const indexes = columns.map(name => table.header.findIndex(field => field.value === name))
  const selected = { ...table, header: indexes.map(i => table.header[i]), rows: table.rows.map(row => indexes.map(i => row[i])) }
  const rows = sourceRows ?? Array.from({ length: count }, (_, index) => index + 1)
  // Compact inclusive ranges use original spreadsheet record numbers, including
  // the header. For scattered selections disclose only the count rather than
  // sending a long list of identifiers. All rows still contribute.
  const ranges: string[] = []
  for (let i = 0; i < rows.length;) {
    const first = rows[i++] + 1
    let last = first
    while (i < rows.length && rows[i] + 1 === last + 1) { last++; i++ }
    ranges.push(first === last ? String(first) : `${first}–${last}`)
    if (ranges.length > 100) break
  }
  const preview: AggregatePreview = { count, excluded: table.header.length - columns.length, scattered: ranges.length > 100, fields: [] }
  const lines = [
    'Local aggregate brief · all selected records, no sampling',
    `Source records (header is row 1): ${ranges.length>100?'scattered selection, record numbers omitted':ranges.join(', ')} · ${count} records`,
    `Checked columns: ${JSON.stringify(columns)}. ${table.header.length - columns.length} other columns excluded.`,
    'Only complete, compatible numeric measures have totals. No group labels or row values included. Totals use exact decimal addition.'
  ]
  for (const [index, column] of columns.entries()) {
    const missing = selected.rows.reduce((n, row) => n + Number(!row[index].value.trim()), 0)
    const field: AggregatePreview['fields'][number] = { name: column, populated: count - missing }
    preview.fields.push(field)
    const coverage = `${field.populated}/${count} nonblank`
    if (identifier(column) || nonadditiveAnalysisMeasure(column)) {
      field.reason = 'identifier or nonadditive field; no total.'
      lines.push(`${JSON.stringify(column)} · ${coverage} · ${field.reason}`)
      continue
    }
    try {
      const total = linkedSum(selected, { column })
      const checked = linkedSum(table, { column })
      if (total.units !== checked.units) throw new Error('Additional unit information is required.')
      if (nonadditiveAnalysisMeasure(column, total.units)) {
        field.reason = 'nonadditive unit; no total.'
        lines.push(`${JSON.stringify(column)} · ${coverage} · ${field.reason}`)
        continue
      }
      if (total.units.length > 40) throw new Error('Unsupported unit label.')
      Object.assign(field, exactAnalysisStatistics(selected, index, comparison))
      if (total.units) field.unit = total.units
      else field.unitHint = column.endsWith('_USD') ? 'USD from column name' : undefined
      lines.push(`${JSON.stringify(column)} · ${coverage} · total ${field.total} · unit ${JSON.stringify(field.unit ?? field.unitHint ?? 'unspecified')}`)
    } catch {
      field.reason = 'no total (invalid/incomplete measure, incompatible units or unchecked unit information).'
      lines.push(`${JSON.stringify(column)} · ${coverage} · ${field.reason}`)
    }
  }
  const brief = lines.join('\n')
  if (brief.length > 8_000) throw new Error('The aggregate brief exceeds 8,000 characters. Choose fewer columns or a more compact scope.')
  return { brief, preview }
}

export function aggregateBrief(text: string, kind: string, columns: readonly string[], sourceRows?: readonly number[]) {
  return aggregateBriefWithPreview(text, kind, columns, sourceRows).brief
}
