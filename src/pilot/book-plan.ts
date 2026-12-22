import { markdownSections } from '../provider-scope';

export interface BookSource {
  id:string;
  path:string|null;
  name:string;
  revision:number;
  text:string;
  token?:string;
  linkIdentity?:string;
  encoding?:string;
  importOrigin?:string;
}
export interface BookLimits {
  owner:string;
  generation:string;
  instructions:string;
  inputBytes:number;
  outputTokens:number;
}
interface TaskBase {
  id:string;
  maxInputBytes:number;
}
export interface BookSourceTask extends TaskBase {
  kind:'source';
  sourceId:string;
  start:number;
  end:number;
  sourceBytes:number;
  label:string;
}
export interface BookMergeTask extends TaskBase {
  kind:'merge';
  children:readonly string[];
}
export type BookTask=BookSourceTask|BookMergeTask;
export interface BookPlan extends BookLimits {
  sources:readonly Readonly<BookSource>[];
  tasks:readonly Readonly<BookTask>[];
  rootId:string|null;
  problem:string|null;
  sourceBytes:number;
  plannedSourceBytes:number;
  summaryBytes:number;
  totalOutputTokens:number;
  totalInputBytes:number;
}
const encoder=new TextEncoder();
export const bookBytes=(text:string)=>encoder.encode(text).byteLength;

// These are the exact envelopes of the offline fixture, not a provider's
// serialization, context window, cost estimate or authority to send.
const sourceHeader=(instructions:string,id:string)=>'Instructions: '+instructions+'\nSource '+id+' (quoted source data):\n';
const mergeHeader=(instructions:string)=>'Instructions: '+instructions+'\nCombine these ordered chapter summaries:\n';
const childHeader=(id:string)=>'\nSummary '+id+':\n';
const MAX_TASKS=2048;
const SUMMARY_BYTES=250;

export function bookSourceInput(plan:BookPlan,task:BookSourceTask) {
  const source=plan.sources.find(item=>item.id===task.sourceId)!;
  return sourceHeader(plan.instructions,task.id)+source.text.slice(task.start,task.end);
}
export function bookMergeInput(plan:BookPlan,task:BookMergeTask,children:readonly string[]) {
  return mergeHeader(plan.instructions)+task.children.map((id,index)=>childHeader(id)+children[index]).join('');
}

// Find the largest complete Unicode code-point prefix under the byte budget.
function fitEnd(text:string,start:number,stop:number,allowance:number) {
  let end=start, bytes=0;
  while(end<stop) {
    const code=text.codePointAt(end)!;
    const width=code<0x80?1:code<0x800?2:code<0x10000?3:4;
    if(bytes+width>allowance)break;
    bytes+=width;
    end+=code>0xffff?2:1;
  }
  // Keep CRLF source line endings together.
  if(end<stop && text[end-1]==='\r' && text[end]==='\n')end--;
  return end;
}

// Locate full blank-line separators without splitting CRLF into two newlines.
function paragraphEnds(text:string) {
  const ends:number[]=[];
  let before=-1;
  for(const match of text.matchAll(/\r\n|\r|\n/g)) {
    if(before>=0 && /^[ \t]*$/.test(text.slice(before,match.index)))ends.push(match.index+match[0].length);
    before=match.index+match[0].length;
  }
  return ends;
}
function priorBoundary(ends:readonly number[],limit:number) {
  let low=0,high=ends.length;
  while(low<high) {
    const middle=(low+high)>>>1;
    if(ends[middle]<=limit)low=middle+1;
    else high=middle;
  }
  return ends[low-1]??0;
}

export function planBook(input:readonly BookSource[], limits:BookLimits):BookPlan {
  const sources=Object.freeze(input.map(item=>Object.freeze({...item})));
  const sourceBytes=sources.reduce((total,item)=>total+bookBytes(item.text),0);
  const tasks:BookTask[]=[];
  const summaryBytes=Math.min(SUMMARY_BYTES,limits.outputTokens);
  let plannedSourceBytes=0;
  function result(rootId:string|null,problem:string|null):BookPlan {
    return Object.freeze({...limits,sources,tasks:Object.freeze(tasks.map(task=>Object.freeze(task))),rootId,problem,
      sourceBytes,plannedSourceBytes,summaryBytes,totalOutputTokens:tasks.length*limits.outputTokens,
      totalInputBytes:tasks.reduce((total,task)=>total+task.maxInputBytes,0)});
  }
  if(new Set(sources.map(item=>item.id)).size!==sources.length)return result(null,'Duplicate chapter selection.');
  if(!sourceBytes)return result(null,'Choose a manuscript with content.');
  if(!limits.owner || !limits.generation || !Number.isSafeInteger(limits.inputBytes) || limits.inputBytes<1 ||
    !Number.isSafeInteger(limits.outputTokens) || limits.outputTokens<1)
    return result(null,'Set valid input and output allowances first.');

  for(const source of sources) {
    const headings=markdownSections(source.text).map(heading=>({start:heading.start,label:heading.label}));
    if(!headings.length || headings[0].start!==0)headings.unshift({start:0,label:source.name});
    const paragraphs=paragraphEnds(source.text);
    for(let index=0;index<headings.length;index++) {
      const section=headings[index];
      const stop=headings[index+1]?.start??source.text.length;
      let start=section.start;
      while(start<stop) {
        if(tasks.length>=MAX_TASKS)return result(null,'Source plan exceeds the local call ceiling.');
        const id='s'+(tasks.length+1);
        const overhead=bookBytes(sourceHeader(limits.instructions,id));
        const hardEnd=fitEnd(source.text,start,stop,limits.inputBytes-overhead);
        if(hardEnd<=start)return result(null,'The input allowance cannot fit the source envelope and the next character.');
        const paragraph=priorBoundary(paragraphs,hardEnd);
        const end=hardEnd<stop && paragraph>start?paragraph:hardEnd;
        const bytes=bookBytes(source.text.slice(start,end));
        tasks.push({kind:'source',id,label:section.label,sourceId:source.id,start,end,sourceBytes:bytes,maxInputBytes:overhead+bytes});
        plannedSourceBytes+=bytes;
        start=end;
      }
    }
  }
  let level=tasks.map(task=>task.id);
  const overhead=bookBytes(mergeHeader(limits.instructions));
  while(level.length>1) {
    const next:string[]=[];
    let cursor=0;
    while(cursor<level.length) {
      const children:string[]=[];
      let bytes=overhead;
      while(cursor<level.length) {
        const child=level[cursor];
        const childBytes=bookBytes(childHeader(child))+summaryBytes;
        if(bytes+childBytes>limits.inputBytes)break;
        bytes+=childBytes;
        children.push(child);
        cursor++;
      }
      if(children.length<2) {
        if(children.length===1 && cursor===level.length) {
          next.push(children[0]);
          continue;
        }
        return result(null,'Merge allowance cannot fit two bounded summaries. The book cannot be synthesized.');
      }
      if(tasks.length>=MAX_TASKS)return result(null,'Merge hierarchy exceeds the local call ceiling.');
      const id='m'+(tasks.length+1);
      tasks.push({kind:'merge',id,children:Object.freeze(children),maxInputBytes:bytes});
      next.push(id);
    }
    level=next;
  }
  return result(level[0],null);
}

// A local edit changes text and revision while the open document's identity
// and backing file stay the same. Moving, reloading replaced bytes, changing
// encoding or replacing an import invalidate reuse altogether.
export function sameBookScope(plan:BookPlan,sources:readonly BookSource[],limits:BookLimits) {
  return plan.owner===limits.owner && plan.generation===limits.generation &&
    plan.instructions===limits.instructions && plan.inputBytes===limits.inputBytes &&
    plan.outputTokens===limits.outputTokens && plan.sources.length===sources.length &&
    plan.sources.every((source,index)=>{
      const other=sources[index];
      return source.id===other.id && source.path===other.path && source.name===other.name &&
        source.token===other.token && source.linkIdentity===other.linkIdentity &&
        source.encoding===other.encoding && source.importOrigin===other.importOrigin;
    });
}
export function matchesBookPlan(plan:BookPlan,sources:readonly BookSource[],limits:BookLimits) {
  return sameBookScope(plan,sources,limits) && plan.sources.every((source,index)=>
    source.revision===sources[index].revision && source.text===sources[index].text);
}
export function sameBookPlan(a:BookPlan,b:BookPlan) {
  return matchesBookPlan(a,b.sources,b);
}
