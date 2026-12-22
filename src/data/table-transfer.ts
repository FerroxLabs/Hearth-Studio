import { gridScope, scanDelimited, type DataTable, type Field } from './delimited'
import { replaceGridCell, type InverseCell } from './grid-patch'

// Send validated UTF-16 spans instead of structured-cloning every cell's
// object and string. Header and rows always have the same validated width.
export function packSource(text:string,kind:string) {
  let spans=new Uint32Array(Math.min(65536,text.length+2))
  let index=0,width=0
  const delimiter=scanDelimited(text,kind,record=>{
    if(!width)width=record.length
    if(index+record.length*2>spans.length){
      const grown=new Uint32Array(Math.max(index+record.length*2,spans.length*2))
      grown.set(spans)
      spans=grown
    }
    for(const field of record){
      spans[index++]=field.from
      spans[index++]=field.to
    }
  })
  // A transferred subarray would keep the worker's entire growth buffer.
  return {spans:index===spans.length?spans:spans.slice(0,index),width,delimiter}
}

type Packed = ReturnType<typeof packSource>
const packedTables = new WeakMap<DataTable,{packed:Packed,source:string}>()

// Renderer-only read views. Dense slots keep slice, map and filter from
// skipping unread rows. Only source text and spans travel through workers.
function indexedRows<T>(length:number, read:(index:number)=>T):T[]{
  const slots:T[]=new Array(length).fill(undefined)
  return new Proxy(slots,{
    get(target,key,receiver){
      if(typeof key==='string'){
        const index=Number(key)
        if(Number.isInteger(index) && index>=0 && index<length && String(index)===key)
          return target[index] ??= read(index)
      }
      return Reflect.get(target,key,receiver)
    }
  })
}

export function sourceOrder(table:DataTable){
  return indexedRows(table.rows.length,index=>({index,row:table.rows[index]}))
}

// For simple literal filters, search the validated record spans directly.
// No quotes, separators in the needle, or case folds that change offsets.
export function filterPacked(table:DataTable,term:string){
  const entry=packedTables.get(table)
  if(!entry || !term || term.includes(table.delimiter) || /["\r\n\u0080-\uffff]/.test(term))return
  const {source,packed:{spans,width}}=entry
  if(/["\u0080-\uffff]/.test(source))return
  const lower=source.toLowerCase(),stride=2*width
  const sourceRows:number[]=[]
  for(let start=stride;start<spans.length;start+=stride){
    if(lower.slice(spans[start],spans[start+stride-1]).includes(term))sourceRows.push(start/stride)
  }
  const visible=indexedRows(sourceRows.length,i=>{
    const index=sourceRows[i]-1
    return {index,row:table.rows[index]}
  })
  let scope=''
  if(sourceRows.length===table.rows.length){
    scope=gridScope(table,source,visible,true)
  }else if(sourceRows.length){
    const lines=[source.slice(spans[0],spans[stride-1])]
    for(const id of sourceRows)lines.push(source.slice(spans[id*stride],spans[(id+1)*stride-1]))
    scope=lines.join('\n')
  }
  return {visible,sourceRows,scope}
}

function reader(source:string,{spans,width}:Packed){
  return (row:number)=>{
    let index=row*width*2
    const record:Field[]=new Array(width)
    for(let c=0;c<width;c++) {
      const from=spans[index++],to=spans[index++]
      const quoted=source[from]==='"'
      const value=quoted?source.slice(from+1,to-1).replaceAll('""','"'):source.slice(from,to)
      record[c]={from,to,value,quoted}
    }
    return record
  }
}

// Whole-table scans must not populate the permanent viewport cache.
const scanReaders=new WeakMap<DataTable,(index:number)=>Field[]>()
export function scanRowReader(table:DataTable){
  return scanReaders.get(table)??((index:number)=>table.rows[index])
}

// Reject potentially expensive packed decodes using the validated source spans.
export function packedRowWithinLimit(table:DataTable,index:number,maxFieldLength:number){
  const packed=packedTables.get(table)?.packed
  if(!packed)return true
  const {spans,width}=packed
  const start=(index+1)*width*2
  for(let i=start;i<start+width*2;i+=2){
    if(spans[i+1]-spans[i]>maxFieldLength)return false
  }
  return true
}

function packedTable(source:string,packed:Packed):DataTable{
  const read=reader(source,packed)
  const readRow=(i:number)=>read(i+1)
  const rows=indexedRows(packed.spans.length/(2*packed.width)-1,readRow)
  const table={header:read(0),rows,delimiter:packed.delimiter}
  packedTables.set(table,{packed,source})
  scanReaders.set(table,readRow)
  return table
}

// An edit must not slice a lazy row array or rewrite millions of Field
// objects. Keep the previous snapshot immutable for exports and Undo.
export function editTable(table:DataTable,source:string,patched:string,row:number,column:number,field:Field){
  const packed=packedTables.get(table)?.packed
  if(!packed)return replaceGridCell(table,source,row,column,field)
  const old=table.rows[row][column]
  const shift=field.to-old.to
  const spans=shift?packed.spans.slice():packed.spans
  if(shift){
    for(let i=((row+1)*packed.width+column)*2+1;i<spans.length;i++)spans[i]+=shift
  }
  return {table:packedTable(patched,{...packed,spans}),inverse:{source,row,column,field:old}}
}

export function restoreTable(table:DataTable,current:string,expected:string,patch?:InverseCell){
  if(!patch || patch.source!==expected)return
  return editTable(table,current,expected,patch.row,patch.column,patch.field)
}

export async function unpackTable(source:string,packed:Packed,
    cancelled:()=>boolean=()=>false):Promise<DataTable|undefined>{
  if(cancelled())return
  const {spans,width,delimiter}=packed
  if(spans.length>65536)return packedTable(source,packed)
  const read=reader(source,packed)
  const header=read(0)
  const rows:Field[][]=new Array(spans.length/(2*width)-1)
  let start=performance.now()
  for(let i=0;i<rows.length;i++){
    rows[i]=read(i+1)
    if((i&255)===255 && performance.now()-start>=12){
      await new Promise(resolve=>setTimeout(resolve,0))
      if(cancelled())return
      start=performance.now()
    }
  }
  return {header,rows,delimiter}
}
