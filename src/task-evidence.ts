const uncertain=/\b(?:if|unless|whether|might|could|would|should|may|maybe|possibly|hypothetical|propos(?:al|ed)|pending|consider|suggest(?:ed|ion)?|not|never|cannot|no longer|cancel(?:led|ed)?|retract(?:ed)?|withdrawn|instead)\b|\b\w+n['’]t\b/i
const assignment=/^([\p{L}][\p{L}\p{M}'’-]*(?:\s+[\p{L}][\p{L}\p{M}'’-]*){0,3})\s+(?:will|must|shall|is to|needs to|has to|agreed to|committed to)\s+/iu
const imperative=/^(?:please\s+)?(?:send|check|book|draft|write|prepare|review|submit|file|complete|finish|deliver|update|call|contact|schedule|arrange|confirm|report|create|publish|read|edit|pay|order|follow up|make|bring|collect|test|verify|fix|add|remove|discuss|provide|share|respond|ensure|notify|return|meet|organize|organise|launch|sign|approve|record|assign|upload|download|save|close|open)\b/i
const deadline=/\b(?:by|before|on|until|due(?:\s+on)?|no later than)\s+(.+?)(?:[.!?;]|$)/i
const retraction=/\b(?:cancel(?:led|ed)?|retract(?:ed)?|withdrawn|rescinded|no longer|will not|must not|do not|don['’]t|won['’]t)\b/i

function quoted(source:string,at:number){
  const prefix=source.slice(0,at)
  return (prefix.match(/"/g)?.length??0)%2===1 || prefix.lastIndexOf('“')>prefix.lastIndexOf('”') || prefix.lastIndexOf('‘')>prefix.lastIndexOf('’')
}

// A unique quote can span multiple sentences. Resolve the actual action inside
// it, then check that clause and its assignment against the original source.
export function taskEvidence(source:string,quote:string,task:string,claimedOwner:unknown,claimedDate:unknown){
  const offset=quote.indexOf(task)
  if(offset<0 || quote.indexOf(task,offset+1)>=0)return null
  const at=source.indexOf(quote)+offset
  // quoteContext looks up its argument globally, whereas a task string may
  // recur elsewhere. Anchor both ends at the unique evidence occurrence.
  let start=at,end=at+task.length
  while(start>0 && !/[.!?;\n]/.test(source[start-1]))start--
  while(end<source.length && !/[.!?;\n]/.test(source[end]))end++
  if(end<source.length)end++
  const sentence=source.slice(start,end).trim().replace(/^[•*\-]\s*/,'')
  if(sentence.endsWith('?') || /[.!?;\n]/.test(task))return null
  // A date or owner in the next coordinated assignment is not evidence for this one.
  const clauses=sentence.split(/\s+(?:and|but)\s+(?=[\p{L}'’\-]+(?:\s+[\p{L}'’\-]+){0,3}\s+(?:will|must|shall|needs to|agreed to)\s+)/iu)
  const matches=clauses.filter(text=>text.includes(task))
  if(matches.length!==1)return null
  const clause=matches[0].replace(/[,\s]+$/,'')
  // The month May is not an uncertainty marker when adjacent to a day.
  const modalityText=clause.replace(/\b(?:\d{1,2}\s+May|May\s+\d{1,2})\b/gi,'')
  if(clause.endsWith('?') || uncertain.test(modalityText) || quoted(source,at) || /[“”"]/.test(clause))return null
  const assigned=clause.match(assignment)
  const body=assigned?clause.slice(assigned[0].length):clause.replace(/^please\s+/i,'')
  const action=body.replace(/[.!;\s]+$/,'')
  const timing=action.match(deadline)
  const bare=timing? action.slice(0,timing.index).trimEnd():action
  if((!assigned && !imperative.test(body)) || (task!==bare && task!==action))return null
  if(/^(?:send|check|book|write|review|schedule|submit|prepare|upload|assign|deliver|publish|update|pay|edit)$/i.test(bare) ||
      /\s(?:the|a|an|to|for|with|by|and|of)$/i.test(bare))return null
  const later=source.slice(end).match(/[^.!?;\n]+[.!?;]?/g)??[]
  const actor=assigned?.[1].toLowerCase()
  for(const [index,line] of later.entries()){
    const text=line.trim()
    if(text.endsWith('?')||!retraction.test(text))continue
    if(!index && /^(?:cancel (?:that|this)\b|(?:that|this|the|previous|earlier)\s+(?:task|assignment|instruction|commitment)\b)/i.test(text))return null
    const other=text.match(/^([\p{L}'’\-]+(?:\s+[\p{L}'’\-]+){0,3}?)\s+(?:will not|must not|won['’]t|no longer)\s+/iu)?.[1]
    if(actor && other && other.toLowerCase()!==actor)continue
    if(text.toLowerCase().includes(bare.toLowerCase()))return null
  }
  const owner=typeof claimedOwner==='string' && assigned?.[1]===claimedOwner && quote.includes(claimedOwner)?claimedOwner:''
  const due=body.match(deadline)?.[1].trim()
  const date=typeof claimedDate==='string' && due===claimedDate && quote.includes(claimedDate)?claimedDate:''
  return {owner,date}
}
