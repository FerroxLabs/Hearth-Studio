import { parseDelimited, scanDelimited, type DataTable, type Field } from './delimited'

export interface DataRange { column: string; first?: number; last?: number; filter?: string; rows?: number[]; rowKeys?: string[]; fields?: string[] }
export interface Sum { value: number; count: number; units: string; column: string }
const numeric = /^([+-]?)([$€£])?(\d+(?:\.\d+)?|\.\d+)(?:\s+([a-zA-Z%]+))?$/
export const number = (text: string) => {
  const match = text.trim().match(numeric)
  if (!match || (match[2] && match[4])) return undefined
  if (!match[2] && !match[4] && /^0\d/.test(match[3])) return undefined
  const value = Number(match[1] + match[3])
  return Number.isFinite(value) ? { value, units: match[2] ?? match[4] ?? '' } : undefined
}
const label = (name: string) => name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_.\s-]+/g, ' ').trim().toLowerCase()
export function identifier(name: string) {
  const words = label(name)
  return /^(?:year|month|day|quarter|week|period|date|store|branch|region|rate|ratio|percent|percentage)$/.test(words)
    || /\b(?:ids?|identifier|code|zip|postal|account|phone|sku|upc|ean|isbn|vin|barcode|serial|uuid|guid)\b/.test(words)
    || /(?:\b(?:number|no|key)|#)$/.test(words)
    || /^(?:user|customer|product|order|invoice|transaction|employee|item|record)id$/.test(words)
}

// A rate or percentage describes a relationship rather than an additive amount.
// Apply this to exploratory totals only, leaving existing explicit sum callers intact.
export function nonadditiveAnalysisMeasure(name: string, units = '') {
  return /%|\b(?:rates?|ratios?|percent(?:age)?s?|pct|bps|basis points?|per)\b/.test(label(name))
    || /%|\b(?:rates?|ratios?|percent(?:age)?s?|pct|bps|basis points?|per)\b/.test(label(units))
}

const unitError = 'The measure has missing values, invalid numbers or inconsistent units.'
const currencies = new Set(Intl.supportedValuesOf('currency'))
const measureAlias = (name: string) => name.replace(/ ([a-z]{3})$/, (suffix,code:string) =>
  currencies.has(code.toUpperCase()) ? '' : suffix)
export function measureUnits(table: DataTable, column: number, rows: DataTable['rows'], inline: string) {
  const measure = label(table.header[column].value)
  const alias = measureAlias(measure)
  const count = /\b(?:count|qty|quantity|units)\b/.test(measure)
  const money = /\b(?:amount|cost|price|spend|revenue|balance|sales|payment)\b/.test(measure)
  let units = inline
  for (const [index, field] of table.header.entries()) {
    const descriptor = label(field.value).match(/^(?:(.+) )?(currency(?: code)?|ccy|units?|uom|unit of measure(?:ment)?)$/)
    if (!descriptor) continue
    const [, owner, kind] = descriptor
    const currency = kind.startsWith('c')
    // A numeric Units column is a quantity, not a unit label.
    if (kind === 'units' && rows.every(row => number(row[index].value))) continue
    if (index === column) throw new Error('Choose a numeric measure.')
    if (owner && owner !== measure) {
      if (owner !== alias) continue
      // A descriptor for the base name may own a currency-suffixed measure.
      // When several measures share that alias, its ownership is ambiguous.
      if (table.header.some((field, index) => index !== column && measureAlias(label(field.value)) === owner))
        throw new Error(unitError)
    }
    if (!owner && (currency ? count : money && table.header.some(item => /^(currency(?: code)?|ccy)$/.test(label(item.value))))) continue
    const unit = (row: DataTable['rows'][number]) => {
      const value = row[index].value.trim()
      return currency ? value.toUpperCase() : value
    }
    const declared = unit(rows[0])
    if (!declared || rows.some(row => unit(row) !== declared)) throw new Error(unitError)
    if (!owner && count && /^(?:USD|EUR|GBP|JPY|CNY|AUD|CAD|CHF|THB|INR)$/i.test(declared)) continue
    const symbol = ({ USD: '$', EUR: '€', GBP: '£' } as Record<string, string>)[declared]
    if (units && units !== declared && units !== symbol) throw new Error(unitError)
    units ||= declared
  }
  return units
}

export function linkedSum(table: DataTable, range: DataRange, divisor = 1): Sum {
  const order = range.fields !== undefined ? boundOrder(table, range.fields) : undefined
  const col = table.header.findIndex(field => field.value === range.column)
  if (col < 0 || identifier(range.column)) throw new Error('Choose a numeric measure.')
  if (!Number.isFinite(divisor) || divisor <= 0) throw new Error('Enter a positive divisor.')
  const first = range.first ?? 1
  const last = range.last ?? table.rows.length
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last > table.rows.length || first > last) {
    throw new Error('Choose a valid data row range.')
  }
  let rows: DataTable['rows']
  if (range.rowKeys !== undefined) {
    if (!order || range.rows !== undefined || !Array.isArray(range.rowKeys))
      throw new Error('Selected source fields are unverified. Relink this value.')
    const remaining = new Set(range.rowKeys)
    const keys = new Set(range.rowKeys)
    const columns = order.filter(index => index !== col)
    rows = []
    for (const row of table.rows) {
      const key = rowKey(row, columns)
      if (!keys.has(key)) continue
      if (!remaining.delete(key)) throw new Error('Selected source rows are ambiguous. Relink this value.')
      rows.push(row)
    }
    if (remaining.size || rows.length !== range.rowKeys.length)
      throw new Error('Selected source rows changed or became ambiguous. Relink this value.')
  } else if (range.rows) {
    rows = range.rows.map(index => table.rows[index - 1])
    if (rows.some(row => !row)) throw new Error('Selected source rows changed. Select the rows again.')
  } else {
    const filter = range.filter?.toLowerCase()
    rows = table.rows.slice(first - 1, last).filter(row => !filter || row.some(field => field.value.toLowerCase().includes(filter)))
  }
  if (!rows.length) throw new Error('The selected range has no matching rows.')
  let total = 0
  let units: string | undefined
  for (const row of rows) {
    const parsed = number(row[col].value)
    if (!parsed || (units !== undefined && units !== parsed.units)) throw new Error(unitError)
    units = parsed.units
    total += parsed.value
  }
  if (!Number.isFinite(total)) throw new Error('The total is outside the supported numeric range.')
  return { value: total / divisor, count: rows.length, units: measureUnits(table, col, rows, units ?? ''), column: range.column }
}

function boundOrder(table: DataTable, fields: string[]) {
  const indexes = new Map(table.header.map((field,index) => [field.value,index]))
  if (!Array.isArray(fields) || fields.length !== table.header.length ||
      fields.some(name => typeof name !== 'string' || !name.trim() || !indexes.has(name)) ||
      new Set(fields.map(name => name.trim().toLowerCase())).size !== fields.length)
    throw new Error('Source columns changed or became ambiguous. Relink this value.')
  return fields.map(name => indexes.get(name)!)
}

function rowKey(row: DataTable['rows'][number], columns: number[]) {
  // Older readers expect a JSON array. A tagged key must never match one by accident.
  return JSON.stringify({ values: columns.map(index => row[index].value) })
}

export function pinSelectedRows(table: DataTable, range: DataRange): DataRange {
  if (range.rowKeys !== undefined) {
    linkedSum(table,range)
    return range
  }
  const fields = table.header.map(field => field.value)
  const order = boundOrder(table,fields)
  if (!range.rows) return { ...range, fields }
  const columns = order.filter(index => fields[index] !== range.column)
  const requested = range.rows.map(index => {
    const row = table.rows[index - 1]
    if (!row) throw new Error('Selected rows changed. Select the rows again.')
    return rowKey(row, columns)
  })
  if (new Set(requested).size !== requested.length) throw new Error('Selected source rows are ambiguous.')
  const pinned = { ...range, fields, rows: undefined, rowKeys: requested }
  linkedSum(table, pinned)
  return pinned
}

export function formatSum(value: number, units: string) {
  const rounded = String(Number(value.toFixed(2)))
  return /^[$€£]$/.test(units) ? units + rounded : [rounded, units].filter(Boolean).join(' ')
}

// The caller has already checked completeness, numeric syntax and units with
// linkedSum. Preserve decimal source precision without binary rounding artifacts.
function decimalSum(table: DataTable, column: number, comparison = false) {
  let scale = 0
  let sum = 0n
  const values: { value: bigint; scale: number }[] | undefined = comparison ? [] : undefined
  for (const row of table.rows) {
    const match = row[column].value.trim().match(numeric)!
    const [whole, fraction = ''] = match[3].split('.')
    const decimals = fraction.replace(/0+$/, '')
    const digits = (whole + decimals).replace(/^0+/, '') || '0'
    if (decimals.length > 324 || digits.length > 632)
      throw new Error('The measure exceeds supported decimal precision.')
    if (decimals.length > scale) {
      sum *= 10n ** BigInt(decimals.length - scale)
      scale = decimals.length
    }
    const value = (match[1] === '-' ? -1n : 1n) * BigInt(digits)
    sum += value * 10n ** BigInt(scale - decimals.length)
    values?.push({value, scale: decimals.length})
  }
  return {sum, scale, values}
}

function decimalText(value: bigint, scale: number) {
  const sign = value < 0n ? '-' : ''
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0')
  if (!scale) return sign + digits
  const fraction = digits.slice(-scale).replace(/0+$/, '')
  return sign + digits.slice(0, -scale) + (fraction ? '.' + fraction : '')
}

export function exactAnalysisTotal(table: DataTable, column: number) {
  const {sum, scale} = decimalSum(table, column)
  return decimalText(sum, scale)
}

// The mean is rounded half away from zero to two decimal places or the
// measure's source precision, whichever is greater. Comparisons use exact
// decimal order and preserve the extra half-unit precision of an even median.
export function exactAnalysisStatistics(table: DataTable, column: number, comparison = false) {
  const {sum, scale, values} = decimalSum(table, column, comparison)
  const count = BigInt(table.rows.length)
  const meanScale = Math.max(2, scale)
  const sign = sum < 0n ? -1n : 1n
  const rounded = sign * ((sum * sign * 10n ** BigInt(meanScale - scale) + count / 2n) / count)
  const result: { total: string; mean: string; median?: string; min?: string; max?: string; concentration?: { rows: number; total: string; share: string; tied: boolean } } = {
    total: decimalText(sum, scale), mean: decimalText(rounded, meanScale)
  }
  if (values) {
    const ordered = values.map(value => value.value * 10n ** BigInt(scale - value.scale))
    ordered.sort((left, right) => left < right ? -1 : left > right ? 1 : 0)
    const middle = Math.floor(ordered.length / 2)
    result.median = ordered.length % 2 ? decimalText(ordered[middle], scale)
      : decimalText((ordered[middle - 1] + ordered[middle]) * 5n, scale + 1)
    result.min = decimalText(ordered[0], scale)
    result.max = decimalText(ordered.at(-1)!, scale)
    if (ordered.length >= 10 && ordered[0] >= 0n && sum > 0n) {
      const rows = Math.ceil(ordered.length / 10)
      const cutoff = ordered.length - rows
      const top = ordered.slice(cutoff).reduce((total, value) => total + value, 0n)
      result.concentration = {
        rows, total: decimalText(top, scale),
        share: decimalText((top * 1000n + sum / 2n) / sum, 1),
        tied: ordered[cutoff] === ordered[cutoff - 1]
      }
    }
  }
  return result
}

function exactLabel(table: DataTable, column: number, units: string) {
  const value = exactAnalysisTotal(table, column)
  return /^[$€£]$/.test(units) ? units + value : [value, units].filter(Boolean).join(' ')
}

// Limit decoded cells before constructing the complete table. Worker isolation
// protects responsiveness; these limits also protect the worker's heap.
export function parseAnalysisTable(text: string, kind: string): DataTable {
  if (text.length > 24_000_000) throw new Error('Analyze supports up to 24 million characters. Choose a smaller scope.')
  let header: Field[] | undefined
  const rows: Field[][] = []
  let cells = 0
  const delimiter = scanDelimited(text, kind, row => {
    cells += row.length
    if (cells > 2_400_000 || row.length > 128 || rows.length > 300_000)
      throw new Error('Analyze supports up to 300,000 rows, 128 columns and 2.4 million cells. Choose a smaller scope.')
    if (!header) {
      if (row.some(field => field.value.length > 256)) throw new Error('Analyze supports column names up to 256 characters.')
      header = row
    }
    else rows.push(row)
  }, 128)
  if (rows.length > 300_000) throw new Error('Analyze supports up to 300,000 rows. Choose a smaller scope.')
  return { delimiter, header: header!, rows }
}

export function analyzeData(text: string, kind: string, sourceRows?: number[], sourceTable?:DataTable, evidence?:string[]) {
  try {
    // The grid already validated and parsed this revision. Preserve its view order.
    const table = sourceTable && sourceRows
      ? {...sourceTable, rows:sourceRows.map(n=>sourceTable.rows[n-1])} : parseAnalysisTable(text, kind)
    if (sourceRows && (sourceRows.length !== table.rows.length || !sourceRows.every(row => Number.isSafeInteger(row) && row > 0 && row < Number.MAX_SAFE_INTEGER) || new Set(sourceRows).size !== sourceRows.length || table.rows.some(row => !row))) {
      return 'The source rows changed. Select the rows again.'
    }
    const rowNumbers = table.rows.map((_, index) => (sourceRows?.[index] ?? index + 1) + 1)
    let evidenceCharacters = 0
    function references(numbers:number[],label:string,compact=false){
      if ((compact||numbers.length>12) && numbers.length>1 && numbers.every((n,i)=>n===numbers[0]+i))
        return numbers[0]+'–'+numbers.at(-1)
      if(numbers.length<=12)return numbers.join(', ')
      const list = numbers.join(', ')
      if(!evidence || evidenceCharacters + list.length > 2_000_000)
        return numbers.slice(0,3).join(', ')+' … '+numbers.at(-1)+' · '+numbers.length+' rows · full row list omitted'
      evidenceCharacters += list.length + label.length
      evidence.push(label+' · '+numbers.length+' rows\n'+list)
      return numbers.slice(0,3).join(', ')+' … '+numbers.at(-1)+' · '+numbers.length+' rows · list '+evidence.length
    }
    const reference = references(rowNumbers,'Included records',true)
    const groups = new Map<string, number[]>()
    for (const [index, row] of table.rows.entries()) {
      const key = JSON.stringify(row.map(field => field.value))
      const occurrences = groups.get(key)
      if (occurrences) occurrences.push(rowNumbers[index])
      else groups.set(key, [rowNumbers[index]])
    }
    const duplicates = [...groups.values()].filter(rows => rows.length > 1)
    const output = [`${table.rows.length} data rows across ${table.header.length} columns.`,
      `Duplicate rows beyond the first: ${table.rows.length - groups.size}.`]
    const details:string[] = []
    for (const rows of duplicates.slice(0,50)) details.push(`Matching rows: ${references(rows,'Matching records')}.`)
    if (duplicates.length > 50) details.push(`${duplicates.length - 50} additional matching record sets omitted.`)
    const category = table.header.findIndex((field, index) =>
      (!identifier(field.value) || label(field.value) === 'region') && /\b(?:category|group|department|type|region|status)\b/.test(label(field.value))
      && table.rows.some(row => !!row[index].value && !number(row[index].value)))
    const categoryGroups = new Map<string, { row: DataTable['rows'][number]; index: number }[]>()
    let groupLimit = false
    if (category >= 0) {
      for (const [rowIndex, row] of table.rows.entries()) {
        const name = row[category].value
        const members = categoryGroups.get(name)
        const entry = { row, index: rowNumbers[rowIndex] }
        if (members) members.push(entry)
        else categoryGroups.set(name, [entry])
        if (categoryGroups.size > 50 || name.length > 256) {
          groupLimit = true
          categoryGroups.clear()
          break
        }
      }
    }
    if (groupLimit) output.push(`${table.header[category].value}: subgroup totals omitted (more than 50 distinct groups or a group label longer than 256 characters).`)
    let groupLines = 0
    for (const [index, field] of table.header.entries()) {
      const missing = table.rows.flatMap((row, rowIndex) => row[index].value.trim() ? [] : [rowNumbers[rowIndex]])
      if(missing.length)details.push(`${field.value}: ${missing.length} missing (rows ${references(missing,field.value+' missing')}).`)
      if (nonadditiveAnalysisMeasure(field.value)) {
        output.push(`${field.value}: no total. Rates, ratios and percentages are nonadditive.`)
        continue
      }
      try {
        const total = linkedSum(table, { column: field.value })
        if (nonadditiveAnalysisMeasure(field.value, total.units)) {
          output.push(`${field.value}: no total. Rates, ratios and percentages are nonadditive.`)
          continue
        }
        output.push(`${field.value} total: ${exactLabel(table, index, total.units)} (rows ${reference}).`)
        if (table.rows.length>=20) {
          let min=Infinity, max=-Infinity, low=0, high=0
          for(let i=0;i<table.rows.length;i++){
            const value=number(table.rows[i][index].value)!.value
            if(value<min){min=value;low=i}
            if(value>max){max=value;high=i}
          }
          if(min!==max)output.push('Highest '+field.value+': '+table.rows[high][index].value+' (row '+rowNumbers[high]+'). Lowest: '+table.rows[low][index].value+' (row '+rowNumbers[low]+').')
        }
        if (category >= 0 && category !== index && categoryGroups.size && groupLines + categoryGroups.size > 200) {
          output.push(`${field.value}: subgroup totals omitted (report limit of 200 subgroup totals).`)
        } else if (category >= 0 && category !== index) {
          groupLines += categoryGroups.size
          for (const [name, members] of categoryGroups) {
            const subgroup = { ...table, rows: members.map(entry => entry.row) }
            const subtotal = linkedSum(subgroup, { column: field.value })
            output.push(`${table.header[category].value} ${name === '(blank)' ? JSON.stringify(name) : name || '(blank)'}: ${exactLabel(subgroup, index, subtotal.units)} ${field.value} (rows ${references(members.map(entry => entry.index),name+' · '+field.value)}) · ${members.length} ${members.length===1?'record':'records'}.`)
          }
        }
      } catch (error) {
        if (error instanceof Error && (error.message === unitError || error.message.includes('supported decimal precision') || error.message.includes('supported numeric range')) && table.rows.some(row => number(row[index].value))) {
          output.push(field.value + ': no total. ' + error.message)
        }
      }
    }
    if(evidence && details.length>12){
      evidence.push(details.join('\n'))
      output.push('Duplicate and missing values · list '+evidence.length)
    }else for(const detail of details)output.push(detail)
    return output.join('\n')
  } catch (error) { return (error as Error).message }
}

function time(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})(?:-(\d{2}))?$/)
  if (!match) return undefined
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  if (month < 1 || month > 12 || year < 100) return undefined
  if (!match[3]) return { type: 'month', index: year * 12 + month - 1 }
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCDate() !== day || date.getUTCMonth() + 1 !== month) return undefined
  return { type: 'day', index: date.getTime() / 86400000 }
}

function fit(values: number[]) {
  const xMean = (values.length - 1) / 2
  const yMean = values.reduce((sum, value) => sum + value, 0) / values.length
  let covariance = 0, variance = 0
  for (const [index, value] of values.entries()) {
    covariance += (index - xMean) * (value - yMean)
    variance += (index - xMean) ** 2
  }
  const slope = covariance / variance
  return (index: number) => yMean + slope * (index - xMean)
}

interface ForecastPoint { period: string; value: number }
export interface Forecast {
  field: string
  units: string
  observed: ForecastPoint[]
  estimates: ForecastPoint[]
  error: number
}

export function forecastSeries(text: string, kind: string): Forecast | string {
  try {
    const table = parseDelimited(text, kind)
    const { rows, header } = table
    if (rows.length < 6) return 'Provide at least six complete, equally spaced periods.'
    const allDates = header.map((_, index) => rows.map(row => time(row[index].value)))
    const eligibleDates = allDates.filter(column => column.every(value => value && value.type === column[0]?.type))
    if (eligibleDates.length !== 1) return 'Choose one time column with complete YYYY-MM or YYYY-MM-DD values.'
    const periods = eligibleDates[0].map(date => date!)
    const step = periods[1].index - periods[0].index
    if (step <= 0 || periods.some((date, index) => index > 0 && date.index - periods[index - 1].index !== step)) {
      return 'Use equally spaced, distinct periods in chronological order. Check for gaps and duplicates.'
    }
    const measures = header.flatMap((field, index) => {
      if (identifier(field.value)) return []
      const parsed = rows.map(row => number(row[index].value))
      if (!parsed.every(value => value && value.units === parsed[0]?.units)) return []
      const units = measureUnits(table, index, rows, parsed[0]!.units)
      return [{ field: field.value, units, values: parsed.map(value => value!.value) }]
    })
    if (measures.length !== 1) return 'Choose one complete numeric measure with consistent units.'
    const { field, units, values } = measures[0]
    const projection = fit(values)
    const error = Math.abs(fit(values.slice(0, -1))(values.length - 1) - values.at(-1)!)
    const dateLabel = (index: number) => periods[0].type === 'month'
      ? `${Math.floor(index / 12)}-${String(index % 12 + 1).padStart(2, '0')}`
      : new Date(index * 86400000).toISOString().slice(0, 10)
    const observed = values.map((value, index) => ({ period: dateLabel(periods[index].index), value }))
    const estimates = [1, 2, 3].map(offset => ({
      period: dateLabel(periods.at(-1)!.index + step * offset),
      value: projection(values.length + offset - 1),
    }))
    if (!Number.isFinite(error) || estimates.some(point => !Number.isFinite(point.value))) {
      return 'The forecast is outside the supported numeric range.'
    }
    return { field, units, observed, estimates, error }
  } catch (error) { return (error as Error).message }
}

export function extrapolate(text: string, kind: string) {
  const result = forecastSeries(text, kind)
  if (typeof result === 'string') return result
  const { field, units, observed, estimates, error } = result
  const label = (point: ForecastPoint) => `${point.period}  ${formatSum(point.value, units)}`
  return [`Linear estimate if the trend continues · ${field}`, ...estimates.map(point => label(point) + ' estimate'),
    `Held-out absolute error: ${formatSum(error, units)}.`,
    'Least-squares line with intercept and equally spaced periods. Values rounded to two decimal places.',
    ...observed.map(point => label(point) + ' observed')].join('\n')
}
