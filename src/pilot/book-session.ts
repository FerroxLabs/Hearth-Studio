// In-memory staged reading controller. All readers are supplied locally; no provider dispatch.
import { bookBytes, bookMergeInput, bookSourceInput, sameBookPlan, sameBookScope, type BookLimits, type BookSource, type BookPlan, type BookTask } from './book-plan';

export interface BookCitation {
  sourceId:string;
  path:string|null;
  revision:number;
  start:number;
  end:number;
  quote:string;
}
export interface BookSummary {
  text:string;
  citations:readonly Readonly<BookCitation>[];
}
export interface BookStage {
  task:Readonly<BookTask>;
  input:string;
  maxOutputTokens:number;
  // The fixture receives local citation metadata separately from its input.
  children:readonly Readonly<BookSummary>[];
}
export type BookStageReader=(request:BookStage,signal:AbortSignal)=>Promise<BookSummary>;
interface BookCoverage {
  sourceId:string;
  path:string|null;
  revision:number;
  start:number;
  end:number;
  bytes:number;
}
export interface BookProgress {
  state:'running'|'complete'|'failed'|'cancelled'|'stale'|'unapproved'|'busy';
  coveredBytes:number;
  reusedRanges:number;
  coverage:readonly BookCoverage[];
  excerpts:readonly Readonly<BookCitation>[];
  failedTask?:string;
  answer?:Readonly<BookSummary>;
}
interface Cache {
  plan:BookPlan;
  summaries:Map<string,Readonly<BookSummary>>;
  reusedRanges:number;
}
function citationKey(citation:BookCitation) {
  return JSON.stringify([citation.sourceId,citation.path,citation.revision,citation.start,citation.end,citation.quote]);
}
function validatedSummary(plan:BookPlan,task:BookTask,reply:BookSummary,children:readonly BookSummary[]) {
  if(typeof reply.text!=='string' || !reply.text.length || bookBytes(reply.text)>plan.summaryBytes ||
    !Array.isArray(reply.citations) || !reply.citations.length)return null;
  const allowed=task.kind==='merge'?new Set(children.flatMap(child=>child.citations.map(citationKey))):null;
  for(const citation of reply.citations) {
    const original=plan.sources.find(source=>source.id===citation.sourceId);
    if(!original || citation.path!==original.path || citation.revision!==original.revision ||
      !Number.isSafeInteger(citation.start) || !Number.isSafeInteger(citation.end) ||
      citation.start<0 || citation.end<=citation.start || citation.end>original.text.length ||
      original.text.slice(citation.start,citation.end)!==citation.quote)return null;
    if(task.kind==='source') {
      if(task.sourceId!==citation.sourceId || citation.start<task.start || citation.end>task.end)return null;
    } else if(!allowed?.has(citationKey(citation)))return null;
  }
  return Object.freeze({text:reply.text,citations:Object.freeze(reply.citations.map(citation=>Object.freeze({...citation})))});
}
function reusableSources(previous:Cache,plan:BookPlan) {
  const reused=new Map<string,Readonly<BookSummary>>();
  if(!sameBookScope(previous.plan,plan.sources,plan))return reused;
  const oldRanges=new Map(previous.plan.tasks.filter(task=>task.kind==='source').map(task=>
    [JSON.stringify([task.sourceId,task.start,task.end]),task]));
  for(const task of plan.tasks) {
    if(task.kind!=='source')continue;
    const oldTask=oldRanges.get(JSON.stringify([task.sourceId,task.start,task.end]));
    if(!oldTask)continue;
    const reply=previous.summaries.get(oldTask.id);
    if(!reply)continue;
    const oldSource=previous.plan.sources.find(source=>source.id===task.sourceId)!;
    const newSource=plan.sources.find(source=>source.id===task.sourceId)!;
    if(oldSource.text.slice(task.start,task.end)!==newSource.text.slice(task.start,task.end))continue;
    // Fresh review has approved the updated plan. Rebind only the unchanged,
    // exact source range to its current revision, then validate it again.
    const checked=validatedSummary(plan,task,{text:reply.text,
      citations:reply.citations.map(citation=>({...citation,revision:newSource.revision}))},[]);
    if(checked)reused.set(task.id,checked);
  }
  return reused;
}
function progress(state:BookProgress['state'],cache?:Cache,failedTask?:string):BookProgress {
  const coverage:BookCoverage[]=[];
  const excerpts:Readonly<BookCitation>[]=[];
  if(cache)for(const task of cache.plan.tasks) {
    if(task.kind!=='source' || !cache.summaries.has(task.id))continue;
    const original=cache.plan.sources.find(source=>source.id===task.sourceId)!;
    coverage.push({sourceId:task.sourceId,path:original.path,revision:original.revision,start:task.start,end:task.end,bytes:task.sourceBytes});
    excerpts.push(...cache.summaries.get(task.id)!.citations);
  }
  return Object.freeze({state,coverage:Object.freeze(coverage.map(range=>Object.freeze(range))),excerpts:Object.freeze(excerpts),
    coveredBytes:coverage.reduce((total,range)=>total+range.bytes,0),reusedRanges:cache?.reusedRanges??0,failedTask,
    answer:state==='complete' && cache?.plan.rootId?cache.summaries.get(cache.plan.rootId):undefined});
}

function abortable<T>(pending:Promise<T>,signal:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(new Error('Cancelled'));
    if(signal.aborted)abort();
    else signal.addEventListener('abort',abort,{once:true});
    pending.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

/** A single in-memory reading session. No persistent storage or dispatch. */
export class BookSession {
  private cache?:Cache;
  private latest?:BookProgress;
  private active?:AbortController;

  reopen(plan:BookPlan) {
    if(!this.cache)return null;
    if(!sameBookPlan(this.cache.plan,plan)) {
      this.invalidateForEdit(plan.sources,plan);
      return null;
    }
    return this.latest??null;
  }

  // Hide every old result immediately. Keep only completed source ranges
  // whose exact bytes still occupy the same offsets in an unchanged scope.
  // A later fresh review and run revalidate those ranges against its plan.
  invalidateForEdit(sources:readonly BookSource[],limits:BookLimits) {
    const previous=this.cache;
    if(!previous || !sameBookScope(previous.plan,sources,limits)){
      this.clear();
      return;
    }
    this.active?.abort();
    this.active=undefined;
    this.latest=undefined;
    const summaries=new Map<string,Readonly<BookSummary>>();
    for(const task of previous.plan.tasks) {
      if(task.kind!=='source')continue;
      const reply=previous.summaries.get(task.id);
      if(!reply)continue;
      const before=previous.plan.sources.find(source=>source.id===task.sourceId)!;
      const after=sources.find(source=>source.id===task.sourceId)!;
      if(before.text.slice(task.start,task.end)===after.text.slice(task.start,task.end))
        summaries.set(task.id,reply);
    }
    this.cache={plan:previous.plan,summaries,reusedRanges:0};
  }

  cancel() {
    this.active?.abort();
  }

  clear() {
    this.active?.abort();
    this.active=undefined;
    this.cache=undefined;
    this.latest=undefined;
  }

  async run(plan:BookPlan,current:()=>BookPlan|null,reader:BookStageReader,approved:boolean,onProgress?:(value:BookProgress)=>void):Promise<BookProgress> {
    if(this.active)return progress('busy');
    this.reopen(plan);
    if(!approved || plan.problem || !plan.rootId)return progress('unapproved');
    const isCurrent=()=>{
      const live=current();
      return live!==null && sameBookPlan(plan,live);
    };
    if(!isCurrent()) {
      this.cache=undefined;
      this.latest=undefined;
      return progress('stale');
    }
    const previous=this.cache;
    const unchanged=previous && sameBookPlan(previous.plan,plan);
    const summaries=previous
      ? unchanged?new Map(previous.summaries):reusableSources(previous,plan)
      : new Map<string,Readonly<BookSummary>>();
    const reusedRanges=unchanged?(previous?.reusedRanges??0):summaries.size;
    const cache={plan,summaries,reusedRanges};
    this.cache=cache;
    this.latest=undefined;
    const controller=new AbortController();
    this.active=controller;
    const finish=(state:BookProgress['state'],failedTask?:string)=>{
      if(this.active!==controller)return progress('stale');
      if(!isCurrent())state='stale';
      if(state==='stale') {
        const live=current();
        if(!live || !sameBookScope(plan,live.sources,live))this.cache=undefined;
        this.latest=undefined;
        return progress('stale');
      }
      this.latest=progress(state,cache,failedTask);
      return this.latest;
    };
    try {
      onProgress?.(progress('running',cache));
      for(const task of plan.tasks) {
        if(this.active!==controller || !isCurrent())return finish('stale');
        if(controller.signal.aborted)return finish('cancelled');
        if(summaries.has(task.id))continue;
        const children=task.kind==='merge'?task.children.map(id=>summaries.get(id)!):[];
        const input=task.kind==='source'?bookSourceInput(plan,task):bookMergeInput(plan,task,children.map(child=>child.text));
        if(bookBytes(input)>task.maxInputBytes || bookBytes(input)>plan.inputBytes)return finish('failed',task.id);
        try {
          const reply=await abortable(reader({task,input,children,maxOutputTokens:plan.outputTokens},controller.signal),controller.signal);
          if(this.active!==controller || !isCurrent())return finish('stale');
          if(controller.signal.aborted)return finish('cancelled');
          const checked=validatedSummary(plan,task,reply,children);
          if(!checked)return finish('failed',task.id);
          summaries.set(task.id,checked);
          onProgress?.(progress('running',cache));
        } catch {
          return finish(controller.signal.aborted?'cancelled':'failed',task.id);
        }
      }
      return finish('complete');
    } finally {
      if(this.active===controller)this.active=undefined;
    }
  }
}
