export interface Options {sheet?:number;header?:number;end?:number;first?:number;last?:number;raw?:boolean}
export interface Preview {
  problem?:string; sample?:string[][]; scope:string; warnings:string[]; text:string; errors?:number[]
  sheets?:{name:string;hidden:boolean}[]; range?:Required<Options>; dimensions?:string
}
export function csvLine(row:string[]){
  return row.map(value=>/[",\r\n]/.test(value)?'"'+value.replaceAll('"','""')+'"':value).join(',')
}
export function csv(rows:string[][]){
  if(rows.length<2)throw Error('Select a header and at least one row of data.')
  if(rows[0].some(x=>!x.trim())||new Set(rows[0].map(x=>x.trim().toLowerCase())).size!==rows[0].length)
    throw Error('Choose a header with distinct, non-empty column names.')
  let size=0
  return rows.map(row=>{
    const line=csvLine(row)
    if((size+=line.length+2)>16000000)throw Error('Select fewer rows. Draft exceeds the 16 million character limit.')
    return line
  }).join('\r\n')
}
// Electron supplies original numeric tokens to the JSON reviver. Reject lossy
// conversions even inside nested cells before a user can create the draft.
function parseRecord(input:string,line:number) {
  try {
    return JSON.parse(input,(_key:string,value:unknown,context?:{source?:string})=>{
      if(typeof value==='string' && value.includes('\0'))throw Error('NUL characters cannot be saved.')
      if(typeof value==='number'){
        if(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value))
          throw Error('Quote large numeric identifiers as text.')
        const token=context?.source
        if(token!==undefined && token!==String(value)) {
          const normalized=token.includes('.')?token.replace(/0+$/,'').replace(/\.$/,''):token
          if(normalized!==String(value))throw Error('Quote high precision or exponent values as text.')
        }
      }
      return value
    })
  }catch(e){
    if(e instanceof SyntaxError){
      const pos=Number(e.message.match(/position (\d+)/)?.[1]??input.length)
      const at=line+input.slice(0,pos).split(/\r\n?|\n/).length-1
      throw new SyntaxError('Malformed JSON at line '+at+'. Fix the source in a copy or open as Source.')
    }
    throw Error('Check record starting at line '+line+'. '+(e instanceof Error?e.message:'Invalid value.'))
  }
}
export function jsonRows(bytes:Uint8Array,ext:string):Preview {
  const input=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  const errors:number[]=[], keys=new Set<string>()
  const records:{row:Record<string,unknown>,id:number}[]=[]
  function append(row:unknown,id:number){
    if(!row||typeof row!=='object'||Array.isArray(row)){errors.push(id);return}
    for(const key of Object.keys(row)){
      if(key.includes('\0'))throw Error('Invalid field name at record '+id)
      keys.add(key)
    }
    records.push({id,row:row as Record<string,unknown>})
    if(keys.size>1024||records.length*(keys.size+1)>500000)throw Error('Reduce the number of rows or fields before importing.')
  }
  const array=ext==='json'
  if(array){
    const rows=parseRecord(input,1)
    if(!Array.isArray(rows))throw Error('Choose a JSON array of objects, or open as Source.')
    rows.forEach((row,i)=>append(row,i+1))
  }else{
    input.split(/\r\n?|\n/).forEach((line,i)=>{
      if(!line.trim())return
      let row
      try{row=parseRecord(line,i+1)}catch(e){if(!(e instanceof SyntaxError))throw e;errors.push(i+1);return}
      append(row,i+1)
    })
  }
  if(!records.length||!keys.size)throw Error('No usable objects. Check '+(array?'item ':'line ')+(errors[0]??1)+'.')
  const fields=[...keys]
  let missing=0,nulls=0,nested=0
  const rows=records.map(({row,id})=>[String(id),...fields.map(key=>{
    if(!Object.hasOwn(row,key)){missing++;return ''}
    const value=row[key]
    if(value===null){nulls++;return 'null'}
    if(typeof value==='object')nested++
    if(typeof value==='number'&&(!Number.isFinite(value)||Number.isInteger(value)&&!Number.isSafeInteger(value)))
      throw Error('Number outside safe precision at record '+id+'. Quote identifiers as text in a copy.')
    return typeof value==='string'?value:JSON.stringify(value)
  })])
  let name=array?'Source item':'Source line'
  while(keys.has(name))name='_'+name
  const warnings=[missing+' missing fields become blank. '+nulls+' explicit nulls become the text “null”. Strings with these values may look identical in CSV.',
    nested+' nested values kept as JSON text. Numeric formatting may change. Source '+(array?'item numbers':'line numbers')+' appear in the first column.']
  const output=[[name,...fields],...rows]
  return {sample:output.slice(0,10).map(row=>row.slice(0,12)),text:csv(output),errors,warnings,scope:records.length+' rows · '+fields.length+' fields'}
}
