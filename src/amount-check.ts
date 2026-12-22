type NamedAmount={subject:string;relation:string;currency:string;amount:string}

// Deliberately limit this check to explicit named monetary amounts. A label
// or a simple monetary verb can establish an assignment without inference.
const clause=/^(?<subject>[\p{Lu}][\p{L}\p{N}'’-]{0,31}(?: +[\p{Lu}\p{N}][\p{L}\p{N}'’-]{0,31}){0,3})(?:\s*:\s*|\s+(?<relation>costs?|paid|pays|spent|spends|owes|owed|received|receives)\s+)(?<before>[-+]?)(?<currency>[$£€])(?<after>[-+]?)(?<whole>\d{1,3}(?:,\d{3})+|\d+)(?:\.(?<fraction>\d+))?$/u
const genericSubject=/^(?:i|we|you|he|she|they|it|this|that|both|all|other|others|total|subtotal|balance|combined|grand total)\b/i

function namedAmount(text:string):NamedAmount|undefined{
  const clean=text.trim().replace(/^[-*•]\s+/,'').replace(/\*\*|__/g,'')
  if(clean.length>256)return
  const fields=clean.match(clause)?.groups
  if(!fields || genericSubject.test(fields.subject) || (fields.before && fields.after))return
  const whole=fields.whole.replace(/,/g,'').replace(/^0+(?=\d)/,'')
  const fraction=(fields.fraction??'').replace(/0+$/,'')
  const sign=fields.before==='-' || fields.after==='-'?'-':''
  return {subject:fields.subject.toLowerCase().replace(/ +/g,' '),relation:fields.relation??':',
    currency:fields.currency,amount:sign+whole+(fraction?'.'+fraction:'')}
}

function amounts(text:string):NamedAmount[]|undefined{
  const result:NamedAmount[]=[]
  for(const sentence of text.split(/[;\n]+|\.(?=\s|$)/)){
    if(!/[$£€]/.test(sentence))continue
    // Accept coordinated assignments only if every member is an explicit
    // subject and amount. Do not interpret aggregate or qualified amounts.
    for(const part of sentence.split(/,\s+(?:and\s+)?|\s+and\s+/i)){
      const amount=namedAmount(part)
      if(!amount)return
      result.push(amount)
    }
  }
  return result
}

function uniqueAmounts(amounts:NamedAmount[]){
  const result=new Map<string,NamedAmount|null>()
  for(const entry of amounts){
    const previous=result.get(entry.subject)
    if(previous===undefined)result.set(entry.subject,entry)
    else if(previous && (previous.amount!==entry.amount || previous.currency!==entry.currency || previous.relation!==entry.relation))
      result.set(entry.subject,null)
  }
  return result
}

// A mismatch requires one clear recorded amount for the asserted subject and
// the borrowed amount assigned to a different subject in the same currency.
// Multiple values, differing verbs or qualified amounts remain ambiguous.
export function mismatchedAmount(statement:string,source:string):boolean{
  const recorded=amounts(source),asserted=amounts(statement)
  if(!recorded || !asserted)return false
  const bySubject=uniqueAmounts(recorded)
  const owners=new Map<string,string|null>()
  for(const entry of bySubject.values()){
    if(!entry)continue
    const key=entry.relation+':'+entry.currency+entry.amount
    owners.set(key,owners.has(key)?null:entry.subject)
  }
  for(const claim of uniqueAmounts(asserted).values()){
    if(!claim)continue
    const actual=bySubject.get(claim.subject)
    if(!actual || actual.currency!==claim.currency || actual.amount===claim.amount)continue
    if(actual.relation!==':' && claim.relation!==':' && actual.relation!==claim.relation)continue
    const relation=actual.relation===':'?claim.relation:actual.relation
    const owner=owners.get(relation+':'+claim.currency+claim.amount) ?? owners.get('::'+claim.currency+claim.amount)
    if(owner && owner!==claim.subject)return true
  }
  return false
}
