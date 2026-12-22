import {marked, type Token, type MarkedToken, type Tokens} from 'marked'
import type {Doc} from './shell-types'

export type PublishKind = 'html' | 'pdf' | 'print' | 'docx'
type Snapshot = Pick<Doc,'id'|'revision'|'path'|'name'|'kind'|'text'>
export function freezeSource({id,revision,path,name,kind,text}:Doc): Snapshot {
  return {id,revision,path,name,kind,text}
}
export function isCurrent(s:Snapshot,d:Doc) {
  return s.id===d.id && s.revision===d.revision && s.path===d.path && s.name===d.name && s.kind===d.kind && s.text===d.text
}

const limit = 20*1024*1024
const encoder = new TextEncoder()
const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
const style = [
  '@page{margin:18mm}',
  'body{margin:2rem auto;padding:0 1rem;max-width:46rem;color:#213242;background:white;font:17px/1.55 Georgia,serif;overflow-wrap:anywhere}',
  'h1,h2,h3,h4,h5,h6{font-family:system-ui,sans-serif;line-height:1.2;break-after:avoid}',
  'p{orphans:3;widows:3}pre,code{white-space:pre-wrap;font-size:.88em;background:#f3f6f8}pre{padding:1em}',
  'blockquote{margin-left:0;padding-left:1em;border-left:3px solid #9ac8bf}',
  'table{width:100%;table-layout:fixed;border-collapse:collapse;font:.82em/1.4 system-ui,sans-serif}',
  'td,th{border:1px solid #c1cdd3;padding:.4em;text-align:left;overflow-wrap:anywhere}th{background:#eef4f3}',
  'img{display:block;max-width:100%;height:auto;margin:.8em auto}small{font:.8em system-ui,sans-serif;color:#526778}',
  '@media print{body{margin:0;padding:0;max-width:none;font-size:11pt} img{max-height:200mm;object-fit:contain}tr,img{break-inside:avoid}thead{display:table-header-group}}'
].join('\n')

function localPath(href:string) {
  try {
    const decoded = decodeURIComponent(href)
    if (/[\\:\x00-\x1f?#]/.test(decoded) || !/\.(?:png|jpe?g|gif|webp)$/i.test(decoded)) return
    const parts = decoded.split('/')
    if (parts.some(p=>!p || p.startsWith('.') && p!=='.')) return
    return parts.filter(p=>p!=='.').map(encodeURIComponent).join('/')
  } catch { return }
}

// Rasterize only after explicit approval to strip EXIF and animation.
export async function rasterSnapshot(data:string) {
  if (data.length>28_000_000 || !/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error()
  const image = new Image()
  image.src = data
  await image.decode()
  const {naturalWidth:width,naturalHeight:height}=image
  if (!width || !height || width*height>12_000_000 || Math.max(width,height)>8192) throw new Error()
  const canvas=document.createElement('canvas')
  canvas.width=width
  canvas.height=height
  const context=canvas.getContext('2d')
  if (!context) throw new Error()
  context.drawImage(image,0,0)
  const png=canvas.toDataURL('image/png')
  if (!png.startsWith('data:image/png;base64,') || png.length>limit) throw new Error()
  return png
}

// Only generated tags can reach the preview or offline document.
export function publishDocument(source:Snapshot, approved:ReadonlyMap<string,string>=new Map(), linked=false, approvedLinks:readonly string[]=[] ) {
  if (encoder.encode(source.text).length>2*1024*1024) throw new Error('Choose a document under 2 MiB for offline export.')
  const warnings=new Set<string>()
  const images=new Set<string>()
  const links=new Set<string>()
  let included=0, tables=0, assetSize=0, count=0
  function literal(value:string) {
    const safe=value.replace(/(?:https?:\/\/|file:\/\/|(?:^|(?<=[\s("'=]))(?:[a-z]:[\\/]|\\\\|\/(?=\S)|~\/))[^\r\n"<>]*/gi,'[address omitted]')
      .replace(/\bsk-(?:flux-|ant-)?[a-zA-Z0-9_-]{12,}/g,'[key omitted]')
    if (safe!==value) warnings.add('Potential private paths or keys were omitted. Check the preview.')
    return safe.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'","&#39;")
  }
  function image(token:Tokens.Image) {
    const key=localPath(token.href)
    if (!key || !source.path) {
      warnings.add('Remote, unsupported or unavailable images were omitted.')
      return ''
    }
    images.add(key)
    if (images.size>64) throw new Error('Choose a document with up to 64 local images.')
    const png=approved.get(key)
    if (!png) return ''
    assetSize+=png.length
    if (assetSize>limit) throw new Error('Reduce the included images to fit the 20 MiB output limit.')
    if (!/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(png)) throw new Error('Unable to include this image.')
    included++
    return '<img alt="'+literal(token.text)+'" src="'+png+'">'
  }
  function render(tokens:Token[],depth=0):string {
    if (depth>40) throw new Error('This document is nested too deeply to export.')
    const children=(list:Token[])=>render(list,depth+1)
    const wrap=(tag:string,list:Token[])=>'<'+tag+'>'+children(list)+'</'+tag+'>'
    return tokens.map(raw=>{
      if (++count>120_000) throw new Error('This document has too many elements to export.')
      const token=raw as MarkedToken
      switch(token.type) {
        case 'heading': return wrap('h'+token.depth,token.tokens)
        case 'paragraph': return wrap('p',token.tokens)
        case 'strong': case 'em': case 'del': case 'blockquote': return wrap(token.type,token.tokens)
        case 'br': case 'hr': return '<'+token.type+'>'
        case 'list':
          if (token.ordered && typeof token.start==='number' && token.start!==1)
            return '<ol start="'+token.start+'">'+children(token.items)+'</ol>'
          return wrap(token.ordered?'ol':'ul',token.items)
        case 'list_item': return wrap('li',token.tokens)
        case 'checkbox': return token.checked?'☑ ':'☐ '
        case 'codespan': return '<code>'+literal(token.text)+'</code>'
        case 'code': return '<pre><code>'+literal(token.text)+'</code></pre>'
        case 'image': return image(token)
        case 'link':
          try {
            const url=new URL(token.href)
            if(url.protocol==='https:' && !url.username && !url.password && !url.search && url.href.length<=2048 &&
                !/sk-(?:flux-|ant-)?[a-z0-9_-]{12,}/i.test(decodeURIComponent(url.href)) && links.size<100){
              links.add(url.href)
              const index=approvedLinks.indexOf(url.href)
              if(index>=0)return '<span data-reference="'+index+'">'+children(token.tokens)+'</span>'
            }
          }catch{ /* Local, malformed and private references stay as labels. */ }
          warnings.add('Links are shown as text. Destinations are omitted.')
          return children(token.tokens)
        case 'table': {
          tables++
          if (token.header.length>8) warnings.add('Wide tables may wrap. Check the preview before printing.')
          const row=(cells:Tokens.TableCell[],tag:string)=>'<tr>'+cells.map(cell=>wrap(tag,cell.tokens)).join('')+'</tr>'
          return '<table><thead>'+row(token.header,'th')+'</thead><tbody>'+token.rows.map(cells=>row(cells,'td')).join('')+'</tbody></table>'
        }
        case 'text': return token.tokens?children(token.tokens):literal(token.text.replace(/&#(33|34|38|42|60|62|91|92|93|95|96|124|126);/g,(_,n)=>String.fromCharCode(Number(n))))
        case 'escape': return literal(token.text)
        case 'space': case 'def': return ''
        default: warnings.add('Unsupported HTML or formatting was omitted.'); return ''
      }
    }).join('')
  }
  let body:string
  if (['md','markdown'].includes(source.kind.toLowerCase())) {
    let text=source.text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n')
    if (/^---[ \t]*\n/.test(text)) {
      const header=text.match(/^---[ \t]*\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/)
      if (!header) throw new Error('Check the closing line of the properties block before exporting.')
      text=text.slice(header[0].length)
      warnings.add('Document properties were omitted.')
    }
    text=text.replace(/\\\\[^\s\\]+\\[^\r\n]*/g,()=>{
      warnings.add('Network paths were omitted.')
      return '[network path omitted]'
    }).replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|iframe|object|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,()=>{
      warnings.add('HTML comments and active content were omitted.')
      return ''
    }).replace(/(!?)\[\[([^\]\n]+)\]\]/g,(_all,embed,name:string)=>{
      warnings.add('Vault links use display labels only. Embedded vault content is omitted.')
      return embed?'':(name.split('|').at(-1)??'').split('/').at(-1)??''
    })
    body=render(marked.lexer(text,{gfm:true}))
  } else body='<pre>'+literal(source.text)+'</pre>'
  if (linked) body+='<p><small>Linked values are last-approved snapshots. Sources were not refreshed.</small></p>'
  const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="'+policy+'"><title>Offline report</title><style>'+style+'</style></head><body><main>'+body+'</main></body></html>'
  if (encoder.encode(html).length>limit) throw new Error('Reduce the report to fit the 20 MiB output limit.')
  return {html,body,tables,included,links:[...links],images:[...images],warnings:[...warnings]}
}
