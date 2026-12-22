// Narrow English warning signals only. A passing check is not proof of entailment.
export function negations(text:string){
  return (text.toLowerCase().replaceAll('’',"'").match(/\b(?:no|not|never|none|neither|nor|nobody|nothing|without|cannot|unless|except|hardly|rarely|\w+n't)\b/g)??[]).map(word=>word.endsWith("n't") || word==="cannot"?"not":word)
}

export function changedQualification(source:string,rewrite:string,question:string){
  if(!/\b(?:rewrite|rephrase|clarify|shorten|condense|paraphrase|preserv\w* (?:its |the )?meaning)\b/i.test(question) ||
     /^\s*(?:please\s+)?(?:reverse|negate)\b/i.test(question))return false
  const restrictions=(text:string)=>text.toLowerCase().match(/\b(?:must|only)\b/g)??[]
  return JSON.stringify(negations(source))!==JSON.stringify(negations(rewrite)) ||
    JSON.stringify(restrictions(source))!==JSON.stringify(restrictions(rewrite))
}

type QuoteContext={start:number;end:number;text:string}
export function quoteContext(source:string,quote:string):QuoteContext {
  const at=source.indexOf(quote)
  let start=at,end=at+quote.length
  while(start>0 && !/[.!?;\n]/.test(source[start-1]))start--
  if(!/[.!?;\n]/.test(source[end-1])){
    while(end<source.length && !/[.!?;\n]/.test(source[end]))end++
    if(end<source.length)end++
  }
  return {start,end,text:source.slice(start,end)}
}

type ActorSentence={actor:string;tail:string}
const actorName=/^\p{Lu}[\p{Ll}\p{M}'’-]+$/u
const nonActor=/^(?:He|She|They|We|You|It|This|That|These|Those|The|An|One|Anyone|Everyone|Someone|Nobody|Who|What|Where|When|Why|How)$/
const actorVerb=/^(?:reviewed|drafted|checked|wrote|sent|signed|filed|prepared|edited|submitted|completed)$/
function actorSentences(text:string):ActorSentence[]{
  const result:ActorSentence[]=[]
  for(const part of text.matchAll(/[^.!?\n]+[.!?]?/g)){
    const sentence=part[0].trim()
    if(!sentence.endsWith('.'))continue
    const [actor,...words]=sentence.slice(0,-1).trim().split(/\s+/)
    if(!actorName.test(actor) || nonActor.test(actor) || words.length<3 || words.length>15 ||
      !actorVerb.test(words[0]) || !words.every(word=>/^[\p{Ll}][\p{Ll}\p{M}'’-]*$/u.test(word)))continue
    result.push({actor,tail:words.join(' ')})
  }
  return result
}
function requestedRename(question:string,from:string,to:string){
  const request=question.trim().replace(/^please\s+/i,'').toLowerCase()
  return [`rename ${from} to ${to}`,`change ${from} to ${to}`,`replace ${from} with ${to}`].some(instruction=>{
    const prefix=instruction.toLowerCase()
    return request.startsWith(prefix) && (!request[prefix.length] || /[\s.!?,;:]/.test(request[prefix.length]))
  })
}
// Only identify a changed leading name when the rest of a short declarative
// sentence matches exactly, and the verified scope has one unambiguous actor.
export function substitutedActor(statement:string,source:string,contexts:QuoteContext[],question:string){
  const claims=actorSentences(statement)
  if(!claims.length || !contexts.length)return false
  const recorded=actorSentences(source)
  const cited=contexts.flatMap(context=>actorSentences(context.text))
  const sourceWords=new Set((source.match(/[\p{L}\p{M}'’-]+/gu)??[]).map(word=>word.toLowerCase().replace(/['’]s$/,'')))
  return claims.some(claim=>{
    if(sourceWords.has(claim.actor.toLowerCase()))return false
    const actors=new Set(recorded.filter(item=>item.tail===claim.tail).map(item=>item.actor))
    if(actors.size!==1)return false
    const actor=[...actors][0]
    return cited.some(item=>item.actor===actor && item.tail===claim.tail) && !requestedRename(question,actor,claim.actor)
  })
}

type Decision={subject:string;polarity:'positive'|'negative';withdrawal:boolean;start:number;end:number}
const negativeDecisions=[
  /\b(?:not|never|\w+n['’]t)\s+(?:(?:yet|been|be)\s+){0,3}approved?\b/i,
  /\b(?:was|were|is|been)\s+(?:declined|rejected|refused)\b/i,
  /\b(?:declined|rejected|refused)\s+(?:the\s+)?(?:launch|approval|request|proposal)\b/i,
  /\bapproval\s+(?:(?:has been|is|was)\s+)?(?:(?:subsequently|later|then)\s+)?(?:withdrawn|revoked|withheld|denied|not granted|rescinded)\b/i,
  /\b(?:withdrew|revoked|denied|rescinded)\s+(?:the\s+)?approval\b/i,
  /\b(?:unapproved|no\s+approval)\b/i,
  /\bapproval\s+(?:of|for)\s+[^.!?;]+?\s+(?:was|is|has been)\s+(?:(?:subsequently|later|then)\s+)?(?:withdrawn|revoked|withheld|denied|rescinded)\b/i,
  /\bapproval\s+(?:on|from)\s+[^.!?;]+?\s+(?:was|is|has been)\s+(?:(?:subsequently|later|then)\s+)?(?:withdrawn|revoked|rescinded)\b/i,
]
const positiveDecision=/\b(?:approved|approval\s+(?:(?:has been|was|is)\s+)?granted)\b/i
const uncertainReport=/\b(?:(?:does not|doesn['’]t|did not|didn['’]t) (?:state|say|indicate|establish|confirm|show) (?:whether|that|if)|(?:unknown|unclear|uncertain) whether)\b[^,;]*/gi
const conditionalDecision=/(?:^\s*proposal\s*:|\b(?:proposed\s+(?:approval|decision)|pending|awaiting|hypothetical|tentatively|provisionally|conditionally|in principle|subject to|only if|provided that|if)\b)/i
const withdrawal=/\b(?:withdrawn|withdrew|revoked|rescinded)\b/i
const passive=/\b(?:was|were|is|are|has|have|had|been|remains|wasn['’]t|weren['’]t|isn['’]t|aren['’]t|hasn['’]t|haven['’]t|hadn['’]t)\s+(?:(?:yet|not|never|been|be)\s+)*$/i
function subjectPhrase(text:string){
  const phrase=text.trim().replace(/^['“”" ]+/,'').replace(/^(?:the|a|an)\s+/i,'')
    .split(/\b(?:on|by|as|at|before|after|with|until|subject to|in principle|and)\b|[.,;!?]/i)[0]
    .trim().replace(/['“”"]+$/,'').toLowerCase()
  if(/^(?:approval|no approval|it|this|that|them|they|he|she|we|i|you|the|initial|earlier|prior|previous|old|original|)$/.test(phrase))return ''
  return phrase
}
function decisionSubject(sentence:string,signal:RegExpMatchArray){
  const index=signal.index??0
  const before=sentence.slice(0,index),after=sentence.slice(index+signal[0].length)
  // A withdrawal can explicitly specify the decision it cancels.
  const namedApproval=sentence.match(/\bapproval\s+(?:of|for)\s+(.+?)\s+(?:was|is|has been)\s+(?:(?:subsequently|later|then)\s+)?(?:withdrawn|revoked|withheld|denied|rescinded)\b/i) ??
    sentence.match(/\b(?:withdrew|revoked|denied|rescinded)\s+(?:the\s+)?approval\s+(?:of|for)\s+(.+)/i)
  if(namedApproval)return subjectPhrase(namedApproval[1])
  const prefixedApproval=sentence.match(/\b(?:the\s+)?([\p{L}-]+)\s+approval\s+(?:was|is|has been)\s+(?:(?:subsequently|later|then)\s+)?(?:withdrawn|revoked|withheld|denied|rescinded)\b/iu)
  if(prefixedApproval){
    const subject=subjectPhrase(prefixedApproval[1])
    // In 'the initial Monday approval', Monday is when it happened.
    // A bare determiner, timing word or qualification is not its subject.
    return /^(?:a|an|no|that|this|its|their|his|her|our|your|my|when|because|first|last|latest|final|later|subsequent|current|former|new|conditional|provisional|tentative|historical|temporary|preliminary|formal|informal|explicit|implicit|today|yesterday|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)$/i.test(subject)?'':subject
  }
  if(/\bapproval\b/i.test(signal[0]) && !/\b(?:approved?|declined|refused|rejected)\b/i.test(signal[0]))return ''
  // The explicit passive subject precedes the auxiliary; an active decision's
  // object follows the verb. Do not equate the deciding body with the subject.
  const prefixText=before+' '+signal[0].split(/\b(?:unapproved|approved?|declined|refused|rejected|withdrawn|revoked|rescinded)\b/i)[0]
  const passivePrefix=prefixText.match(passive)
  if(passivePrefix){
    let prefix=prefixText.slice(0,passivePrefix.index).split(/[:;,]/).at(-1)??''
    prefix=prefix.replace(/^.*\b(?:and|but)\s+/i,'')
    return subjectPhrase(prefix)
  }
  const activeObject=signal[0].match(/\b(?:declined|rejected|refused)\s+(.+)/i)?.[1]??after
  return subjectPhrase(activeObject)
}
function decisions(text:string):Decision[]{
  const result:Decision[]=[]
  for(const part of text.matchAll(/[^.!?;\n]+[.!?;]?/g)){
    if(part[0].trimEnd().endsWith('?') || /\b(?:and|but)\s+(?:subject to|only if|provided that|if|pending)\b/i.test(part[0]))continue
    const start=part.index??0
    for(const clause of part[0].replace(/[*_~]/g,'').split(/\b(?:and|but)\b/i)){
      if(conditionalDecision.test(clause))continue
      const sentence=clause.replace(uncertainReport,'').trim()
      const previous=result.at(-1)
      const sharedSubjectWithdrawal=previous?.start===start && previous.polarity==='positive'
        && /^(?:(?:then|later|subsequently)\s+)?(?:withdrawn|revoked|rescinded)\b/i.test(sentence)
      if(sharedSubjectWithdrawal && previous){
        result.push({...previous,polarity:'negative',withdrawal:true})
        continue
      }
      const negative=negativeDecisions.map(pattern=>sentence.match(pattern)).find(Boolean)
      const signal=negative??sentence.match(positiveDecision)
      if(!signal)continue
      const withdrawn=withdrawal.test(sentence)
      let subject=decisionSubject(sentence,signal)
      // A standalone withdrawal immediately following a named approval can
      // refer to that approval. Never reuse one named approval for another.
      if(!subject && withdrawn && result.at(-1)?.polarity==='positive')subject=result.at(-1)!.subject
      result.push({subject,polarity:negative?'negative':'positive',withdrawal:withdrawn,start,end:start+part[0].length})
    }
  }
  return result
}
function sameSubject(left:string,right:string){
  return !left || !right || left===right ||
    (!left.includes(' ') && right.endsWith(' '+left)) || (!right.includes(' ') && left.endsWith(' '+right))
}
// Exact quotes are necessary but not sufficient for a simple explicit approval
// claim. Check subject, polarity and a subsequent recorded withdrawal within the
// captured scope. This is a bounded English warning, not a semantic grader.
export function approvalCheck(source:string){
  const recorded=decisions(source)
  return (statement:string,contexts:QuoteContext[],checkLatest=true)=>{
    const asserted=decisions(statement)
    const cited=recorded.filter(item=>contexts.some(context=>item.start<context.end && context.start<item.end))
    // A simple affirmative go-ahead can omit the word "approved". Only
    // compare it to an explicit withdrawal of the named decision in scope.
    if(checkLatest && recorded.some(item=>item.withdrawal)){
      for(const part of statement.matchAll(/[^.!?;\n]+[.!?;]?/g)){
        if(part[0].trimEnd().endsWith('?') || conditionalDecision.test(part[0]))continue
        const proceed=part[0].trim().match(/^(?:yes,\s*)?(.+?)\s+(?:can|may)\s+(?:now\s+)?proceed\b/i)
        if(!proceed)continue
        const subject=subjectPhrase(proceed[1])
        if(!subject)continue
        const latest=recorded.filter(item=>item.subject && sameSubject(item.subject,subject)).at(-1)
        if(latest?.withdrawal && latest.polarity==='negative')return true
      }
    }
    return asserted.some(claim=>{
      const relevant=cited.filter(item=>sameSubject(item.subject,claim.subject))
      const matching=relevant.filter(item=>item.polarity===claim.polarity)
      if(!matching.length)return true
      if(!checkLatest || claim.polarity!=='positive' || asserted.some(other=>other.polarity==='negative' && sameSubject(other.subject,claim.subject)))return false
      // An earlier citation does not suppress a later explicit withdrawal of
      // the same decision. Independent decisions retain their own polarity.
      const latest=Math.max(...matching.map(item=>item.start))
      return relevant.some(item=>item.polarity==='negative' && item.start>=latest) || recorded.some(item=>item.withdrawal && item.polarity==='negative' && item.start>=latest && sameSubject(item.subject,claim.subject))
    })
  }
}

const deadline=/\b(?:\d{4}-\d\d-\d\d|\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2}|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/gi
const commitment=/^([\p{Lu}][\p{L}'’-]*)\s+(?:will|must|shall)\b/u
function statements(text:string){
  // Keep a directly following deadline label with its preceding commitment.
  const linked=text.replace(/[*_]/g,'').replace(/[.;\n]\s*(?=deadline\s*:)/gi,' ').replace(/;/g,'\n')
  return (linked.match(/[^.!?\n]+[.!?]?/g)??[]).map(s=>s.replace(/^[\s*•-]+/,'').replace(/^(?:commitments?:\s*)?(?:\d+\)\s*)?/i,'')).filter(s=>!s.endsWith('?'))
}

function commitmentTask(sentence:string){
  const body=sentence.replace(/^On [^,]{1,32},\s+/,'').replace(commitment,'')
    .replace(/\s*(?:\(Owner:|\(Deadline:|Deadline:).*$/i,'')
  const date=body.match(deadline)?.[0]
  const task=date?body.slice(0,body.indexOf(date)).replace(/\s+\b(?:by|before|on|until|at|due)\s*$/i,''):body
  return task.toLowerCase().replace(/\b(?:the|a|an|not)\b/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim()
}
function sameTask(source:string,claim:string){
  const actual=commitmentTask(source),asserted=commitmentTask(claim)
  return actual===asserted || (actual.startsWith(asserted+' ') && !!asserted) ||
    (asserted.endsWith(' it') && actual.startsWith(asserted.slice(0,-3)+' '))
}

// Numbers occurring elsewhere in a list of quotes cannot establish who owes what.
export function unsupportedCommitment(answer:string,evidence:string){
  const statementsByOwner=new Map<string,string[]>()
  for(const sentence of statements(evidence)){
    const name=sentence.replace(/^On [^,]{1,32},\s+/,'').match(commitment)?.[1]
    if(!name)continue
    const list=statementsByOwner.get(name)??[]
    list.push(sentence)
    statementsByOwner.set(name,list)
  }
  // A plural Owners list claims that each named person is an assignee.
  // A question mentioning someone does not establish that assignment.
  for(const match of answer.matchAll(/(?:^|[.;\n])\s*Owners:\s*([^.;\n]+)/gi)){
    const names=match[1].split(/\s*(?:,|\band\b)\s*/i).map(name=>name.trim()).filter(Boolean)
    if(statementsByOwner.size && names.length && names.every(name=>/^[\p{Lu}][\p{L}'’-]*$/u.test(name)) &&
       names.some(name=>!statementsByOwner.has(name)))return true
  }
  for(const sentence of statements(answer)){
    const owner=sentence.match(commitment)?.[1]
    if(!owner || /^(?:I|We|You|He|She|They|It|This|That|Who|When|What|How|Where|There|Here|Launch|Work|Payment|Approval|Delivery)$/.test(owner))continue
    const sources=statementsByOwner.get(owner)
    if(!sources?.length)return true
    const dates=sentence.match(deadline)??[]
    if(!sources.some(source=>{
      if(JSON.stringify(negations(source))!==JSON.stringify(negations(sentence)) || !sameTask(source,sentence))return false
      const supported=(source.match(deadline)??[]).map(d=>d.toLowerCase())
      return dates.every(d=>supported.includes(d.toLowerCase()))
    }))return true
  }
  return false
}
