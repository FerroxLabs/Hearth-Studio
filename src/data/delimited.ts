export interface Field { value: string; from: number; to: number; quoted: boolean }
export interface DataTable { delimiter: string; header: Field[]; rows: Field[][] }

export const delimiterOf = (kind: string) => kind === 'tsv' ? '\t' : ','

export function parseDelimited(text: string, kind: string): DataTable {
  const records: Field[][] = []
  const delimiter=scanDelimited(text,kind,row=>records.push(row))
  const [header,...rows]=records
  return {header,rows,delimiter}
}

// Both consumers validate the same grammar. Neither publishes until the
// entire input passes, even when the worker discards decoded rows as it goes.
export function scanDelimited(text:string,kind:string,consume:(row:Field[])=>void,maxColumns=Infinity){
  const delimiter=delimiterOf(kind)
  let count=0
  let header:Field[]=[]
  let unequal=''
  let current: Field[] = []
  let position = 0
  const fail = (message: string): never => { throw new Error(`Row ${count + 1}: ${message}`) }
  while (position < text.length || current.length) {
    if (current.length >= maxColumns) fail(`Expected at most ${maxColumns} columns.`)
    const from = position
    let value = ''
    const quoted = text[position] === '"'
    if (quoted) {
      position++
      let closed = false
      while (position < text.length) {
        const character = text[position++]
        if (character !== '"') continue
        if (text[position] === '"') position++
        else { closed = true; break }
      }
      if (!closed) fail('Close the quoted field.')
      value=text.slice(from+1,position-1).replaceAll('""','"')
    } else {
      while (position < text.length && text[position] !== delimiter && !/[\r\n]/.test(text[position])) {
        if (text[position] === '"') fail('Quote the entire field or escape its quotes.')
        position++
      }
      value = text.slice(from, position)
    }
    current.push({ from, to: position, value, quoted })
    const next = text[position]
    if (next === delimiter) { position++; continue }
    if (position < text.length && next !== '\n' && next !== '\r') fail('Expected a delimiter after a quoted field.')
    if(!count) header=current
    else if(!unequal && current.length!==header.length) unequal='Row '+(count+1)+': expected '+header.length+' fields, found '+current.length+'.'
    consume(current)
    count++
    current = []
    position += next === '\r' && text[position + 1] === '\n' ? 2 : 1
  }
  if (!header?.length || header.some(field => !field.value.trim())) throw new Error('A header row with named columns is required.')
  if (new Set(header.map(field => field.value.trim().toLowerCase())).size !== header.length) {
    throw new Error('Column names must be unique.')
  }
  if (header.length < 2) throw new Error('This file has one column. Check its delimiters in Source.')
  if(unequal)throw new Error(unequal)
  return delimiter
}

export function encodeField(value: string, delimiter: string, quoted = false) {
  return quoted || value.includes(delimiter) || /["\r\n]/.test(value)
    ? '"' + value.replaceAll('"', '""') + '"' : value
}

export function updateCell(text: string, table: DataTable, field: Field, value: string) {
  if (field.value === value) return text
  return text.slice(0, field.from) + encodeField(value, table.delimiter, field.quoted) + text.slice(field.to)
}

export function encodeRange(table: DataTable, rows: Field[][], columns = table.header.map((_, index) => index)) {
  return [table.header, ...rows].map(row => columns.map(index => encodeField(row[index].value, table.delimiter)).join(table.delimiter)).join('\n')
}

// A complete grid in original order with no quoted fields is already
// canonical apart from record delimiters. Avoid a second full serialization.
export function gridScope(table:DataTable,text:string,rows:readonly {row:Field[]}[],whole:boolean){
  if(!rows.length)return ''
  if(whole && rows.length===table.rows.length && !text.includes('"')){
    const normalized=text.includes('\r')?text.replace(/\r\n?/g,'\n'):text
    return normalized.endsWith('\n')?normalized.slice(0,-1):normalized
  }
  const parts:string[]=[]
  for(let start=0;start<rows.length;start+=2048){
    const batch:string[]=[]
    if(!start)batch.push(table.header.map(f=>encodeField(f.value,table.delimiter)).join(table.delimiter))
    for(let i=start;i<Math.min(start+2048,rows.length);i++)
      batch.push(rows[i].row.map(f=>encodeField(f.value,table.delimiter)).join(table.delimiter))
    parts.push(batch.join('\n'))
  }
  return parts.join('\n')
}
