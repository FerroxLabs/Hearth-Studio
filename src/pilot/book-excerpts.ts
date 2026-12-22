import {bookBytes,type BookPlan,type BookSourceTask} from './book-plan';
import type {BookCitation,BookStage,BookSummary} from './book-session';

type Candidate={start:number;end:number;anchor?:number};
const decision=/\b(?:approv\w*|cancel\w*|deni\w*|denied|withdraw\w*|withdrawn|withdrew|revers\w*|reject\w*|suspend\w*|stop\w*|must|not|never|no longer)\b/gi;
const sentences=new Intl.Segmenter(undefined,{granularity:'sentence'});

function trimRange(text:string,start:number,end:number):Candidate {
  const part=text.slice(start,end);
  const left=part.length-part.trimStart().length;
  const right=part.trimEnd().length;
  return {start:start+left,end:start+right};
}
function prefix(text:string,start:number,end:number,limit:number) {
  let finish=start,bytes=0;
  for(const character of text.slice(start,end)) {
    const width=bookBytes(character);
    if(bytes+width>limit)break;
    bytes+=width;
    finish+=character.length;
  }
  return finish;
}

// Read the exact original range. Prefer opening context and the first and last
// decision-like wording, including negations. This is selection of quotations,
// with no interpretation of whether a decision is authoritative or a conflict.
function sourceExcerpts(plan:BookPlan,task:BookSourceTask):BookSummary {
  const source=plan.sources.find(item=>item.id===task.sourceId)!;
  const original=source.text;
  let first:Candidate|undefined,firstDecision:Candidate|undefined,lastDecision:Candidate|undefined;
  for(const line of original.slice(task.start,task.end).matchAll(/[^\r\n]+/g)) {
    if(/^ {0,3}#{1,6}[ \t]/.test(line[0]))continue;
    for(const sentence of sentences.segment(line[0])) {
      const from=task.start+line.index+sentence.index;
      const candidate=trimRange(original,from,from+sentence.segment.length);
      if(candidate.end<=candidate.start)continue;
      first??=candidate;
      for(const hit of original.slice(candidate.start,candidate.end).matchAll(decision)) {
        const anchored={...candidate,anchor:candidate.start+hit.index};
        firstDecision??=anchored;
        lastDecision=anchored;
      }
    }
  }
  const fallback={start:task.start,end:task.end};
  const candidates=[first??fallback,firstDecision,lastDecision].filter((item):item is Candidate=>!!item);
  const citations:BookCitation[]=[];
  for(const candidate of candidates) {
    let start=candidate.start;
    if(candidate.anchor!==undefined && bookBytes(original.slice(start,candidate.anchor))>plan.summaryBytes/2)
      start=candidate.anchor;
    const end=prefix(original,start,candidate.end,plan.summaryBytes);
    if(end<=start)continue;
    if(citations.some(citation=>citation.start===start&&citation.end===end))continue;
    citations.push({sourceId:source.id,path:source.path,revision:source.revision,start,end,quote:original.slice(start,end)});
  }
  if(!citations.length)throw Error('The excerpt allowance cannot fit an original character.');
  citations.sort((a,b)=>a.start-b.start);
  return {text:citations[0].quote,citations};
}

/** Yield before each local stage so a long reading plan can be stopped. */
export async function readLocalBookStage(plan:BookPlan,stage:BookStage,signal:AbortSignal):Promise<BookSummary> {
  await new Promise<void>(resolve=>setTimeout(resolve,0));
  if(signal.aborted)throw Error('Reading cancelled.');
  if(stage.task.kind==='source')return sourceExcerpts(plan,stage.task);
  return {text:stage.children.at(-1)!.text,citations:stage.children.flatMap(child=>child.citations)};
}
