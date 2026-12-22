import {DOMParser,onErrorStopParsing,type Element as E} from '@xmldom/xmldom'
import {readOffice} from './zip'
import {csv,type Options,type Preview} from './rows'

const ns=(name:string)=>'urn:oasis:names:tc:opendocument:xmlns:'+name+':1.0'
const table=ns('table'),office=ns('office'),style=ns('style'),text=ns('text')
const attr=(e:E,n:string,key:string)=>e.getAttributeNS(n,key)??''
const kids=(e:E)=>Array.from(e.childNodes).filter((v):v is E=>v.nodeType===1)
const is=(e:E,n:string,key:string)=>e.namespaceURI===n&&e.localName===key
function repeat(e:E,field:string,limit:number,n=table){
  const raw=attr(e,n,field)||'1'
  if(!/^[1-9]\d{0,7}$/.test(raw)||Number(raw)>limit)throw Error('Unsupported repetition in this spreadsheet.')
  return Number(raw)
}
function xml(bytes:Uint8Array){
  const input=new TextDecoder('utf8',{fatal:true}).decode(bytes)
  if(/<!DOCTYPE|<!ENTITY/i.test(input)||(input.match(/</g)?.length??0)>500000)throw Error('Unsupported or oversized ODS XML.')
  return new DOMParser({onError:onErrorStopParsing}).parseFromString(input,'application/xml')
}
function content(node:E){
  let value=''
  function visit(e:E,depth:number){
    if(depth>48)throw Error('ODS text nesting is too deep.')
    for(const child of Array.from(e.childNodes)){
      if(child.nodeType===3||child.nodeType===4)value+=child.nodeValue??''
      else if(child.nodeType===1){
        const el=child as E
        if(is(el,text,'s'))value+=' '.repeat(repeat(el,'c',4096,text))
        else if(is(el,text,'tab'))value+='\t'
        else if(is(el,text,'line-break'))value+='\n'
        else if(el.namespaceURI===text&&el.localName!=='note')visit(el,depth+1)
      }
      if(value.length>262144)throw Error('One ODS value is too large.')
    }
  }
  visit(node,0)
  return value
}
export function ods(bytes:Uint8Array,opt:Options={}):Preview{
  const files=readOffice(bytes)
  if(!files.mimetype||new TextDecoder().decode(files.mimetype)!=='application/vnd.oasis.opendocument.spreadsheet'||!files['content.xml'])
    throw Error('Choose an unencrypted OpenDocument spreadsheet.')
  const doc=xml(files['content.xml'])
  const book=doc.getElementsByTagNameNS(office,'spreadsheet')[0]
  if(!book)throw Error('This file has no spreadsheet.')
  const hiddenStyles=new Set<string>()
  for(const parsed of files['styles.xml']?[doc,xml(files['styles.xml'])]:[doc]){
    for(const item of Array.from(parsed.getElementsByTagNameNS(style,'style'))){
      if(kids(item).some(e=>is(e,style,'table-properties')&&attr(e,table,'display')==='false'))
        hiddenStyles.add(attr(item,style,'name'))
    }
  }
  const tables=kids(book).filter(e=>is(e,table,'table'))
  const sheets=tables.map((t,i)=>({name:attr(t,table,'name')||'Sheet '+(i+1),
    hidden:attr(t,table,'display')==='false'||hiddenStyles.has(attr(t,table,'style-name'))}))
  const sheet=opt.sheet??sheets.findIndex(s=>!s.hidden)
  if(!sheets[sheet]||sheets[sheet].hidden)throw Error('Choose a visible worksheet.')
  const hidden=(e:E)=>['collapse','filter'].includes(attr(e,table,'visibility'))
  const hiddenCols=new Set<number>()
  const rows:{start:number;end:number;cells:{start:number;end:number;cell:E}[]}[]=[]
  let row=0,col=0,width=0,height=0,expanded=0
  const warnings=new Set<string>(['Values only. Styles, comments, drawings and macros are not imported.'])
  const until=Date.now()+8000
  function walk(parent:E,depth=0,invisible=false){
    if(depth>32)throw Error('ODS sheet nesting is too deep.')
    for(const el of kids(parent)){
      if(el.namespaceURI!==table)continue
      if(Date.now()>until)throw Error('Choose a smaller sheet.')
      if(['table-header-rows','table-header-columns','table-rows','table-columns','table-row-group','table-column-group'].includes(el.localName??'')){
        walk(el,depth+1,invisible||attr(el,table,'display')==='false');continue
      }
      if(el.localName==='table-column'){
        const n=repeat(el,'number-columns-repeated',16384)
        if(col+n>16384)throw Error('Too many ODS columns.')
        if(invisible||hidden(el))for(let i=1;i<=n;i++)hiddenCols.add(col+i)
        col+=n;continue
      }
      if(el.localName!=='table-row')continue
      const n=repeat(el,'number-rows-repeated',1048576)
      if(row+n>1048576)throw Error('Too many ODS rows.')
      row+=n
      if(invisible||hidden(el)){warnings.add('Hidden rows are excluded.');continue}
      let pos=0
      const cells:{start:number;end:number;cell:E}[]=[]
      for(const cell of kids(el)){
        if(!is(cell,table,'table-cell')&&!is(cell,table,'covered-table-cell'))continue
        const copies=repeat(cell,'number-columns-repeated',16384)
        pos+=copies
        if(pos>16384)throw Error('Too many ODS columns.')
        if(is(cell,table,'covered-table-cell')){warnings.add('Merged cells keep only their original value.');continue}
        if(!attr(cell,office,'value-type')&&!attr(cell,table,'formula')&&!kids(cell).some(c=>is(c,text,'p')))continue
        if((expanded+=copies*n)>150000)throw Error('Too many repeated populated cells. Export a smaller sheet.')
        cells.push({start:pos-copies+1,end:pos,cell})
        width=Math.max(width,pos)
      }
      if(cells.length){rows.push({start:row-n+1,end:row,cells});height=row}
    }
  }
  walk(tables[sheet])
  if(!rows.length)return {text:'',problem:'No visible values. Choose another worksheet.',sheets,warnings:[],scope:sheets[sheet].name,range:{sheet,header:1,end:1,first:1,last:1,raw:false}}
  const header=opt.header??rows[0].start,end=opt.end??height,first=opt.first??1,last=opt.last??width,raw=!!opt.raw
  if(![header,end,first,last].every(Number.isInteger)||header<1||end>height||header>end||first<1||first>last||last>width||
     !rows.some(r=>r.start<=header&&r.end>=header))throw Error('Choose a visible header and range within this sheet.')
  if((end-header+1)*(last-first+1)>150000)throw Error('Choose a smaller ODS range.')
  const columns=Array.from({length:last-first+1},(_,i)=>first+i).filter(i=>!hiddenCols.has(i))
  if(hiddenCols.size)warnings.add('Hidden columns are excluded.')
  if(!columns.length)throw Error('No visible columns in this range.')
  const cache=new Map<E,string>()
  function read(cell:E){
    if(cache.has(cell))return cache.get(cell)!
    const type=attr(cell,office,'value-type')
    const key=({date:'date-value',time:'time-value',boolean:'boolean-value',string:'string-value'} as Record<string,string>)[type]??'value'
    const stored=attr(cell,office,key)
    const paragraphs=kids(cell).filter(c=>is(c,text,'p'))
    const display=paragraphs.map(content).join('\n')
    const cached=stored!=='' || type==='string' && (cell.hasAttributeNS(office,'string-value')||paragraphs.length>0)
    const formula=!!attr(cell,table,'formula')
    if(formula)warnings.add('Formula results may be stale. Missing cached values are marked [Unknown]. No formula was evaluated.')
    if(type==='currency'||type==='percentage')warnings.add('Check currency and percentage formatting. Raw values use the stored numeric scale.')
    const value=formula&&!cached?'[Unknown]':raw?stored||display:display||stored
    cache.set(cell,value)
    return value
  }
  const output:string[][]=[]
  let total=0
  for(const r of rows){
    if(r.end<header||r.start>end)continue
    let k=0
    const values=columns.map(i=>{
      while(k<r.cells.length&&r.cells[k].end<i)k++
      return r.cells[k]&&r.cells[k].start<=i?read(r.cells[k].cell):''
    })
    const copies=Math.min(end,r.end)-Math.max(header,r.start)+1
    if((total+=copies*values.reduce((n,v)=>n+v.length,0))>8000000)throw Error('Reduce the ODS selection.')
    for(let i=0;i<copies;i++)output.push(values)
  }
  if(output.length<end-header+1)warnings.add('Empty or hidden rows were skipped.')
  let converted='',problem=''
  try{converted=csv(output)}catch(error){problem=(error as Error).message}
  return {sheets,dimensions:height+' rows × '+width+' columns',range:{sheet,header,end,first,last,raw},text:converted,
    scope:sheets[sheet].name+' · '+(output.length-1)+' data rows · '+columns.length+' columns',
    sample:output.slice(0,10).map(r=>r.slice(0,12)),warnings:[...warnings],problem}
}
