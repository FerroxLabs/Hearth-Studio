import type {AggregatePreview} from './analysis-brief'
import type {GroundedResponse} from '../intelligence'

// Only totals and record counts are released. The optional local spread and
// mean are not part of the model's evidence. Consume every claim in full.
const limitation=/^(?:(?:the|this) (?:summary|total|data|information|aggregate)(?: alone)? (?:cannot|does not|can't) (?:establish|show|determine|identify|reveal|explain)|there is (?:not enough|insufficient) (?:information|evidence|data) to (?:establish|show|determine|identify|reveal|explain)) (?:a trend|trends|the distribution|outliers|anomalies|causation|the cause|a cause|the reason)$/i
const countOnly=/^(?:there (?:are|is) |(?:the )?(?:summary|selection) includes )?(\d+) (?:selected |data |filtered )?(?:rows?|records?)$/i
const sum=/^(?:the )?(?:reviewed |combined |reported |selected |filtered )?(?:total(?:s|ed|led)?|sum)(?: is| of| was| equals| to| amounts to|:)?\s+(-?\d+(?:\.\d+)?)(?: ([a-z]{3}))?(?: (?:across|among|for|in|from) (?:all |the )?(\d+) (?:selected |filtered |data )?(?:rows?|records?))?$/i
const decimal=(s:string)=>s.replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'')

export function supportedSummary(answer:GroundedResponse,preview:AggregatePreview){
  if(answer.unsupported || answer.withheld || !answer.quotes.length)return false
  const fields=preview.fields.filter(f=>f.total!==undefined)
  const evidence=answer.quotes.flatMap(q=>q.split('\n'))
  const lines=answer.answer.split(/(?<!\d)\.|\.(?!\d)|[!;\n]/).map(s=>s.trim()).filter(Boolean)
  return lines.length>0 && lines.every(line=>{
    if(limitation.test(line))return true
    const count=countOnly.exec(line)
    if(count)return count[1]===String(preview.count) && evidence.some(s=>
      s.endsWith(' · '+count[1]+' records') || s.includes('/'+count[1]+' nonblank'))
    const named=fields.filter(field=>line.startsWith(field.name+' ')||line.startsWith(field.name+': '))
    const field=named.length===1?named[0]:!named.length&&fields.length===1?fields[0]:undefined
    if(!field?.total)return false
    const claim=named.length?line.slice(field.name.length).replace(/^:?\s+/,''):line
    const parts=sum.exec(claim)
    if(!parts || decimal(parts[1])!==decimal(field.total))return false
    if(parts[2] && parts[2].toUpperCase()!==(field.unit??(field.unitHint?'USD':'')))return false
    if(parts[3] && parts[3]!==String(preview.count))return false
    return evidence.some(s=>s.includes(JSON.stringify(field.name)+' · '+field.populated+'/'+preview.count+' nonblank · total '+field.total+' ·'))
  })
}
