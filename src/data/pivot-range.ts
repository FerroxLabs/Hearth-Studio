import type {DataTable} from './delimited'
import type {DataRow} from './export'
import {filterByType,inferColumn,typedValue,type ColumnType,type TypeChoices,type TypedFilter} from './explore'
import {pivotLimit} from './pivot'
import {scanRowReader} from './table-transfer'

export type RangePolicy =
  | {kind:'ids';ids:string[]}
  | {kind:'filter';term:string;rule?:{column:string;type:ColumnType;op:TypedFilter['op'];value:string}}

const key=(s:string)=>s.trim().normalize('NFC').toLowerCase()
// Match the main process policy before displaying a retention preview.
function checkStoredText(value:string){
  if(/\p{Cc}/u.test(value)||/(?<![\p{L}\p{N}_])sk-(flux-|ant-)?[\w-]{12,}/iu.test(value))
    throw Error('Remove control characters or possible private keys before keeping this range.')
}
function checkId(id:string){
  if(typeof id!=='string'||!id.trim()||id.length>256||id.trim()!==id||/\p{Cc}/u.test(id))
    throw Error('Use nonempty record IDs of up to 256 characters without control characters or surrounding spaces.')
}

// Resolve on the current authorized table only. Positions are valid just for this
// revision. The caller checks the source length including trailing line breaks.
export async function resolveRange(
  table:DataTable,idColumn:string,overrides:TypeChoices,
  choice:RangePolicy|{kind:'selection';indexes:readonly number[]},alive:()=>boolean
):Promise<{policy:RangePolicy;indexes:number[]}>{
  const size=table.rows.length
  const limit=pivotLimit(size,table.header.length,0)
  if(limit)throw Error(limit)
  const names=table.header.map(field=>field.value)
  const id=names.indexOf(idColumn)
  if(id<0||!idColumn.trim()||new Set(names.map(key)).size!==names.length)
    throw Error('Review the record ID and column names before repeating this check.')

  for(const name of names){
    if(name.length>512)throw Error('Shorten column names to 512 characters before keeping this range.')
    checkStoredText(name)
  }
  let filter:Extract<RangePolicy,{kind:'filter'}>|undefined
  let rule:TypedFilter|undefined
  let type:ColumnType|undefined
  let selected:Set<number>|undefined
  let wanted:Set<string>|undefined
  if(choice.kind==='filter'){
    const {term,rule:spec}=choice
    if(typeof term!=='string'||term.trim()!==term||term.length>256||(!term&&!spec))
      throw Error('Choose a valid filter of up to 256 characters.')
    checkStoredText(term)
    filter={kind:'filter',term}
    if(spec!==undefined){
      const column=names.indexOf(spec?.column)
      if(!spec||column<0||!['number','date','text'].includes(spec.type)||
          !['eq','lt','gt','blank'].includes(spec.op)||typeof spec.value!=='string'||spec.value.length>256||
          (spec.op==='blank'?spec.value!=='':typedValue(spec.value,spec.type)===undefined))
        throw Error('Review the typed filter column, operation and value.')
      checkStoredText(spec.value)
      rule={column,op:spec.op,value:spec.value}
      type=spec.type
      filter.rule={...rule,column:spec.column,type}
    }
  }else if(choice.kind==='selection'||choice.kind==='ids'){
    const items=choice.kind==='selection'?choice.indexes:choice.ids
    if(!Array.isArray(items)||!items.length||items.length>500)
      throw Error('Choose 1 to 500 records to keep by ID.')
    if(choice.kind==='selection'){
      selected=new Set(choice.indexes)
      if(selected.size!==items.length||choice.indexes.some(i=>!Number.isInteger(i)||i<0||i>=size))
        throw Error('Select distinct rows from the current table.')
    }else{
      const unique=new Set<string>()
      for(const value of choice.ids){
        checkId(value)
        unique.add(key(value))
      }
      if(unique.size!==items.length)throw Error('Saved record IDs must be unique.')
      wanted=new Set(choice.ids)
    }
  }else throw Error('Unknown saved range. Review the source.')

  const indexes:number[]=[],ids:string[]=[]
  const seen=new Set<string>()
  const read=scanRowReader(table)
  const term=filter?.term.toLowerCase()
  const override=rule?overrides[rule.column]:undefined
  let inferred:ColumnType|undefined
  for(let start=0;start<size;start+=1024){
    await new Promise(done=>setTimeout(done,0))
    if(!alive())throw Error('Analysis cancelled.')
    const batch:DataRow[]=[]
    for(let index=start;index<Math.min(start+1024,size);index++){
      const row=read(index)
      if(!row||row.length!==names.length)throw Error('Row '+(index+2)+' does not match the headers.')
      if(row[row.length-1].to>12000000)throw Error('Choose a source of up to 12 million characters.')
      const value=row[id].value
      checkId(value)
      const normalized=key(value)
      if(seen.has(normalized))throw Error('Duplicate record ID at row '+(index+2)+'. Review the full table.')
      seen.add(normalized)
      if(filter)batch.push({row,index})
      else if(selected?.has(index)||wanted?.has(value)){
        checkStoredText(value)
        ids.push(value)
        indexes.push(index)
      }
    }
    if(!filter)continue
    // Infer on the full column, including rows excluded by the text filter.
    // Empty batches are neutral; conflicting nonempty types imply text.
    if(rule&&!override){
      const column=rule.column;const populated=batch.map(entry=>entry.row).filter(row=>row[column].value.trim())
      if(populated.length){
        const next=inferColumn({...table,rows:populated},column)
        inferred=inferred&&inferred!==next?'text':next
      }
    }
    const matches=rule&&type?filterByType(batch,rule,type):batch
    for(const entry of matches){
      if(!term||entry.row.some(field=>field.value.toLowerCase().includes(term)))indexes.push(entry.index)
    }
  }
  if(!alive())throw Error('Analysis cancelled.')
  if(rule&&(override??inferred??'text')!==type)
    throw Error('The filter column type changed. Review the current table before comparing.')
  if(wanted&&indexes.length!==wanted.size)
    throw Error('A saved record ID is missing or changed. Restore the original IDs before comparing.')
  if(!indexes.length)throw Error('No records match this filter. Review the current table.')
  return {policy:filter??{kind:'ids',ids:ids.sort()},indexes}
}
