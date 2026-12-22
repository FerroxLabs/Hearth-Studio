import {serverSource} from './server-source.mjs'
import {parentPort,workerData} from 'node:worker_threads'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import fs from 'node:fs'
import {gunzipSync,zstdDecompressSync} from 'node:zlib'
import {parquetMetadataAsync,parquetRead,snappyUncompress} from 'hyparquet'
import {csvLine} from './rows'

let file,o,parquet
const MiB=1024*1024
class Refusal extends Error{}
function ensure(ok,message){if(!ok)throw new Refusal(message)}
const stale='Source changed. Refresh the source and review the new preview.'
const unstable='This SQLite file has a journal or uses WAL. Export a consistent standalone SQLite snapshot in the original application.'
const sizeError='This projection is too large. Choose fewer columns or export smaller row groups.'
const utf8=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
const signature=s=>[s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')
function validate(fd){
  const s=fs.fstatSync(fd,{bigint:true})
  ensure(s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=BigInt(Number.MAX_SAFE_INTEGER),'Choose a non-empty regular file without additional links.')
  ensure(signature(s)===signature(fs.lstatSync(file,{bigint:true})),stale)
  if(!parquet)for(const suffix of ['-wal','-shm','-journal']){
    ensure(!fs.lstatSync(file+suffix,{throwIfNoEntry:false}),unstable)
  }
  return s
}
function bytes(fd,start,end){
  ensure(Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>=start&&end-start<=64*MiB,sizeError)
  const out=new Uint8Array(end-start)
  let n=0
  while(n<out.length){
    const got=fs.readSync(fd,out,n,out.length-n,start+n)
    ensure(got>0,stale)
    n+=got
  }
  return out
}
function projection(fields,count){
  ensure(fields.length>0&&fields.length<=512,'Select a table with 1–512 columns.')
  const frequencies=new Map()
  for(const f of fields){
    const key=f.name.trim().toLowerCase()
    frequencies.set(key,(frequencies.get(key)??0)+1)
  }
  for(const f of fields){
    const key=f.name.trim().toLowerCase()
    if(!key||f.name.length>512||/[\0\r\n]/.test(f.name)||frequencies.get(key)!==1)f.blocked=true
  }
  if(!o.columns)return
  ensure(Array.isArray(o.columns)&&o.columns.length>0&&o.columns.length<=64&&new Set(o.columns).size===o.columns.length,
    'Select between one and 64 columns.')
  const chosen=o.columns.map(i=>{
    ensure(Number.isSafeInteger(i)&&fields[i]&&!fields[i].blocked,'Choose supported columns only.')
    return fields[i]
  })
  ensure(Number.isSafeInteger(o.start)&&o.start>=1&&o.start<=count&&Number.isSafeInteger(o.limit)&&
    o.limit>=1&&o.limit<=100000&&o.limit*chosen.length<=500000,'Choose a valid starting row and up to 100,000 rows or 500,000 cells.')
  ensure(!o.filter || (o.columns.includes(o.filter.column)&&typeof o.filter.value==='string'&&o.filter.value.length<=1024),'Select a filter column included in the preview.')
  return {chosen,start:o.start-1,end:Math.min(count,o.start-1+o.limit)}
}
function render(value){
  if(value===null)return null
  ensure(typeof value==='string'||typeof value==='number'||typeof value==='bigint'||typeof value==='boolean',
    'A selected column contains binary or unsupported values. Exclude it.')
  ensure(typeof value!=='number'||Number.isFinite(value),'Non-finite numbers cannot be imported.')
  const text=String(value)
  ensure(!text.includes('\0')&&!/[\uD800-\uDFFF]/u.test(text),'A selected value contains invalid text.')
  ensure(text.length<=262144,'One value is too long. Choose another range.')
  return text
}
function collector(range){
  const header=range.chosen.map(f=>f.name)
  const sample=[header]
  const filter=o.filter?o.columns.indexOf(o.filter.column):-1
  const proof=createHash('sha256')
  const identities=createHash('sha256')
  const parts=[]
  let scanned=0,matched=0,nulls=0,characters=0,formula=false
  function append(row){
    const line=row.length===1&&row[0]===''?'""':csvLine(row)
    const chunk=(characters?'\r\n':'')+line
    characters+=chunk.length
    ensure(characters<=8000000,'The draft exceeds 8 million characters. Select a smaller range.')
    proof.update(chunk)
    if(o.commit)parts.push(chunk)
  }
  append(header)
  return {
    accept(raw,key){
      if(key)identities.update(JSON.stringify(key)+'\n')
      scanned++
      if(filter>=0 && render(raw[filter])!==(o.filter.nullOnly?null:o.filter.value))return
      const row=raw.map(rawValue=>{
        const value=render(rawValue)
        if(value===null){nulls++;return '\\N'}
        ensure(value!=='\\N','Literal \\N conflicts with the NULL marker. Exclude that column or range.')
        if(/^\s*[=+@-]/.test(value)&&!/^[-+]\d+(?:\.\d+)?$/.test(value))formula=true
        return value
      })
      append(row)
      matched++
      if(matched<=8)sample.push(row.map(v=>v.length>250?v.slice(0,250)+'…':v))
    },
    finish(){
      ensure(scanned===range.end-range.start,stale)
      const warnings=[]
      if(nulls)warnings.push(nulls.toLocaleString()+' NULL values are represented as \\N. Empty text stays empty.')
      if(formula||header.some(s=>/^\s*[=+@-]/.test(s)))warnings.push('Formula-like text stays literal. Review it before opening a CSV in a spreadsheet.')
      proof.update(identities.digest())
      const result={scanned,matched,warnings,sample,proof:proof.digest('hex')}
      if(matched&&o.commit){
        ensure(o.proof===result.proof,stale)
        result.text=parts.join('')
      }
      return result
    }
  }
}
const quote=name=>'"'+name.replaceAll('"','""')+'"'
function sqliteSource(fd){
  const magic=bytes(fd,0,20)
  ensure(Buffer.from(magic.subarray(0,16)).toString('latin1')==='SQLite format 3\0','Choose an unencrypted SQLite 3 database.')
  ensure(magic[18]===1&&magic[19]===1,unstable)
  const db=new DatabaseSync(file,{readOnly:true,allowExtension:false,enableDoubleQuotedStringLiterals:false})
  try{
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-4096; BEGIN')
    const catalog=db.prepare('PRAGMA main.table_list').all().filter(r=>r.type==='table'&&!/^sqlite_/i.test(r.name))
    const tables=catalog.map(r=>r.name).sort()
    ensure(tables.length>0&&tables.length<=256,'Choose a database with 1–256 ordinary tables. Views and virtual tables are excluded.')
    const table=o.table??tables[0]
    ensure(tables.includes(table),stale)
    const skip=problem=>{
      ensure(!o.columns,problem)
      return {tables,table,problem,fields:[],count:0}
    }
    if(table.length>512)return skip('Table name too long. Choose another table.')
    ensure(table.length<=512&&!table.includes('\0'),'Unsupported SQLite table name.')
    const info=db.prepare('PRAGMA main.table_xinfo('+quote(table)+')').all()
    if(info.length>512||!info.length)return skip('Choose a table with 1–512 fields.')
    const fields=info.map(f=>({name:f.name,type:f.type||'dynamic',blocked:!!f.hidden}))
    const withoutId=catalog.find(t=>t.name===table).wr===1
    const alias=['_rowid_','rowid','oid'].find(key=>!info.some(f=>f.name.toLowerCase()===key))
    const ordering=withoutId?info.filter(f=>f.pk).sort((a,b)=>a.pk-b.pk).map(f=>quote(f.name)).join(','):alias
    const from=' FROM main.'+quote(table)
    const count=db.prepare('SELECT count(*)'+from).get()['count(*)']
    ensure(Number.isSafeInteger(count),'Table is too large for an exact row count.')
    const result={tables,table,fields,count,order:withoutId?'primary key':'row ID'}
    const range=projection(fields,count)
    if(range){
      const sink=collector(range)
      ensure(ordering,'Cannot establish a stable row order. Choose another table.')
      // Avoid materializing large BLOBs or unbounded strings across the native boundary.
      const columns=range.chosen.map(f=>{
        const c=quote(f.name)
        return "CASE WHEN typeof("+c+")='blob' OR (typeof("+c+")='text' AND length(CAST("+c+" AS BLOB))>1048576) THEN X'00' ELSE "+c+" END"
      })
      const stmt=db.prepare('SELECT '+columns.join(',')+from+' ORDER BY '+ordering+' LIMIT ? OFFSET ?')
      stmt.setReadBigInts(true)
      stmt.setReturnArrays(true)
      for(const row of stmt.iterate(range.end-range.start,range.start))sink.accept(row)
      Object.assign(result,sink.finish())
    }
    return result
  }finally{db.close()}
}

function float32(value){
  if(value===null)return null
  ensure(Number.isFinite(value),'Non-finite numbers cannot be imported.')
  for(let digits=1;digits<=9;digits++){
    const rounded=Number(value.toPrecision(digits))
    if(Math.fround(rounded)===value)return String(rounded)
  }
  throw new Refusal('Unsupported single-precision number.')
}
function decimal(value,scale){
  if(value===null)return null
  let n
  if(value instanceof Uint8Array){
    ensure(value.length>0&&value.length<=32,'Unsupported decimal width.')
    n=value[0]&128?-1n:0n
    for(const byte of value)n=(n<<8n)+BigInt(byte)
  }else n=BigInt(value)
  const s=(n<0n?-n:n).toString().padStart(scale+1,'0')
  return (n<0n?'-':'')+(scale?s.slice(0,-scale)+'.'+s.slice(-scale):s)
}
function decompress(decode){
  return (input,length)=>{
    ensure(Number.isSafeInteger(length)&&length>=0&&length<=32*MiB,sizeError)
    return decode(input,length)
  }
}
const compressors={
  GZIP:decompress((input,n)=>gunzipSync(input,{maxOutputLength:Math.max(n,1)})),
  ZSTD:decompress((input,n)=>zstdDecompressSync(input,{maxOutputLength:Math.max(n,1)})),
  SNAPPY:decompress((input,n)=>{const out=new Uint8Array(n);snappyUncompress(input,out);return out})
}
async function parquetSource(fd,size){
  ensure(size>=12&&Buffer.from(bytes(fd,0,4)).toString()==='PAR1','Choose an unencrypted Parquet file.')
  const tail=Buffer.from(bytes(fd,size-8,size))
  ensure(tail.toString('ascii',4)==='PAR1'&&tail.readUInt32LE(0)<=4*MiB,'Invalid, encrypted or oversized Parquet footer.')
  let read=0
  const input={byteLength:size,async slice(start,end=size){
    read+=end-start
    ensure(end<=size&&read<=96*MiB,sizeError)
    return bytes(fd,start,end).buffer
  }}
  const metadata=await parquetMetadataAsync(input,{initialFetchSize:8192,geoparquet:false})
  const count=Number(metadata.num_rows)
  ensure(Number.isSafeInteger(count)&&count>=0&&metadata.row_groups.length<=10000,'Unsupported Parquet row count or layout.')
  const nodes=metadata.schema.slice(1)
  ensure(nodes.every(f=>!f.num_children&&f.repetition_type!=='REPEATED'),'Nested and repeated fields need a flattened Parquet export.')
  const fields=nodes.map(f=>{
    const logical=f.logical_type?.type||f.converted_type
    const type=logical==='DECIMAL'?'Decimal ('+(f.scale??f.logical_type?.scale??0)+')':logical||f.type
    const safe=['BOOLEAN','INT32','INT64','FLOAT','DOUBLE'].includes(f.type)||['STRING','UTF8','DECIMAL'].includes(logical)
    const blocked=!safe||!!logical&&!['UTF8','STRING','DATE','DECIMAL','INTEGER','UINT_8','UINT_16','UINT_32','UINT_64','INT_8','INT_16','INT_32','INT_64'].includes(logical)
    return {name:f.name,type,blocked}
  })
  const largest=metadata.row_groups.reduce((size,group)=>Math.max(size,Number(group.num_rows)),1)
  const result={tables:[],fields,count,recommended:Math.max(1,Math.min(64,Math.floor(2000000/largest)))}
  const range=projection(fields,count)
  if(!range)return result
  let start=0,budget=0,compressed=0,cells=0
  for(const group of metadata.row_groups){
    const n=Number(group.num_rows)
    ensure(Number.isSafeInteger(n)&&n>=0&&group.columns.length===fields.length,'Unsupported Parquet layout.')
    if(start<range.end&&start+n>range.start){
      cells+=n*o.columns.length
      ensure(cells<=2000000,sizeError)
      for(const i of o.columns){
        const chunk=group.columns[i],meta=chunk.meta_data
        ensure(!chunk.file_path&&meta&&meta.path_in_schema.length===1&&meta.path_in_schema[0]===fields[i].name,'External or inconsistent column data is unsupported.')
        ensure(['UNCOMPRESSED','GZIP','ZSTD','SNAPPY'].includes(meta.codec),'Unsupported compression. Export with Snappy, gzip or Zstandard.')
        const raw=Number(meta.total_uncompressed_size),packed=Number(meta.total_compressed_size)
        ensure(raw>=0&&packed>=0&&(budget+=raw)<=48*MiB&&(compressed+=packed)<=48*MiB,sizeError)
      }
    }
    start+=n
  }
  ensure(start===count,'Parquet row counts do not agree.')
  // Read DECIMAL physical bytes or integers, never the library's floating point projection.
  const scales=o.columns.map(i=>{
    const field=nodes[i]
    if(field.logical_type?.type!=='DECIMAL'&&field.converted_type!=='DECIMAL')return null
    const scale=field.scale??field.logical_type?.scale??0
    ensure(Number.isInteger(scale)&&scale>=0&&scale<=76,'Unsupported decimal scale.')
    field.logical_type=undefined;field.converted_type=undefined
    return scale
  })
  const sink=collector(range)
  await parquetRead({file:input,metadata,compressors,utf8:false,columns:range.chosen.map(f=>f.name),
    rowStart:range.start,rowEnd:range.end,rowFormat:'array',parsers:{
      dateFromDays:d=>{
        const date=new Date(d*86400000)
        ensure(date.getUTCFullYear()>=1&&date.getUTCFullYear()<=9999,'Date out of range. Exclude that column.')
        return date.toISOString().slice(0,10)
      },
      stringFromBytes:b=>utf8.decode(b)
    },
    onComplete:rows=>{for(const row of rows)sink.accept(row.map((v,i)=>scales[i]!==null?decimal(v,scales[i]):nodes[o.columns[i]].type==='FLOAT'?float32(v):v))}
  })
  return Object.assign(result,sink.finish(),{bytesRead:read})
}
async function main(){
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0)|fs.constants.O_NONBLOCK)
  try{
    const stat=validate(fd),token=signature(stat)
    ensure(o.columns?o.token===token:!o.token||o.token===token,stale)
    const result=parquet?await parquetSource(fd,Number(stat.size)):sqliteSource(fd)
    ensure(signature(validate(fd))===token,stale)
    return {...result,path:file,token}
  }finally{fs.closeSync(fd)}
}
function start(input,port){
  file=input.file
  o=input.options
  parquet=/\.parquet$/i.test(file)
  const task=input.server?serverSource(input.server,o,{ensure,projection,collector}):main()
  task.then(result=>port.postMessage({result}),e=>{
  const error=e instanceof Refusal?e.message:input.server?'Cannot read the server. Check the host, TLS certificate, login and read access.':parquet?'Cannot decode this Parquet selection. Check the file and encoding.':'Cannot read SQLite. Check for an exclusive lock or use a standalone copy.'
    port.postMessage({error})
  })
}
if(parentPort)start(workerData,parentPort)
else process.parentPort.once('message',({data})=>start(data,process.parentPort))
