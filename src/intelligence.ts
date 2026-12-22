import {mismatchedAmount} from './amount-check'
import {unsupportedCausality} from './causal-evidence'
import {taskEvidence} from './task-evidence'
import {approvalCheck,changedQualification,quoteContext,substitutedActor,unsupportedCommitment} from './claim-checks'
export interface GroundedTask {
  task: string;
  owner: string;
  date: string;
  quote: string;
}

export interface GroundedItem { value: string; quote: string }

export interface GroundedResponse {
  answer: string;
  quotes: string[];
  citations?: {claim: string; quote: string}[];
  tasks: GroundedTask[];
  unsupported: boolean;
  decisionConflict?: boolean;
  causalHold?: boolean;
  withheld?: boolean;
  rewrite?: string;
  presets?: Partial<Record<'People' | 'Dates' | 'Amounts', GroundedItem[]>>;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function exactQuote(value: unknown, source: string): string | null {
  if(typeof value!=='string'||!value.trim())return null;
  const offset=source.indexOf(value);
  return offset>=0 && source.indexOf(value,offset+1)===-1 ? value : null;
}

function numericClaims(text: string) {
  return text.match(/[£€$]?[-+]?\d+(?:[.,]\d+)*(?:%|[A-Za-z]{1,3}\b)?/g) ?? [];
}

function hasNumericSupport(text: string, evidence: string) {
  const facts = new Set(numericClaims(evidence));
  // Only consecutive list labels count as formatting. Amounts and dates
  // within those entries still require evidence.
  const labels=[...text.matchAll(/(?:^|[:;\n])\s*(\d{1,3})\)\s+/g)]
  if(labels.length>=2 && labels.every((m,i)=>Number(m[1])===i+1)){
    text=text.replace(/(^|[:;\n])\s*\d{1,3}\)\s+/g,'$1 ')
  }
  return numericClaims(text).every(claim => facts.has(claim));
}

export function groundResponse(response: unknown, source: string, action?: string, question=''): GroundedResponse {
  const value = record(response);
  if (!value || typeof value.answer !== 'string' || !value.answer.trim() || !Array.isArray(value.evidence))
    throw new Error('The provider returned an invalid response.');
  const quotes = new Set<string>();
  const citations: {claim: string; quote: string}[] = [];
  let unsupported = false;
  const reviewDecision = action==='ask'||action==='summarize'||action==='analyze'
  const contexts:ReturnType<typeof quoteContext>[]=[]
  const checkApproval=reviewDecision?approvalCheck(source):undefined
  let conflict=false
  for (const entry of value.evidence) {
    const quote = exactQuote(record(entry)?.quote, source);
    if (!quote) { unsupported = true; continue; }
    quotes.add(quote);
    // Read the whole surrounding clause, including a clipped question mark
    // or trailing condition, before evaluating an exact substring.
    const context=quoteContext(source,quote)
    if(reviewDecision)contexts.push(context)
    const claim = record(entry)?.claim;
    if (claim !== undefined) {
      if (typeof claim === 'string' && claim.trim() && hasNumericSupport(claim, quote)) {
        if(checkApproval?.(claim,[context],false))conflict=true
        else if(value.answer.includes(claim)) citations.push({ claim, quote });
        else if(!reviewDecision || typeof value.rewrite==='string') unsupported=true;
      } else unsupported = true;
    }
  }

  const tasks: GroundedTask[] = [];
  const presets: GroundedResponse['presets'] = {};
  if (action === 'extract') {
    if (!Array.isArray(value.tasks)) throw new Error('The provider returned an invalid task list.');
    for (const item of value.tasks) {
      const task = record(item);
      const quote = exactQuote(task?.quote, source);
      if (!task || !quote || typeof task.task !== 'string' || !task.task.trim() || !quote.includes(task.task)) {
        unsupported = true;
        continue;
      }
      const assignment=taskEvidence(source,quote,task.task,task.owner,task.date);
      if(!assignment){ unsupported=true; continue; }
      const {owner,date}=assignment;
      if ((task.owner ?? '') !== owner || (task.date ?? '') !== date) unsupported = true;
      tasks.push({ task: task.task, owner, date, quote });
      quotes.add(quote);
    }
    const alternatives = record(value.presets);
    if(value.presets!==undefined && !alternatives)unsupported=true;
    for (const preset of ['People', 'Dates', 'Amounts'] as const) {
      const entries = alternatives?.[preset];
      if (!Array.isArray(entries)) {
        if(entries!==undefined)unsupported=true;
        continue;
      }
      presets[preset] = entries.flatMap(entry => {
        const item = record(entry);
        const quote = exactQuote(item?.quote, source);
        if (!quote || typeof item?.value !== 'string' || !item.value.trim() || !quote.includes(item.value)) {
          unsupported = true;
          return [];
        }
        quotes.add(quote);
        return [{ value: item.value, quote }];
      });
    }
  }
  const evidence = [...quotes].join('\n');
  if (!quotes.size || !hasNumericSupport(value.answer, evidence)) unsupported = true;

  const citedText=contexts.map(context=>context.text).join('\n')
  const proposed=action==='ask' && typeof value.rewrite==='string'?value.rewrite.trim():''
  const withheld=(answer:string):GroundedResponse=>({
    answer,withheld:true,unsupported:true,quotes:[...quotes],citations:[],tasks:[],rewrite:undefined,
  })
  if(conflict || checkApproval?.(value.answer,contexts) ||
      proposed && checkApproval?.(proposed,contexts)){
    return {...withheld('Check the decision in the source. The proposed wording may reverse or omit an approval or withdrawal.'),decisionConflict:true}
  }
  // The captured request text is the actual replacement scope. A citation
  // may be only a substring of it and cannot narrow that scope.
  if(proposed && changedQualification(source,proposed,question))
    return withheld('Check the original wording. The suggested rewrite may have changed a restriction or negation.')
  if(reviewDecision && (mismatchedAmount(value.answer,source) ||
      proposed && mismatchedAmount(proposed,source)))
    return withheld('Check which amount belongs to each person or item. The proposed amounts conflict with the source.')
  if(reviewDecision && (substitutedActor(value.answer,source,contexts,question) ||
      proposed && substitutedActor(proposed,source,contexts,question)))
    return withheld('Check who performed the action. The name in the proposed wording does not match the quoted passage.')
  if(reviewDecision && (unsupportedCommitment(value.answer,citedText) ||
      proposed && unsupportedCommitment(proposed,citedText)))
    return withheld('Check who committed to the task and when. The quoted passages do not clearly support that assignment.')
  if(reviewDecision && (unsupportedCausality(value.answer,source,[...quotes]) ||
      proposed && unsupportedCausality(proposed,source,[...quotes]) ||
      citations.some(({claim,quote})=>unsupportedCausality(claim,source,[quote]))))
    return {...withheld('Check the cause and effect in the source. The quoted passages do not clearly support the proposed causal claim.'),causalHold:true}
  let rewrite: string | undefined;
  if (typeof value.rewrite === 'string' && value.rewrite.trim() && action === 'ask') {
    if (!unsupported && hasNumericSupport(value.rewrite, evidence)) rewrite = value.rewrite;
    else unsupported = true;
  }
  if(action==='extract' && Array.isArray(value.tasks) && tasks.length!==value.tasks.length){
    return {answer: tasks.length?'Only the assignments supported by the source are shown. Review the quoted passages before using them.':'No proposed assignment could be confirmed from the source.',
      quotes:[...quotes],citations:[],tasks,unsupported:true,presets}
  }
  return { answer: value.answer, quotes: [...quotes], citations, tasks, unsupported, rewrite, presets };
}
