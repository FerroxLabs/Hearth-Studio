import {DOMParser, onErrorStopParsing, type Element as XmlElement} from '@xmldom/xmldom'
import {readOffice} from './zip'
import {csv, type Options, type Preview} from './rows'

type Files = ReturnType<typeof readOffice>
const children=(node:XmlElement|undefined,tag:string)=>node?Array.from(node.childNodes).filter((child):child is XmlElement=>child.nodeType===1 && child.localName===tag):[]
const field=(node:XmlElement|undefined,tag:string)=>children(node,tag)[0]
const attr=(node:XmlElement|undefined,name:string)=>node?.getAttribute(name)??''
const truth=(value:string)=>value==='1'||value==='true'
const text=(node:XmlElement|undefined)=>node?.textContent??''
function part(files:Files,name:string,root:string) {
  if(!Object.hasOwn(files,name))throw new Error('Required worksheet data is missing.')
  const data=new TextDecoder('utf-8',{fatal:true}).decode(files[name])
  if(/<!DOCTYPE|<!ENTITY/i.test(data) || (data.match(/</g)?.length??0)>750000)throw new Error('Unsupported worksheet XML or too many objects.')
  const doc=new DOMParser({onError:onErrorStopParsing}).parseFromString(data,'application/xml')
  if(doc.documentElement?.localName!==root)throw new Error('Unexpected worksheet XML structure.')
  return doc.documentElement
}
function richText(node:XmlElement|undefined) {
  return text(field(node,'t'))+children(node,'r').map(run=>text(field(run,'t'))).join('')
}
function columnNumber(letters:string) {
  return Array.from(letters).reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)
}
function columnLabel(n:number) {
  let label=''
  while(n>0) { n--;label=String.fromCharCode(65+n%26)+label;n=Math.floor(n/26) }
  return label
}
function address(ref:string) {
  const match=/^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref)
  if(!match)throw new Error('Unsupported worksheet cell address.')
  return {column:columnNumber(match[1]),row:Number(match[2])}
}
const dateFormats = new Set([14,15,16,17,18,19,20,21,22,27,28,29,30,31,32,33,34,35,36,45,46,47,50,51,52,53,54,55,56,57,58])
function formatted(raw:string, formatId:number, mask:string, epoch1904:boolean, warn:Set<string>) {
  if (!raw || !Number.isFinite(Number(raw)))return raw
  if (/^0{2,}$/.test(mask) && /^\d+$/.test(raw)) {
    if(mask.length>128)throw new Error('Unsupported numeric code length.')
    return raw.padStart(mask.length,'0')
  }
  const pattern=mask.replace(/"[^"]*"|\\.|(\[[^\]]+\])/g,'')
  if(!dateFormats.has(formatId) && !/(?:yy|mm|dd|hh|ss)/i.test(pattern)) {
    if(formatId!==0 && formatId!==49)warn.add('Some number formats are shown as their stored values.')
    return raw
  }
  const serial=Number(raw)
  if(serial<0 || serial>2958465 || (!epoch1904 && Math.floor(serial)===60) || formatId===46 || /\[[hms]+\]/i.test(mask)) {
    warn.add('Ambiguous dates and durations retain their original serial numbers.')
    return raw
  }
  const base=epoch1904?Date.UTC(1904,0,1):Date.UTC(1899,11,serial<60?31:30)
  const iso=new Date(base+Math.round(serial*86400000)).toISOString()
  warn.add('Excel dates use the '+(epoch1904?'1904':'1900')+' calendar. Choose raw text for the original serial values.')
  const timeOnly=[18,19,20,21,45,47].includes(formatId)||(!/[yd]/i.test(pattern)&&/[hs]/i.test(pattern))
  if(timeOnly && serial>=1)warn.add('Time-only formats with whole days include the calendar date.')
  if(timeOnly && serial<1)return iso.slice(11,-1).replace(/\.000$/,'')
  return Number.isInteger(serial)&&formatId!==22&&!/[hs]/i.test(pattern)?iso.slice(0,10):iso.slice(0,-1).replace(/\.000$/,'')
}

export function workbook(bytes:Uint8Array,opt:Options={}):Preview {
  const files=readOffice(bytes)
  const main=part(files,'xl/workbook.xml','workbook')
  const relations=part(files,'xl/_rels/workbook.xml.rels','Relationships')
  const entries=children(field(main,'sheets'),'sheet')
  const sheets=entries.map(s=>({name:attr(s,'name'),hidden:!['','visible'].includes(attr(s,'state'))}))
  const sheet=opt.sheet??sheets.findIndex(s=>!s.hidden)
  if(!Number.isInteger(sheet)||!sheets[sheet]||sheets[sheet].hidden)throw new Error('Choose a visible worksheet.')
  const warnings=new Set<string>()
  if(sheets.some(s=>s.hidden))warnings.add('Hidden worksheets are excluded.')
  if(sheets.length>1)warnings.add('Only the selected worksheet is imported.')
  if(Object.keys(files).some(p=>/drawing|chart|externalLink|media|vbaProject|comments|pivotTable/i.test(p)))
    warnings.add('Embedded objects, macros, comments and external workbook data are omitted.')
  const rid=Array.from(entries[sheet].attributes).find(a=>a.localName==='id')?.value
  const rel=children(relations,'Relationship').find(r=>attr(r,'Id')===rid)
  const target=attr(rel,'Target')
  if(!rid || !rel || attr(rel,'TargetMode')==='External' || !attr(rel,'Type').endsWith('/worksheet') ||
    /[\\:#?]/.test(target) || target.split('/').includes('..'))throw new Error('Unsupported or external worksheet relationship.')
  const location=target.startsWith('/')?target.slice(1):'xl/'+target.replace(/^\.\//,'')
  if(!location.startsWith('xl/'))throw new Error('Worksheet location is outside the workbook.')
  const worksheet=part(files,location,'worksheet')
  if(field(worksheet,'mergeCells'))warnings.add('Merged ranges use their stored values. Other cells in those ranges may be blank.')
  if(field(worksheet,'hyperlinks'))warnings.add('Hyperlink destinations are omitted.')
  if(field(worksheet,'autoFilter'))warnings.add('Workbook filters are not evaluated.')
  const epoch1904=truth(attr(field(main,'workbookPr'),'date1904'))
  const strings=files['xl/sharedStrings.xml']?children(part(files,'xl/sharedStrings.xml','sst'),'si').map(richText):[]
  const styles=files['xl/styles.xml']?part(files,'xl/styles.xml','styleSheet'):undefined
  const masks=new Map(children(field(styles,'numFmts'),'numFmt').map(n=>[Number(attr(n,'numFmtId')),attr(n,'formatCode')]))
  const formats=children(field(styles,'cellXfs'),'xf').map(n=>Number(attr(n,'numFmtId')))
  const hiddenColumns=new Set<number>()
  for(const group of children(field(worksheet,'cols'),'col')) {
    if(!truth(attr(group,'hidden')))continue
    const from=Number(attr(group,'min')), to=Number(attr(group,'max'))
    if(!Number.isInteger(from)||!Number.isInteger(to)||from<1||to<from||to>16384)throw new Error('Invalid hidden column range.')
    for(let c=from;c<=to;c++)hiddenColumns.add(c)
  }
  const rows=new Map<number,Map<number,XmlElement>>()
  const hiddenRows=new Set<number>()
  let height=0,width=0,count=0
  const until=Date.now()+8000
  for(const row of children(field(worksheet,'sheetData'),'row')) {
    const index=Number(attr(row,'r')||height+1)
    if(!Number.isInteger(index)||index<=height||index>1048576)throw new Error('Invalid worksheet row order.')
    height=index
    if(truth(attr(row,'hidden')))hiddenRows.add(index)
    const cells=new Map<number,XmlElement>()
    rows.set(index,cells)
    let previous=0
    for(const cell of children(row,'c')) {
      const ref=attr(cell,'r')
      const pos=ref?address(ref):{row:index,column:previous+1}
      if(++count>150000 || Date.now()>until)throw new Error('Too many worksheet cells. Save a smaller worksheet first.')
      if(pos.row!==index||pos.column<=previous||pos.column>16384)throw new Error('Invalid worksheet coordinates.')
      previous=pos.column
      width=Math.max(width,pos.column)
      cells.set(pos.column,cell)
    }
  }
  if(!height || !width)return {text:'',scope:sheets[sheet].name,sheets,warnings:[...warnings],
    problem:'This worksheet contains no values. Choose another sheet.',range:{sheet,header:1,end:1,first:1,last:1,raw:false}}
  const header=opt.header??Array.from(rows.keys()).find(i=>!hiddenRows.has(i)&&rows.get(i)!.size>0)??1
  const first=opt.first??1,last=opt.last??width,end=opt.end??height,raw=!!opt.raw
  if(![header,first,last,end].every(Number.isInteger)||header<1||end<header||end>height||first<1||last<first||last>width||hiddenRows.has(header)||!rows.has(header))
    throw new Error('Choose a visible header and a range inside the worksheet.')
  if((end-header+1)*(last-first+1)>250000)throw new Error('The requested range exceeds 250,000 cells.')
  const columns=Array.from({length:last-first+1},(_,i)=>first+i).filter(n=>!hiddenColumns.has(n))
  if(!columns.length)throw new Error('Choose at least one visible column.')
  if(hiddenColumns.size||hiddenRows.size)warnings.add('Hidden rows and columns are excluded.')
  let cached=0,unknown=0,total=0
  function value(cell?:XmlElement) {
    if(!cell)return ''
    const v=field(cell,'v'), str=text(v), type=attr(cell,'t')
    if(field(cell,'f')) {
      if(!v || !str && type!=='str') {unknown++;return '[Unknown]'}
      cached++
    }
    if(type==='inlineStr')return richText(field(cell,'is'))
    if(type==='s') {
      if(!/^\d+$/.test(str)||strings[Number(str)]===undefined)throw new Error('Missing shared text. No partial draft was created.')
      return strings[Number(str)]
    }
    if(type==='b')return truth(str)?'TRUE':'FALSE'
    if(type==='e')warnings.add('Worksheet errors are retained as text.')
    if(type && type!=='n' || raw)return str
    const style=Number(attr(cell,'s'))
    const format=formats[style]??0
    return formatted(str,format,masks.get(format)??'',epoch1904,warnings)
  }
  const output:string[][]=[]
  for(let i=header;i<=end;i++) {
    if(hiddenRows.has(i))continue
    const row=rows.get(i)
    output.push(columns.map(c=>{
      const str=value(row?.get(c))
      total+=str.length
      if(total>8*1024*1024||Date.now()>until)throw new Error('Reduce the worksheet selection before importing.')
      return str
    }))
  }
  if(cached)warnings.add(cached+' cached formula results may be stale. No formula was evaluated.')
  if(unknown)warnings.add(unknown+' missing formula results are marked [Unknown].')
  if(raw)warnings.add('Raw text uses stored values without date or number formatting.')
  if(columns.length===1)warnings.add('A single column opens in Source. Include two or more columns to use Table view.')
  if(opt.header!==undefined && header===end)throw Error('Choose a header followed by at least one data row.')
  let converted='',problem=''
  try{converted=csv(output)}catch(e){problem=e instanceof Error?e.message:'Select another range.'}
  return {text:converted,problem,sample:output.slice(0,10).map(row=>row.slice(0,12)),sheets,range:{sheet,header,end,first,last,raw},dimensions:'A1:'+columnLabel(width)+height,
    scope:sheets[sheet].name+' · '+columnLabel(first)+header+':'+columnLabel(last)+end+' · '+(output.length-1)+' data rows · '+columns.length+' columns',
    warnings:[...warnings]}
}
