import { sameCapturedScope, type CapturedScope } from './provider-scope'
import type { CopilotResult } from './results'

// Only fixed prompts leave this function. Neither a reply nor a quote is
// interpolated into the next instruction, including untrusted document text.
const choices = [
  {
    label:'Check the latest decision',
    pattern:/\b(?:decision|approv(?:e[ds]?|al)|rejected|withdrawn|reversed|cancelled|superseded|postponed)\b/i,
    prompt:'Which decisions stand, which were reversed, and which remain uncertain? Quote the relevant passages in order. Preserve negations and flag conflicting statements.',
  },
  {
    label:'Find owners and deadlines',
    pattern:/\b(?:will|must|by|due|deadline|assigned|owner|action items?)\b|\[ \]/i,
    prompt:'List the actions, owners and deadlines stated in this source. Quote each commitment. Mark missing owners and dates as unknown.',
  },
  {
    label:'Check amounts and units',
    pattern:/[$€£¥]\s*\d|\b(?:amount|budget|costs?|revenue|price|total|USD|EUR|GBP)\b/i,
    prompt:'Quote each stated amount with its unit and time period. Flag inconsistent values, missing units or unclear periods. Do not infer totals.',
  },
  {
    label:'Find open questions',
    pattern:/\?|\b(?:unknown|unresolved|uncertain|pending|question|TBD)\b/i,
    prompt:'Which questions are still open and which have been answered? Cite the source for each and distinguish suggestions from confirmed answers.',
  },
  {
    label:'Separate facts from assumptions',
    prompt:'Which statements are explicit facts and which are assumptions or proposals? Quote the evidence and identify what remains unverified.',
  },
  {
    label:'Identify missing context',
    prompt:'What information is missing from this source? Quote the passages that leave gaps and suggest questions to resolve them.',
  },
]

export function followUps(result:CopilotResult, current:CapturedScope) {
  const request=result.request
  if(!result.generated || result.unsupported || !result.quotes.length || result.rewrite || request.usesReference ||
      request.sources || !/^(md|markdown|txt)$/.test(request.fileKind) ||
      !/^(document|selection|section-\d+)$/.test(request.scopeId) || !sameCapturedScope(request,current)) return []
  const evidence=result.quotes.join('\n')
  return choices.filter(choice=>choice.prompt!==request.question.trim() &&
    (!choice.pattern || choice.pattern.test(evidence))).slice(0,2)
}
