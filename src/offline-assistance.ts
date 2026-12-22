import {decisionPassages} from './decision-passages'
import {groundResponse, type GroundedResponse} from './intelligence'
import type {ResultRequest} from './results'

// Use the original line, including any date, question or qualification. Never
// infer which event caused another, or turn a quoted instruction into a ruling.
export function decisionExcerpts(request:ResultRequest, result:GroundedResponse) {
  if(!result.withheld || !result.causalHold || request.kind!=='Summarize' ||
      request.scopeId!=='document' || request.sources || request.usesReference || request.aggregate ||
      !['md','markdown','txt'].includes(request.fileKind))return []
  const source=request.text
  const scan=decisionPassages(source)
  if(!scan.complete || scan.unclosed || scan.matches.length!==scan.total || scan.matches.some(row=>!row.text))return []
  const matches:{line:number;text:string}[]=[]
  for(const {line,text} of scan.matches){
    if(!text || !/\b(?:approved|rejected|withdrew|withdrawn|revoked|rescinded|cancelled|canceled|decided|postponed|superseded|reversed|do not|must not)\b/i.test(text))continue
    // Partial citation sets must not turn an earlier decision into the last one.
    if(!result.quotes.some(q=>text.includes(q)) || source.indexOf(text)!==source.lastIndexOf(text))return []
    matches.push({line,text})
  }
  return matches.length>=2 ? matches : []
}

// A heading in model prose is not permission to edit. Derive one local
// shortening from the entire original selection, then require exact agreement
// with BOTH the provider's plain lead and its explicitly labelled replacement.
export function recoverShortening(request:ResultRequest, raw:unknown, grounded:GroundedResponse, document:string) {
  const {text,question}=request
  if(request.kind!=='Ask' || request.scopeId!=='selection' || !request.identity ||
      request.sources || request.aggregate || request.styleOnly || request.styleReference ||
      request.guidedWriting || request.usesReference || !['md','markdown','txt'].includes(request.fileKind) ||
      grounded.unsupported || grounded.withheld || grounded.rewrite || grounded.quotes.length!==1 ||
      grounded.quotes[0]!==text || !raw || typeof raw!=='object' || Object.hasOwn(raw,'rewrite') ||
      text.length>380 || !text || document.indexOf(text)<0 || document.indexOf(text)!==document.lastIndexOf(text))return
  const editIntent=/^(?:please )?shorten (?:this|the|my|the selected) (?:sentence|passage|selection|text)\. (?:Preserve (?:its meaning|names, numbers, dates, qualifications and Markdown)\. )?(?:Return|Provide) a replacement(?: and cite the original| for review)?\.?$/i
  if(!editIntent.test(question.trim()))return
  if(!/^[\p{L}\p{M}\p{N} ,’'£€$%:-]+[.!?]?$/u.test(text))return
  const phrase=/\bmade the decision (not )?to\b/g
  if(text.match(phrase)?.length!==1)return
  const candidate=text.replace(phrase,'decided $1to')
  const lines=grounded.answer.trim().split(/\r?\n/).filter(line=>line.trim())
  if(lines.length!==3 || lines[0]!==candidate || !/^#{1,3} Rewrite$/i.test(lines[1]) ||
      (lines[2]!==candidate && lines[2]!=='**'+candidate+'**'))return
  const checked=groundResponse({...raw,rewrite:candidate},text,'ask',question)
  if(!checked.withheld && !checked.unsupported && checked.rewrite===candidate)return candidate
}
