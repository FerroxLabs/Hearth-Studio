import { runScalar, scalarDelta, type ScalarPlan, type ScalarResult } from '../data/scalar-plan'
import type { DataTable } from '../data/delimited'
import type { TypeChoices } from '../data/explore'

export interface CheckInput {
  token?:string; tabKey?: object; path?: string | null; kind: string; revision: number
  table: DataTable; overrides: TypeChoices; restricted: boolean; text: string
}
interface Kept {
  path: string
  kind: string
  bindings: string
  result: ScalarResult
}

// Only the active tab object can address a check. The result holds scalar
// values and grouped labels, never a grid, source text, or grant.
const kept = new WeakMap<object, Kept>()
const ids = new WeakMap<object, string>()

function bindings(input: CheckInput) {
  return JSON.stringify(input.table.header.map((cell,i)=>[cell.value,input.overrides[i] ?? 'auto'])
    .sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0))
}

export function blocked(input: CheckInput) {
  if (!input.path || !input.tabKey) return 'Save the table to a file before checking totals.'
  if (input.restricted) return 'Clear filters and row selections to check the full dataset.'
  if (input.table.rows.length > 100000 || input.table.rows.length * input.table.header.length > 1200000 ||
      input.text.length > 24 * 1024 * 1024) return 'Check totals supports up to 100,000 rows, 1,200,000 cells and 25,165,824 characters.'
  return ''
}

export function baseline(input: CheckInput) {
  const entry = input.tabKey && kept.get(input.tabKey)
  return entry && entry.path === input.path && entry.kind === input.kind ? entry.result : undefined
}

export function check(input: CheckInput, method?: ScalarPlan) {
  const refusal = blocked(input)
  if (refusal || !input.tabKey) throw Error(refusal)
  const prior = method ? undefined : baseline(input)
  const plan = method ?? prior?.plan
  if (!plan || plan.scope || (plan.op !== 'count' && plan.op !== 'sum')) throw Error('Choose a full-table check.')
  if (prior && kept.get(input.tabKey)?.bindings !== bindings(input)) throw Error('Baseline fields or view types changed. Review the columns and run a new check.')
  if (plan.op === 'sum') {
    const index = input.table.header.findIndex(cell=>cell.value === plan.column)
    const type = input.overrides[index]
    if (type && type !== 'number') throw Error('Choose a numeric column or review the type in Explore.')
  }
  if (!ids.has(input.tabKey)) ids.set(input.tabKey,crypto.randomUUID())
  const result = runScalar({ datasetId:ids.get(input.tabKey)!, revision:input.revision, table:input.table }, plan, prior)
  return {result, path:input.path!, kind:input.kind, bindings:bindings(input)}
}

export function retain(input: CheckInput, preview: Kept) {
  const {result} = preview
  if (blocked(input) || !input.tabKey || result.datasetId !== ids.get(input.tabKey) ||
      input.revision !== result.revision || preview.path !== input.path || input.kind !== preview.kind ||
      preview.bindings !== bindings(input)) throw Error('The source changed. Run the check again.')
  const next = structuredClone(preview)
  delete next.result.delta
  kept.set(input.tabKey, next)
  return next.result
}

export function forget(tabKey?: object) {
  if (tabKey) kept.delete(tabKey)
}


export interface SavedMethod {
  version:1; name:string; bindings:string; plan:ScalarPlan; value:number; count:number; units:string
}

export function saveMethod(input:CheckInput,preview:Kept,name:string):SavedMethod {
  const {result}=preview
  if(!name.trim() || name.length>80 || !input.token || !input.tabKey || blocked(input) ||
    preview.path!==input.path || preview.kind!==input.kind || preview.bindings!==bindings(input) ||
    result.datasetId!==ids.get(input.tabKey)||result.revision!==input.revision)
    throw Error('Save your file and run a new check before keeping this method.')
  const {plan,value,count,units}=result
  return {version:1,name:name.trim(),bindings:preview.bindings,plan,value,count,units}
}

export function replayMethod(input:CheckInput,method:SavedMethod){
  if(method.version!==1 || method.bindings!==bindings(input))
    throw Error('Column names or types changed. Review the fields and run a new check.')
  const next=check(input,method.plan)
  next.result.delta=scalarDelta(method,next.result)
  return next
}

// Exact names and view types already survive reordering. Permit only explicit,
// one-to-one renames of missing operands. Never redirect an existing name or
// discard metadata (a new Currency column can change the meaning of a sum).
export function reviewRenames(input:CheckInput,method:SavedMethod) {
  const refusal=blocked(input)
  if(refusal)throw Error(refusal)
  if(!input.token)throw Error('Reopen the saved file before matching columns.')
  const schema=bindings(input)
  if(method.version!==1)throw Error('This method needs a newer version of Hearth.')
  if(schema===method.bindings)return
  const saved:[string,string][]=JSON.parse(method.bindings)
  const current:[string,string][]=JSON.parse(schema)
  const names=new Map(saved)
  const now=new Map(current)
  if(names.size!==saved.length || now.size!==current.length || saved.length!==current.length)
    throw Error('Columns were added or removed. Review the fields and run a new check.')
  const {plan}=method
  const missing=saved.filter(([name])=>!now.has(name))
  const added=current.filter(([name])=>!names.has(name))
  const types=(fields:[string,string][])=>JSON.stringify(fields.map(([,type])=>type).sort())
  if(!missing.length || types(missing)!==types(added) || saved.some(([name,type])=>now.has(name) && now.get(name)!==type) ||
    missing.some(([name])=>name!==plan.groupBy && !(plan.op==='sum' && name===plan.column)))
    throw Error('Other field names or view types changed. Review the fields and run a new check.')

  const {tabKey,token,path,revision,kind}=input
  return {
    missing,added,
    run(active:CheckInput,choices:string[]){
      if(!token || token!==active.token || tabKey!==active.tabKey || path!==active.path ||
        revision!==active.revision || kind!==active.kind || bindings(active)!==schema || blocked(active))
        throw Error('The source changed. Review the columns again.')
      if(choices.length!==missing.length || new Set(choices).size!==missing.length ||
        missing.some(([,type],i)=>!choices[i] || names.has(choices[i]) || now.get(choices[i])!==type))
        throw Error('Choose a different new column of the same view type for each missing field.')
      const rename=new Map(missing.map(([name],i)=>[name,choices[i]]))
      const mapped={...plan}
      if(mapped.op==='sum') mapped.column=rename.get(mapped.column)??mapped.column
      if(mapped.groupBy) mapped.groupBy=rename.get(mapped.groupBy)??mapped.groupBy
      const next=check(active,mapped)
      next.result.delta=scalarDelta(method,next.result)
      return next
    }
  }
}
