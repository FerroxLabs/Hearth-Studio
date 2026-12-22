import {parse, type DefaultTreeAdapterTypes as Html} from 'parse5'
import {DOMParser, onErrorStopParsing, type Element as XmlElement} from '@xmldom/xmldom'
import {getDocument, GlobalWorkerOptions} from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import {readOffice} from './zip'

type Preview = {text:string;warnings:string[];scope:string}
const MiB=1024*1024
const decode=(data:Uint8Array)=>new TextDecoder('utf-8',{fatal:true}).decode(data)
const limit=()=>{throw new Error('This document exceeds the conversion limit. Split it into smaller documents first.')}
const clean=(s:string)=>s.replace(/[\\\x60*_[\]<>!~|]/g,'\\$&').replace(/(^|\n)([#>+-]|\d+\.)(?=\s)/g,'$1\\$2')
const blank=(s:string)=>s.replace(/\r\n?/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
const blocks=(s:string)=>s.trim()?'\n\n'+s.trim()+'\n\n':''
const emphasis=(value:string,mark:string)=>value.trim()?value.replace(/^(\s*)([\s\S]*?)(\s*)$/,(_,a,b,c)=>a+mark+b+mark+c):value
function href(label:string, url:string, warnings:Set<string>) {
  try {
    const target=new URL(url)
    if (/^https?:$/.test(target.protocol) && !target.username && !target.password)
      return '['+(label||'Link')+']('+target.href.replaceAll('(','%28').replaceAll(')','%29')+')'
  } catch { /* keep the visible label */ }
  warnings.add('Local or unsupported link targets were omitted.')
  return label
}
function table(rows:string[][],warnings:Set<string>) {
  const columns=Math.max(0,...rows.map(row=>row.length))
  if(!columns) return ''
  if(rows.length*columns>50000) limit()
  if(rows.some(row=>row.length!==columns)) warnings.add('Uneven table rows were padded with blank cells.')
  const lines=rows.map(row=>'| '+Array.from({length:columns},(_,i)=>(row[i]??'').trim().replace(/\s*\n+\s*/g,' ').replace(/(?<!\\)\|/g,'\\|')).join(' | ')+' |')
  lines.splice(1,0,'| '+'--- | '.repeat(columns).trim())
  return blocks(lines.join('\n'))
}
function budget() {
  let remaining=150000
  const until=Date.now()+8000
  return (depth:number)=>{if(--remaining<0 || depth>80 || Date.now()>until)limit()}
}
function htmlDocument(bytes:Uint8Array):Preview {
  if(bytes.length>4*MiB) limit()
  const warnings=new Set<string>(['Page layout, fonts and styles are omitted.'])
  const check=budget()
  const tree=parse(decode(bytes))
  let paragraphs=0
  function render(node:Html.Node, depth=0, nesting=0):string {
    check(depth)
    if ('value' in node) return clean(node.value.replace(/\s+/g,' '))
    if (!('childNodes' in node)) {
      if (node.nodeName==='#comment') warnings.add('Comments were omitted.')
      return ''
    }
    const tag='tagName' in node?node.tagName:''
    const attr=(key:string)=>'attrs' in node?node.attrs.find(a=>a.name===key)?.value:undefined
    if (['script','style','noscript','iframe','object','embed','template','svg','math','audio','video','img','canvas','form','input','link','base'].includes(tag) || attr('hidden')!==undefined) {
      warnings.add('Scripts, hidden content, forms and media are not imported.')
      return ''
    }
    const children=()=>node.childNodes.map(child=>render(child,depth+1,nesting)).join('')
    if(tag==='ol'||tag==='ul') {
      const lines=node.childNodes.filter(c=>'tagName' in c && c.tagName==='li').map((li,i)=>{
        const content=render(li,depth+1,nesting+1).trimEnd().trimStart()
        return '    '.repeat(nesting)+(tag==='ol'?(i+1)+'. ':'- ')+content
      })
      return nesting?'\n'+lines.join('\n')+'\n':blocks(lines.join('\n'))
    }
    if(tag==='table') {
      const rows:string[][]=[]
      for(const section of node.childNodes) {
        if(!('tagName' in section))continue
        for(const tr of section.childNodes) {
          if(!('tagName' in tr) || tr.tagName!=='tr')continue
          const cells:string[]=[]
          for(const cell of tr.childNodes) {
            if (!('tagName' in cell) || !['td','th'].includes(cell.tagName))continue
            if(cell.attrs.some(a=>['colspan','rowspan'].includes(a.name)))warnings.add('Merged cells were simplified.')
            cells.push(render(cell,depth+1,nesting))
          }
          rows.push(cells)
        }
      }
      return table(rows,warnings)
    }
    const text=children()
    switch(tag) {
      case 'head': return ''
      case 'p': paragraphs++; return nesting?text.trim()+' ':blocks(text)
      case 'div': case 'article': case 'section': return blocks(text)
      case 'br': return '  \n'
      case 'strong': case 'b': return emphasis(text,'**')
      case 'em': case 'i': return emphasis(text,'*')
      case 'a': return attr('href')?href(text,attr('href')!,warnings):text
      case 'del': case 'ins': warnings.add('Marked changes remain labelled in the draft.'); return (tag==='del'?'[Deleted] ':'[Inserted] ')+text
      default: return /^h[1-6]$/.test(tag)?blocks('#'.repeat(Number(tag[1]))+' '+text.trim()):text
    }
  }
  return {text:blank(render(tree)),warnings:[...warnings],scope:'HTML document · '+paragraphs+' paragraphs'}
}

function xml(data:Uint8Array) {
  const text=decode(data)
  if(/<!DOCTYPE|<!ENTITY/i.test(text) || (text.match(/</g)?.length??0)>300000) throw new Error('Unsupported Office XML structure.')
  const doc=new DOMParser({onError:onErrorStopParsing}).parseFromString(text,'application/xml')
  if(!doc.documentElement)throw new Error('Missing Office XML root.')
  return doc.documentElement
}
const elements=(node:XmlElement)=>Array.from(node.childNodes).filter((child):child is XmlElement=>child.nodeType===1)
const field=(node:XmlElement,name:string)=>elements(node).find(child=>child.localName===name)
const attribute=(node:XmlElement|undefined,name:string)=>node && Array.from(node.attributes).find(a=>a.localName===name)?.value

function wordDocument(bytes:Uint8Array):Preview {
  const files=readOffice(bytes)
  if(!files['word/document.xml'] || !files['[Content_Types].xml']) throw new Error('Missing Word document parts.')
  const root=xml(files['word/document.xml'])
  const body=field(root,'body')
  if(root.localName!=='document' || !body)throw new Error('Invalid Word document.')
  const warnings=new Set(['Page layout, fonts and styles may differ.'])
  const check=budget()
  if(Array.from(root.getElementsByTagName('*')).some(n=>n.localName?.endsWith('PrChange')))
    warnings.add('Tracked formatting changes are present. Review the original in Word. Formatting history is omitted.')
  const paths=Object.keys(files)
  if (paths.some(path=>/^word\/(?:comments|footnotes|endnotes|header|footer)/.test(path)))warnings.add('Comments, footnotes, endnotes, headers and footers are omitted.')
  if(paths.some(path=>/^word\/(?:media|embeddings|vbaProject)/i.test(path)))warnings.add('Images, embedded files and macros are omitted.')
  const links=new Map<string,string>()
  const rels=files['word/_rels/document.xml.rels']
  if(rels)for(const rel of elements(xml(rels))) {
    if(attribute(rel,'Type')?.endsWith('/hyperlink'))links.set(attribute(rel,'Id')??'',attribute(rel,'Target')??'')
    else if(attribute(rel,'TargetMode')==='External')warnings.add('External assets are omitted.')
  }
  const ordered=new Set<string>(), numbering=new Map<string,string>()
  if(files['word/numbering.xml'])for(const entry of elements(xml(files['word/numbering.xml']))) {
    if(entry.localName==='num')numbering.set(attribute(entry,'numId')??'',attribute(field(entry,'abstractNumId'),'val')??'')
    if(entry.localName==='abstractNum')for(const level of elements(entry)) {
      const format=attribute(field(level,'numFmt'),'val')
      if(format && !['none','bullet'].includes(format))ordered.add(attribute(entry,'abstractNumId')+':'+attribute(level,'ilvl'))
    }
  }
  let paragraphs=0
  function render(node:XmlElement,depth=0):string {
    check(depth)
    const children=()=>elements(node).map(child=>render(child,depth+1)).join('')
    switch(node.localName) {
      case 'body': case 'tc': case 'sdt': case 'sdtContent': case 'customXml': case 'smartTag': return children()
      case 'fldSimple': case 'fldChar': case 'instrText':
        warnings.add('Word fields retain only stored display text. Results may be stale. Field instructions are omitted.')
        return node.localName==='fldSimple'?children():''
      case 'proofErr': case 'smartTagPr': case 'customXmlPr': case 'sdtPr': return ''
      case 't': case 'delText': return clean(node.textContent??'')
      case 'tab': return ' '
      case 'br': case 'cr': return '  \n'
      case 'hyperlink': return href(children(),links.get(attribute(node,'id')??'')??'',warnings)
      case 'r': {
        let text=children()
        const props=field(node,'rPr')
        if(props)for(const name of ['b','i']) {
          const prop=field(props,name)
          if(prop && !['false','0','off'].includes(attribute(prop,'val')??''))text=emphasis(text,name==='b'?'**':'*')
        }
        return text
      }
      case 'p': {
        paragraphs++
        const props=field(node,'pPr')
        const style=props && attribute(field(props,'pStyle'),'val')
        // Hearth's DOCX exporter writes a zero-based outline without a named style.
        const outline=props && attribute(field(props,'outlineLvl'),'val')
        const heading=style?.match(/^Heading ?([1-6])$/i)?.[1]
          ?? (outline && /^[0-5]$/.test(outline) ? Number(outline)+1 : undefined)
        const num=props && field(props,'numPr')
        const text=children().trim()
        if(num || style?.startsWith('List')) {
          const level=num?attribute(field(num,'ilvl'),'val')??'0':'0'
          const key=num && numbering.get(attribute(field(num,'numId'),'val')??'')
          const numbered=ordered.has(key+':'+level)||style?.startsWith('ListNumber')
          return '    '.repeat(Math.min(8,Number(level)||0))+(numbered?'1. ':'- ')+text+'\n'
        }
        return blocks((heading?'#'.repeat(Number(heading))+' ':'')+text)
      }
      case 'tbl': {
        const rows=elements(node).filter(row=>row.localName==='tr').map(row=>elements(row).filter(cell=>cell.localName==='tc').map(cell=>render(cell,depth+1)))
        if(node.getElementsByTagNameNS('*','gridSpan').length || node.getElementsByTagNameNS('*','vMerge').length)warnings.add('Merged cells were simplified.')
        return table(rows,warnings)
      }
      case 'ins': case 'del': case 'moveFrom': case 'moveTo':
        warnings.add('Tracked changes are labelled. Review inserted and deleted text before using the draft.')
        return (['ins','moveTo'].includes(node.localName)?'[Inserted] ':'[Deleted] ')+children()
      case 'drawing': case 'object': case 'pict': warnings.add('Images and embedded objects were omitted.'); return ''
      case 'pPr': case 'rPr': case 'tcPr': case 'sectPr': case 'bookmarkStart': case 'bookmarkEnd': return ''
      default: warnings.add('Unsupported Word elements were omitted.'); return ''
    }
  }
  return {text:blank(render(body)),warnings:[...warnings],scope:'Word document · '+paragraphs+' paragraphs'}
}

async function pdfDocument(bytes:Uint8Array):Promise<Preview> {
  if(!new TextDecoder().decode(bytes.subarray(0,8)).startsWith('%PDF-')) throw new Error('Not a PDF document.')
  // Electron's isolated import worker owns one dedicated local PDF worker.
  // Node uses PDF.js's local adapter for synthetic unit fixtures.
  const worker=typeof Worker==='function'?new Worker(pdfWorkerUrl,{type:'module'}):null
  if(worker) GlobalWorkerOptions.workerPort=worker
  const options={data:bytes.slice(),isEvalSupported:false,useWasm:false,disableFontFace:true,useSystemFonts:false,
    disableRange:true,disableStream:true,disableAutoFetch:true,useWorkerFetch:false,disableWorkerRendering:true,
    enableXfa:false,stopAtErrors:true,maxImageSize:0,verbosity:0}
  const task=getDocument(options)
  const check=budget()
  try {
    const pdf=await task.promise
    if(pdf.numPages>500)limit()
    const pages:string[]=[]
    let extracted=0,empty=0
    for(let n=1;n<=pdf.numPages;n++) {
      check(0)
      const page=await pdf.getPage(n)
      const content=await page.getTextContent()
      let text=''
      for(const item of content.items) {
        check(0)
        if(!('str' in item))continue
        extracted+=item.str.length
        if(extracted>4*MiB)limit()
        text+=clean(item.str)+(item.hasEOL?'\n':'')
      }
      if(!text.trim())empty++
      pages.push('## Page '+n+'\n\n'+(text.trim()||'No extractable text on this page.'))
      page.cleanup()
    }
    if(empty===pdf.numPages)throw new Error('No extractable text. This PDF may be scanned. OCR is unavailable.')
    const warnings=['Reading order may differ. Images, annotations, forms and layout are omitted.']
    if(empty)warnings.push(empty+' pages have no extractable text.')
    return {text:pages.join('\n\n'),warnings,scope:'PDF · '+pdf.numPages+' pages'}
  } catch(error) {
    if(error instanceof Error && error.name==='PasswordException')throw new Error('Password-protected PDFs cannot be imported.')
    if(error instanceof Error && /^(?:No extractable text|This document exceeds)/.test(error.message)) throw error
    throw new Error('The PDF could not be read completely. No draft was created.')
  } finally {
    try { await task.destroy() } finally {
      if(worker) { GlobalWorkerOptions.workerPort=null; worker.terminate() }
    }
  }
}

export async function convertDocument(bytes:Uint8Array,extension:string):Promise<Preview> {
  if(bytes.length>32*MiB)limit()
  const kind=extension.toLowerCase().replace(/^\./,'')
  let result:Preview
  if(kind==='html' || kind==='htm')result=htmlDocument(bytes)
  else if(kind==='docx')result=wordDocument(bytes)
  else if(kind==='pdf')result=await pdfDocument(bytes)
  else throw new Error('Unsupported document type.')
  if(!result.text.trim())throw new Error('No readable document content was found.')
  if(new TextEncoder().encode(result.text).length>8*MiB)limit()
  return result
}
