import type {VaultFile} from '../vault-resolve'
import type {Status} from './curated-evidence'

const fold=(value:string)=>value.normalize('NFC').toLowerCase()
type Hint='Title'|'Alias'|'Link'|'Link context'|'Linked to current note'

// Suggestions use the existing index. A suggestion never reads or selects a note.
export function suggestSources(notes:readonly VaultFile[],phrase:string,related:ReadonlySet<string>){
  const needle=fold(phrase.trim())
  const ranked:{file:VaultFile;reason:Hint;priority:number}[]=[]
  if(!needle)return ranked
  for(const file of notes){
    if(file.kind!=='note')continue
    const contains=(s:string)=>fold(s).includes(needle)
    const reason=contains(file.name)?'Title':file.aliases.some(contains)?'Alias':
      file.links.some(link=>contains(link.target))?'Link':
      file.links.some(link=>contains(link.context))?'Link context':
      related.has(file.path)?'Linked to current note':null
    if(reason){
      const priority=reason==='Title'?0:reason==='Alias'?1:reason==='Link'?2:reason==='Link context'?3:4
      ranked.push({file,reason,priority})
    }
  }
  return ranked.sort((a,b)=>a.priority-b.priority)
}

export type EvidenceLine={id:string;quote:string;line:number;status:Status}
export type Signal={left:number;right:number;reason:'Same wording'|'Different dates'|'Different amounts'|'Different negation'|'Conflicting life events'}
const slots=[
  {reason:'Different dates',pattern:/\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{4}-\d\d-\d\d)\b/g},
  {reason:'Different amounts',pattern:/(?<![\w.,$€£+−-])(?:[+−-]?[$€£]|[$€£][+−-]?)\d+(?:[.,]\d+)*(?!\w|%|[.,]\d)|(?<![\w.,$€£+−-])[+−-]?\d+(?:[.,]\d+)*%/g},
  {reason:'Different negation',pattern:/\bnot\s+/g}
] as const

// Compare like units only. Keep the decimal as digits to avoid rounding
// large amounts. Decline ambiguous comma decimals and malformed groupings.
function amount(token:string){
  const unit=token.match(/[$€£%]/)?.[0]
  const digits=token.replace(/[$€£%+−-]/g,'')
  if(!unit||!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(digits))return
  const [whole,fraction='']=digits.replaceAll(',','').split('.')
  const normalized=whole.replace(/^0+(?=\d)/,'')+'.'+fraction.replace(/0+$/,'')
  return {unit,value:(normalized!=='0.'&&/[-−]/.test(token)?'-':'')+normalized}
}

// Only standalone assertions naming an explicit subject and year qualify.
// Do not infer a person from a pronoun, a title, or surrounding prose.
function lifeEvent(quote:string){
  const match=quote.normalize('NFC').trim().match(/^(\p{Lu}\p{Ll}[\p{Ll}\p{M}]*)(?: (died|passed away|was alive|was still alive)) in (\d{4})\.?$/u)
  if(!match||/^(?:He|She|They|It|We|You|This|That|These|Those|One|Another|Each|Either|Neither|Some|Many|Both|All|Others|None|Any|Few|Several|Someone|Somebody|Anyone|Anybody|Everyone|Everybody|Nobody|Noone|Who)$/u.test(match[1]))return
  return {subject:match[1],death:match[2]==='died'||match[2]==='passed away',year:Number(match[3])}
}

// Compare individual lines, never infer truth or turn discarded material
// into evidence. Exclude weak matches across unrelated subjects.
export function compareWording(lines:readonly EvidenceLine[]){
  const signals:Signal[]=[]
  const candidates=lines.map((item,i)=>{
    const s=fold(item.quote).trim().replace(/\s+/g,' ')
    if((item.status!=='canon'&&item.status!=='hypothesis')||s.length<12||/[?？]/.test(s))return
    return {i,s,id:item.id,event:lifeEvent(item.quote),patterns:slots.map(slot=>{
      const hits=s.match(slot.pattern)??[]
      if(!hits.length&&slot.reason==='Different negation')return {key:s,value:''}
      if(hits.length!==1)return
      const key=s.replace(slot.pattern,slot.reason==='Different negation'?'':'\0')
      if((key.match(/\p{L}/gu)??[]).length<7)return
      if(slot.reason==='Different amounts'){
        const parsed=amount(hits[0])
        if(!parsed)return
        return {key:key+parsed.unit,value:parsed.value}
      }
      return {key,value:hits[0]}
    })}
  })
  for(const left of candidates){
    if(!left)continue
    for(const right of candidates){
      if(!right||left.id===right.id||left.i>=right.i)continue
      const match=slots.find((_,i)=>{
        const a=left.patterns[i],b=right.patterns[i]
        return a&&b&&a.key===b.key&&a.value!==b.value
      })
      const a=left.event,b=right.event
      const contrary=a&&b&&a.subject===b.subject&&a.death!==b.death&&
        (a.death?a.year<b.year:b.year<a.year)
      const reason=left.s===right.s?'Same wording':contrary?'Conflicting life events':match?.reason
      if(reason)signals.push({left:left.i,right:right.i,reason})
    }
  }
  return signals.sort((a,b)=>Number(a.reason==='Same wording')-Number(b.reason==='Same wording'))
}
