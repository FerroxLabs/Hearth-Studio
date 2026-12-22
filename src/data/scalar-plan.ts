import { formatSum, linkedSum } from './analysis'
import type { DataTable } from './delimited'

// W4a is a local calculation over one already-authorized snapshot. No
// paths, persisted queries, evaluated expressions or positional row grants.
export interface ScalarSource { datasetId: string; revision: number; table: DataTable }
type Scope = { filter: string } | { key: string; ids: readonly string[] }
export type ScalarPlan = ({ op: 'sum'; column: string; divisor?: number } | { op: 'count' }) &
  { scope?: Scope; groupBy?: string }
interface Measure { value: number; units: string; formatted: string; count: number }
export interface ScalarResult extends Measure {
  datasetId: string
  revision: number
  plan: ScalarPlan
  schema: string[]
  groups: (Measure & { label: string })[]
  delta?: { baseline: number; value: number; formatted: string; percent: number | null }
}

function field(table: DataTable, name: string) {
  const index = table.header.findIndex(cell => cell.value === name)
  if (index < 0) throw Error('A required column changed. Confirm the column mapping.')
  return index
}

function resolve(table: DataTable, scope?: Scope) {
  if (scope === undefined) return table.rows
  if ('filter' in scope) {
    if (!scope.filter.trim() || Object.keys(scope).length !== 1) throw Error('Choose a nonempty filter.')
    const needle = scope.filter.trim().toLowerCase()
    return table.rows.filter(row => row.some(cell => cell.value.toLowerCase().includes(needle)))
  }
  const key = field(table, scope.key)
  const selected = new Set(scope.ids)
  if (!Array.isArray(scope.ids) || !selected.size || selected.size !== scope.ids.length ||
      scope.ids.some(id => typeof id !== 'string' || !id.trim())) throw Error('Choose distinct record IDs.')
  const seen = new Set<string>()
  const rows = table.rows.filter(row => {
    const id = row[key].value
    if (!selected.has(id)) return false
    if (seen.has(id)) throw Error('Selected record IDs are ambiguous.')
    seen.add(id)
    return true
  })
  if (seen.size !== selected.size) throw Error('Selected records are missing. Review this scope.')
  return rows
}

// W4a supports fixed-point inputs with at most two decimal places. Keep
// arithmetic exact until presentation and round half away from zero.
function hundredths(raw: string) {
  const digits = /^([+-]?)(?:[$€£])?(\d*)(?:\.(\d{1,2}))?(?:\s+[a-zA-Z%]+)?$/.exec(raw.trim())
  if (!digits || digits[2].length > 13 || (!digits[2] && !digits[3]))
    throw Error('Use values with up to 13 integer digits and two decimal places.')
  return (digits[1] === '-' ? -1n : 1n) * (BigInt(digits[2] || 0)*100n + BigInt((digits[3] || '').padEnd(2,'0')))
}

function bounded(value: bigint) {
  if (value > 999999999999999n || value < -999999999999999n)
    throw Error('The result exceeds the supported decimal range.')
  return Number(value)/100
}

function measure(table: DataTable, plan: ScalarPlan): Measure {
  const count = table.rows.length
  if (plan.op === 'count') return { value: count, formatted: String(count), count, units: 'records' }
  const column = field(table, plan.column)
  const divisor = plan.divisor ?? 1
  if (!Number.isSafeInteger(divisor) || divisor <= 0) throw Error('Choose a positive integer divisor.')
  // Share the D1 policy for identifiers, blanks, units and currencies.
  const { units } = linkedSum(table, { column: plan.column })
  let total = 0n
  for (const row of table.rows) total += hundredths(row[column].value)
  const sign = total < 0n ? -1n : 1n
  const value = bounded(sign * ((total*sign + BigInt(divisor)/2n) / BigInt(divisor)))
  return { value, formatted: formatSum(value, units), count, units }
}

function signature(plan: ScalarPlan) {
  const scope = plan.scope
  const range = !scope ? null : 'filter' in scope ? ['filter',scope.filter] : ['key',scope.key,[...scope.ids].sort()]
  return JSON.stringify([plan.op,plan.op==='sum' ? [plan.column,plan.divisor ?? 1] : null,plan.groupBy,range])
}

export function runScalar(source: ScalarSource, plan: ScalarPlan, previous?: ScalarResult): ScalarResult {
  const { datasetId, revision, table } = source
  if (!datasetId || !Number.isSafeInteger(revision) || revision < 0) throw Error('Choose an identified dataset revision.')
  if (plan.op !== 'count' && plan.op !== 'sum') throw Error('Choose count or sum.')
  const schema = table.header.map(cell => cell.value).sort()
  if (previous && (datasetId !== previous.datasetId || previous.revision >= revision ||
      signature(plan) !== signature(previous.plan) || JSON.stringify(schema) !== JSON.stringify(previous.schema)))
    throw Error('Baseline does not match this dataset, revision, scope or method.')
  const rows = resolve(table, plan.scope)
  if (!rows.length) throw Error('No matching rows. Check this scope.')
  const result: ScalarResult = { datasetId, revision, plan: structuredClone(plan), schema,
    ...measure({...table,rows},plan), groups:[] }
  if (plan.groupBy !== undefined) {
    const column = field(table, plan.groupBy)
    const groups = new Map<string,DataTable['rows']>()
    for (const row of rows) {
      const label = row[column].value
      if (!label.trim()) throw Error('Group values are missing.')
      if (!groups.has(label)) {
        if (groups.size >= 100) throw Error('Filter the data to 100 groups or fewer.')
        groups.set(label,[])
      }
      groups.get(label)!.push(row)
    }
    result.groups = Array.from(groups, ([label, group])=>({ label, ...measure({...table,rows:group},plan) }))
  }
  if (previous) result.delta=scalarDelta(previous,result)
  return result
}

export function scalarDelta(previous:Pick<Measure,'value'|'units'>,result:Measure) {
  if (previous.units !== result.units) throw Error('The source units changed. Choose a comparable baseline.')
  const baseline=previous.value
  const value=bounded(hundredths(String(result.value))-hundredths(String(baseline)))
  return {baseline,value,formatted:formatSum(value,result.units),
    percent:baseline===0?null:value/Math.abs(baseline)*100}
}
