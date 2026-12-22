import {quoteContext} from './claim-checks'

// Explicit English causal relations only. Phrase equality deliberately does
// not infer synonyms, changed subjects, or a link from two separate events.
const relation=/\b(?:(?:(?:is|are|was|were|been)\s+)?caused\s+by|caus(?:e|es|ed)|led\s+to|leads?\s+to|result(?:s|ed)?\s+(?:in|from)|(?:(?:is|are|was|were)\s+)?due\s+to|because(?:\s+of)?)\b/i
const leadingRelation=/^(because(?:\s+of)?|due\s+to)\s+([^,]+),\s+(.+)$/i
const leadingUncertainty=/\b(?:may|might|could|would|possibly|probably|perhaps|likely)\s+\p{L}+/u
const reverse=/\b(?:caused\s+by|from|due\s+to|because)\b/i
const label=/^(?:hypothesis|possible (?:cause|explanation)|speculation|unconfirmed (?:claim|explanation)|disputed claim)\s*:\s*/i
const qualifiedReport=/^(?:if\s+|(?:[^,;:]*?\b(?:unclear|uncertain|unknown|unproven|undetermined|disputed|denied|no evidence|insufficient evidence|not (?:established|confirmed|shown|known|prove(?:n)?|establish|confirm|show|conclude|know|state)|cannot (?:establish|confirm|show|conclude|know|state)|can['’]t (?:establish|confirm|show|conclude|know|state))\b[^,;:]*?|(?:the\s+)?(?:claim|hypothesis|possibility))\s+(?:that|whether|if)\s+)/i
const explanatoryDecline=/(?:^(?:no|unknown)|\b(?:is|remains)\s+(?:unknown|unclear|uncertain|ambiguous|limited|not confirmed)|\bcannot be confirmed|\bcannot resolve the disagreement|\b(?:cannot|may not|must not|is not permitted to)\s+(?:proceed|open(?: under the existing approval)?)|\b(?:cannot|can['’]t|do not)\s+(?:say|tell|determine|conclude|know)|\bdoes not state what\s+[^,;]+?\s+established)[, ]*$/i
const explanatoryLink=/^(?:because(?:\s+of)?|(?:(?:is|are|was|were)\s+)?due\s+to)$/i
const scheduledDue=/^(?:is|are|was|were)\s+due\s+to$/i
const modifier=/\s+\b(?:(?:may|might|could|would|possibly|probably|perhaps|likely|allegedly|never|not|cannot|(?:did|does|do|is|are|was|were|has|have|had)\s+not|\w+n['’]t)(?:\s+(?:have|has|had|be|been|possibly|probably|likely|not|never))*)\s*$/i
const disputedTail=/\s+(?:(?:is|are|was|were|remains?|has been|have been)\s+(?:unconfirmed|unproven|uncertain|disputed|denied|retracted|not (?:confirmed|established|proven))|(?:has|have) not been (?:confirmed|established|proven))\s*$/i
const laterQualification=/^(?:(?:this|that|the)\s+(?:causal\s+)?(?:claim|finding|link|conclusion|attribution)|this|that|it)\s+(?:(?:is|was|remains?|has been)\s+(?:unconfirmed|unproven|uncertain|disputed|denied|retracted|not (?:confirmed|established|proven))|has not been (?:confirmed|established|proven))\b/i

const nounDescriptor=String.raw`(?:(?:the|a|an|no)\s+)?(?:(?:possible|potential|probable|likely|alleged|suspected|disputed|unconfirmed|unknown|uncertain|unproven)\s+)?(?:(?:root|main|primary|major|contributing|sole)\s+)?causes?\s+(?:of|for)\s+`
const adverb=String.raw`(?:not|never|possibly|probably|perhaps|likely|allegedly)`
const copula=String.raw`(?:${adverb}\s+)?(?:(?:is|was|are|were)(?:n['’]t)?|(?:may|might|could|would|must|should|can|cannot)(?:\s+${adverb})?\s+(?:have\s+been|be))(?:\s+${adverb})?`
const nounEffectFirst=new RegExp(`^(${nounDescriptor})(.+?)\\s+(${copula})\\s+(.+)$`,'i')
const nounCauseFirst=new RegExp(`^(.+?)\\s+(${copula})\\s+(${nounDescriptor})(.+)$`,'i')
const leadingNounQualifier=new RegExp(String.raw`^${adverb}\b[,]?\s+`,'i')
const nounPrefix=/^(?:notably,\s*|[^,;:]+?\s+(?:found|reported|concluded|determined|identified)\s+(?:that\s+)?)/i
const emphasizedNoun=/\b(?:root|main|primary|major|sole)\b/i
const indefiniteNoun=/^(?:a|an)\s+/i
const qualifiedNoun=/\b(?:no|possible|potential|probable|likely|alleged|suspected|disputed|unconfirmed|unknown|uncertain|unproven)\b/i
const bareUnknown=/^(?:(?:yet |still |currently )?(?:not (?:yet )?known|unknown|unclear|uncertain|undetermined|unconfirmed|unproven|disputed|not determined|not established|being investigated|under investigation|pending investigation))$/i

type Claim={cause:string;effect:string;qualified:boolean;emphasized?:boolean;indefinite?:boolean}

function phrase(text:string){
  return text.trim().replace(/^[“”"' ]+|[“”"'.!?;, ]+$/g,'')
    .replace(/^(?:the|a|an)\s+/i,'').toLowerCase().replace(/\s+/g,' ')
}

// A relational noun needs an explicit predicate connecting both phrases.
// Do not infer a cause from a bare topic or an unknown complement.
function nounClaim(clause:string,labelled:boolean):Claim|undefined{
  const qualified=labelled || clause.endsWith('?') || qualifiedReport.test(clause)
  let body=clause.replace(qualifiedReport,'').replace(/[.!?;]$/,'').trim()
  const leadingQualified=leadingNounQualifier.test(body)
  body=body.replace(leadingNounQualifier,'')
  const prefix=body.match(nounPrefix)?.[0]??''
  const reportPrefix=prefix && !relation.test(prefix)?prefix:''
  const reportQualified=/\b(?:may|might|could|would|not|never|possibly|probably|allegedly)\b/i.test(reportPrefix)
  body=body.slice(reportPrefix.length)
  const disputed=disputedTail.test(body)
  body=body.replace(disputedTail,'').trim()
  const effectFirst=body.match(nounEffectFirst)
  const causeFirst=body.match(nounCauseFirst)
  const match=effectFirst??causeFirst
  if(!match)return
  const descriptor=effectFirst?match[1]:match[3]
  const predicate=effectFirst?match[3]:match[2]
  const cause=phrase(effectFirst?match[4]:match[1])
  const effect=phrase(effectFirst?match[2]:match[4])
  if(!cause || !effect || bareUnknown.test(cause) || bareUnknown.test(effect))return
  return {cause,effect,emphasized:emphasizedNoun.test(descriptor),indefinite:indefiniteNoun.test(descriptor),qualified:qualified || leadingQualified || reportQualified || disputed || qualifiedNoun.test(descriptor) || !/^(?:is|was|are|were)$/i.test(predicate)}
}

// A qualification on one clause must not mask a second causal assertion.
// Keep conjunctions inside a cause or effect unless both sides have a link.
function clauses(sentence:string){
  return sentence.split(/\s*(?:,\s*|\s+)\b(?:but|however|whereas)\b\s*[:,]?\s*/i).flatMap(part=>{
    const pieces=part.split(/(,\s*and\s+|,\s+|\s+and\s+)/i)
    const joined=[pieces[0]]
    for(let index=1;index<pieces.length;index+=2){
      const previous=joined.at(-1)!
      const piece=pieces[index+1]
      if(!relation.test(previous) || !relation.test(piece))joined[joined.length-1]=previous+pieces[index]+piece
      else joined.push(piece)
    }
    return joined
  })
}
function claims(text:string):Claim[]{
  const result:Claim[]=[]
  let previous:Claim|undefined
  let pendingLabel=false
  for(const sentence of text.matchAll(/(?:[^.!?;\n]|(?<=\d)\.(?=\d))+[.!?;]?/g)){
    for(const part of clauses(sentence[0].replace(/[*_~]/g,'').trim())){
      let clause=part.trim().replace(/^[•-]\s+/,'')
      if(previous && laterQualification.test(clause)){
        previous.qualified=true
        previous=undefined
        continue
      }
      const ownLabel=label.test(clause)
      const labelled=pendingLabel || ownLabel
      clause=clause.replace(label,'')
      pendingLabel=ownLabel && !clause
      if(!clause){previous=undefined;continue}
      const leading=clause.match(leadingRelation)
      if(leading){
        const cause=phrase(leading[2]),effect=phrase(leading[3])
        const qualified=labelled || clause.endsWith('?') || leadingUncertainty.test(leading[3])
        previous={cause,effect,qualified}
        result.push(previous)
        continue
      }
      let link=clause.match(relation)
      if(!link || link.index===undefined){previous=undefined;continue}
      let before=clause.slice(0,link.index).trim(),after=clause.slice(link.index+link[0].length).trim()
      // A reason for withholding a decision can contain a distinct factual
      // causal assertion. Check that assertion before exempting the decline.
      if(explanatoryLink.test(link[0]) && explanatoryDecline.test(before)){
        clause=after
        link=clause.match(relation)
        if(!link || link.index===undefined){previous=undefined;continue}
        before=clause.slice(0,link.index).trim()
        after=clause.slice(link.index+link[0].length).trim()
      }
      const noun=nounClaim(clause,labelled)
      if(noun){
        previous=noun
        result.push(previous)
        continue
      }
      // A noun such as 'the cause of the delay' is not a causal verb.
      if(/^causes?$/i.test(link[0]) && (/^(?:the|a|an|no|possible|unknown|root)$/i.test(before) || /^(?:of|for)\b/i.test(after))){
        previous=undefined
        continue
      }
      if(scheduledDue.test(link[0]) && /^be\b/i.test(after)){previous=undefined;continue}
      const qualified=labelled || clause.endsWith('?') || label.test(before) || qualifiedReport.test(before)
        || (explanatoryLink.test(link[0]) && explanatoryDecline.test(before))
        || modifier.test(before) || disputedTail.test(after.replace(/[.!?;]$/,''))
      before=before.replace(label,'').replace(qualifiedReport,'').replace(modifier,'').trim()
      after=after.replace(/[.!?;]$/,'').replace(disputedTail,'').trim()
      const left=phrase(before),right=phrase(after)
      if(!left || !right){previous=undefined;continue}
      const reversed=reverse.test(link[0])
      previous={cause:reversed?right:left,effect:reversed?left:right,qualified}
      result.push(previous)
    }
  }
  return result
}

function supportsPair(claim:Claim,evidence:Claim){
  return samePair(claim,evidence) && !(claim.emphasized && evidence.indefinite && !evidence.emphasized)
}

function samePair(a:Claim,b:Claim){
  return a.cause===b.cause && a.effect===b.effect
}

// Only quotes already verified as exact unique substrings may be passed in.
// Their own text must contain the relation. Also check the surrounding source
// and the captured scope for a clipped or explicitly contradicted assertion.
export function unsupportedCausality(statement:string,source:string,quotes:readonly string[]){
  const asserted=claims(statement).filter(claim=>!claim.qualified)
  if(!asserted.length)return false
  const recorded=claims(source)
  const supported=quotes.flatMap(quote=>{
    const surrounding=claims(quoteContext(source,quote).text)
    return claims(quote).filter(claim=>!claim.qualified && surrounding.some(context=>!context.qualified && supportsPair(claim,context)))
  })
  return asserted.some(claim=>!supported.some(item=>supportsPair(claim,item)) ||
    !recorded.some(item=>!item.qualified && supportsPair(claim,item)) ||
    recorded.some(item=>item.qualified && samePair(claim,item)))
}
