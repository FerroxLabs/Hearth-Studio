import {bookBytes,sameBookPlan,sameBookScope,type BookLimits,type BookPlan,type BookSource,type BookSourceTask} from './book-plan';
import type {BookCitation} from './book-session';

export type SynthesisTask=BookSourceTask|{id:string;kind:'merge';children:readonly string[];maxInputBytes:number};
export interface SynthesisPlan {
  book:BookPlan;
  tasks:readonly SynthesisTask[];
  rootId:string|null;
  problem:string|null;
  packetBytes:number;
  transportInputBytes:number;
  totalInputBytes:number;
}
export interface SynthesisClaim {text:string;citations:readonly string[]}
export interface SynthesisEvidence extends BookCitation {id:string}
interface Summary {
  id:string;
  claims:readonly SynthesisClaim[];
  evidence:readonly SynthesisEvidence[];
}
export type BookStageGrant={id:string;kind:'source';text:string}|{id:string;kind:'merge';children:string[]};
export interface SynthesisAPI {
  bookBegin(input:{generation:string;provider:string;model:string;stages:BookStageGrant[]}):Promise<{batchId:string}>;
  bookStage(input:{batchId:string;id:string;text:string}):Promise<string>;
  bookEnd(batchId:string):Promise<unknown>;
}
export interface SynthesisProgress {
  state:'ready'|'running'|'complete'|'partial'|'stopped';
  stages:number;
  spent:readonly string[];
  coverage:readonly BookSourceTask[];
  summaries:readonly Summary[];
  answer?:Summary;
  issue?:string;
}

const MAX_TASKS=2048;
const MAX_CLAIMS=8;
const packet=(summary:Summary)=>({id:summary.id,claims:summary.claims});
const mergeInput=(summaries:readonly Summary[])=>JSON.stringify({children:summaries.map(packet)});

// The connector serializes the source inside a JSON payload, then serializes
// that payload inside its request body. Keep 2048 bytes for both fixed frames,
// the unchanged book prompts and the bounded (150 ASCII byte) model identifier.
// The connector independently checks the actual final body and output reserve.
const transportAllowance=(outputTokens:number)=>200000-2048-outputTokens*4;
const nestedBytes=(text:string)=>bookBytes(JSON.stringify(JSON.stringify(text)))-6;

/** Keep the original source ranges, splitting only where transport requires it. */
export function planSynthesis(book:BookPlan):SynthesisPlan {
  const ranges=book.tasks.filter((task):task is BookSourceTask=>task.kind==='source');
  const tasks:SynthesisTask[]=[];
  const sourceText=(task:BookSourceTask)=>book.sources.find(source=>source.id===task.sourceId)!.text.slice(task.start,task.end);
  const transportInputBytes=transportAllowance(book.outputTokens);
  const stageLimit=book.inputBytes;
  const fits=(text:string)=>bookBytes(text)<=stageLimit&&nestedBytes(text)<=transportInputBytes;
  const mergeLimit=Math.min(stageLimit,Math.floor(transportInputBytes/4));
  const packetBytes=Math.min(1800,Math.floor((mergeLimit-40)/2));
  for(const range of ranges){
    const text=sourceText(range);
    let offset=0;
    while(offset<text.length){
      let end=text.length;
      if(!fits(text.slice(offset,end))){
        // Each complete code point contributes independently to both encodings.
        let raw=0,encoded=0;
        end=offset;
        for(const point of text.slice(offset)){
          const nextRaw=raw+bookBytes(point),nextEncoded=encoded+nestedBytes(point);
          if(nextRaw>stageLimit||nextEncoded>transportInputBytes)break;
          raw=nextRaw;encoded=nextEncoded;end+=point.length;
        }
        if(end<text.length&&text[end-1]==='\r'&&text[end]==='\n')end--;
      }
      if(end<=offset)return result(null,'The input allowance cannot fit the next complete source character.');
      const part=text.slice(offset,end);
      const before=tasks.at(-1);
      if(before?.kind==='source'&&before.sourceId===range.sourceId&&before.end===range.start+offset&&
        (!sourceText(before).trim()||!part.trim())&&fits(sourceText(before)+part)){
        const sourceBytes=before.sourceBytes+bookBytes(part);
        tasks[tasks.length-1]={...before,end:range.start+end,sourceBytes,maxInputBytes:sourceBytes,label:sourceText(before).trim()?before.label:range.label};
      }else{
        if(tasks.length>=MAX_TASKS)return result(null,'The synthesis hierarchy exceeds the call ceiling.');
        const sourceBytes=bookBytes(part);
        tasks.push({...range,id:'s'+(tasks.length+1),start:range.start+offset,end:range.start+end,sourceBytes,maxInputBytes:sourceBytes});
      }
      offset=end;
    }
  }
  function result(rootId:string|null,problem:string|null):SynthesisPlan {
    return {book,tasks:Object.freeze(tasks),rootId,problem,packetBytes,transportInputBytes,totalInputBytes:tasks.reduce((total,task)=>total+(task.kind==='source'?task.sourceBytes:task.maxInputBytes),0)};
  }
  if(book.problem||!book.rootId)return result(null,book.problem??'No reviewed manuscript.');
  if(tasks.some(task=>task.kind==='source'&&!sourceText(task).trim()))return result(null,'A blank-only source range cannot support a cited interpretation. Review a manuscript with text in each selected range.');
  if(packetBytes<250||book.outputTokens<128)return result(null,'Increase the input and output allowances to fit complete cited summaries.');
  let level=tasks.map(task=>task.id);
  const overhead=bookBytes(mergeInput([]));
  const fanout=Math.min(4,Math.floor((mergeLimit-overhead)/(packetBytes+1)));
  while(level.length>1){
    if(fanout<2)return result(null,'The input allowance cannot fit two complete child summaries.');
    const next:string[]=[];
    for(let index=0;index<level.length;index+=fanout){
      const children=level.slice(index,index+fanout);
      if(children.length===1){next.push(children[0]);continue;}
      if(tasks.length>=MAX_TASKS)return result(null,'The synthesis hierarchy exceeds the call ceiling.');
      const id='m'+(tasks.length+1);
      tasks.push(Object.freeze({kind:'merge',id,children:Object.freeze(children),maxInputBytes:overhead+children.length*(packetBytes+1)}));
      next.push(id);
    }
    level=next;
  }
  return result(level[0],null);
}

function originalRange(plan:SynthesisPlan,task:BookSourceTask) {
  return plan.book.sources.find(source=>source.id===task.sourceId)!.text.slice(task.start,task.end);
}
function objectWith(value:unknown,keys:string[]):value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
}
function citedText(value:unknown):value is string {
  return typeof value==='string' && value.trim().length>0;
}
function evidenceIsOriginal(plan:SynthesisPlan,evidence:SynthesisEvidence) {
  const source=plan.book.sources.find(item=>item.id===evidence.sourceId);
  return !!source && source.path===evidence.path && source.revision===evidence.revision &&
    Number.isSafeInteger(evidence.start) && Number.isSafeInteger(evidence.end) && evidence.start>=0 && evidence.end>evidence.start &&
    evidence.end<=source.text.length && source.text.slice(evidence.start,evidence.end)===evidence.quote;
}

/** Accept only the declared JSON fields and assign evidence IDs locally. Raw
 * provider answers, metadata and claimed offsets are never shown or forwarded. */
function validate(plan:SynthesisPlan,task:SynthesisTask,raw:string,children:readonly Summary[]):Summary|null {
  if(typeof raw!=='string'||bookBytes(raw)>16384)return null;
  let response:unknown;
  try {response=JSON.parse(raw);} catch {return null;}
  if(!objectWith(response,['claims'])||!Array.isArray(response.claims)||!response.claims.length||response.claims.length>MAX_CLAIMS)return null;
  const claims:SynthesisClaim[]=[];
  const evidence=new Map<string,SynthesisEvidence>();
  if(task.kind==='source'){
    const chapter=plan.book.sources.findIndex(item=>item.id===task.sourceId);
    const source=plan.book.sources[chapter];
    const range=originalRange(plan,task);
    for(const claim of response.claims){
      if(!objectWith(claim,['text','quote'])||!citedText(claim.text)||!citedText(claim.quote))return null;
      const offset=range.indexOf(claim.quote);
      if(offset<0||range.indexOf(claim.quote,offset+1)>=0)return null;
      const start=task.start+offset,end=start+claim.quote.length;
      const id=`c${chapter+1}-${start}-${end}`;
      evidence.set(id,{id,sourceId:source.id,path:source.path,revision:source.revision,start,end,quote:claim.quote});
      claims.push({text:claim.text,citations:[id]});
    }
  } else {
    const allowed=new Map(children.flatMap(child=>child.evidence.map(item=>[item.id,item] as const)));
    for(const claim of response.claims){
      if(!objectWith(claim,['text','citations'])||!citedText(claim.text)||!Array.isArray(claim.citations)||!claim.citations.length||
        claim.citations.some(id=>typeof id!=='string'||!allowed.has(id))||new Set(claim.citations).size!==claim.citations.length)return null;
      for(const id of claim.citations)evidence.set(id,allowed.get(id)!);
      claims.push({text:claim.text,citations:claim.citations});
    }
    // Preserve the chronological endpoints of each child's original evidence,
    // especially a late reversal. Every source-stage interpretation remains
    // inspectable even if its intermediate details are condensed in a merge.
    for(const child of children){
      const ordered=[...child.evidence].sort((a,b)=>plan.book.sources.findIndex(item=>item.id===a.sourceId)-
        plan.book.sources.findIndex(item=>item.id===b.sourceId)||a.start-b.start||a.end-b.end);
      if(!evidence.has(ordered[0].id)||!evidence.has(ordered.at(-1)!.id))return null;
    }
  }
  const summary={id:task.id,claims,evidence:[...evidence.values()]};
  if(summary.evidence.some(item=>!evidenceIsOriginal(plan,item))||bookBytes(JSON.stringify(packet(summary)))>plan.packetBytes)return null;
  return summary;
}

interface Cache { plan:SynthesisPlan; summaries:Map<string,Summary>; spent:Set<string>; issue?:string }

function pending(cache:Cache) {
  const ready=new Set(cache.summaries.keys());
  return cache.plan.tasks.filter(task=>{
    if(ready.has(task.id)||cache.spent.has(task.id))return false;
    if(task.kind==='merge'&&!task.children.every(id=>ready.has(id)))return false;
    ready.add(task.id);
    return true;
  });
}
function snapshot(cache:Cache,state:SynthesisProgress['state']):SynthesisProgress {
  const summaries=cache.plan.tasks.flatMap(task=>{const value=cache.summaries.get(task.id);return value?[value]:[];});
  const coverage=cache.plan.tasks.filter((task):task is BookSourceTask=>task.kind==='source'&&cache.summaries.has(task.id));
  const answer=cache.plan.rootId?cache.summaries.get(cache.plan.rootId):undefined;
  return {state,stages:summaries.length,coverage,summaries,answer:state==='complete'?answer:undefined,
    spent:cache.plan.tasks.filter(task=>cache.spent.has(task.id)&&!cache.summaries.has(task.id)).map(task=>task.id),issue:cache.issue};
}

type Active={controller:AbortController;end?:()=>void};
function wait<T>(promise:Promise<T>,signal:AbortSignal):Promise<T> {
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(Error('Stopped'));
    if(signal.aborted)abort();
    else signal.addEventListener('abort',abort,{once:true});
    promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
}

/** A single reviewed session. Only completed, checked stages are reusable.
 * A dispatched stage without a valid reply is never sent again automatically. */
export class BookSynthesisSession {
  private cache?:Cache;
  private active?:Active;

  cancel(){this.active?.controller.abort();this.active?.end?.();}
  clear(){this.cancel();this.active=undefined;this.cache=undefined;}

  invalidateForEdit(sources:readonly BookSource[],limits:BookLimits){
    this.cancel();
    this.active=undefined;
    const previous=this.cache;
    if(!previous||!sameBookScope(previous.plan.book,sources,limits)){this.cache=undefined;return;}
    const unchanged=new Set<string>();
    for(const task of previous.plan.tasks){
      if(task.kind==='source'){
        const after=sources.find(item=>item.id===task.sourceId)!;
        if(originalRange(previous.plan,task)===after.text.slice(task.start,task.end))unchanged.add(task.id);
      }else if(task.children.every(id=>unchanged.has(id)))unchanged.add(task.id);
    }
    for(const id of previous.summaries.keys())if(!unchanged.has(id))previous.summaries.delete(id);
    for(const id of previous.spent)if(!unchanged.has(id))previous.spent.delete(id);
  }

  review(plan:SynthesisPlan){
    const previous=this.cache;
    if(previous&&sameBookPlan(previous.plan.book,plan.book))return;
    const cache:Cache={plan,summaries:new Map(),spent:new Set()};
    if(previous&&sameBookScope(previous.plan.book,plan.book.sources,plan.book)){
      const mapping=new Map<string,string>();
      for(const task of plan.tasks){
        const old=previous.plan.tasks.find(candidate=>task.kind==='source'&&candidate.kind==='source'?
          task.sourceId===candidate.sourceId&&task.start===candidate.start&&task.end===candidate.end&&
          originalRange(previous.plan,candidate)===originalRange(plan,task):
          task.kind==='merge'&&candidate.kind==='merge'&&task.children.length===candidate.children.length&&
          task.children.every((id,index)=>mapping.get(id)===candidate.children[index]));
        if(!old)continue;
        const reply=previous.summaries.get(old.id);
        if(previous.spent.has(old.id))cache.spent.add(task.id);
        if(!reply)continue;
        const checked={...reply,id:task.id,evidence:reply.evidence.map(item=>({...item,revision:plan.book.sources.find(source=>source.id===item.sourceId)!.revision}))};
        if(checked.evidence.every(item=>evidenceIsOriginal(plan,item))&&bookBytes(JSON.stringify(packet(checked)))<=plan.packetBytes){
          cache.summaries.set(task.id,checked);
          mapping.set(task.id,old.id);
        }
      }
    }
    this.cache=cache;
  }

  status(plan:SynthesisPlan){
    this.review(plan);
    const cache=this.cache!;
    return snapshot(cache,this.active?'running':cache.summaries.has(plan.rootId??'')?'complete':cache.spent.size?'partial':'ready');
  }

  preview(plan:SynthesisPlan){
    this.review(plan);
    return pending(this.cache!);
  }

  async run(plan:SynthesisPlan,provider:string,model:string,api:SynthesisAPI,current:()=>boolean,approved:boolean,onProgress:(value:SynthesisProgress)=>void):Promise<SynthesisProgress> {
    if(this.active||!approved||!current()||plan.problem)return this.status(plan);
    this.review(plan);
    const cache=this.cache!;
    const tasks=pending(cache);
    if(!tasks.length)return this.status(plan);
    const active:Active={controller:new AbortController()};
    this.active=active;
    cache.issue=undefined;
    const signal=active.controller.signal;
    const live=()=>this.active===active&&current()&&!signal.aborted;
    const publish=(state:SynthesisProgress['state'])=>{const value=snapshot(cache,state);if(this.active===active&&current())onProgress(value);return value;};
    const finish=(state:SynthesisProgress['state'])=>publish(state);
    const stages:BookStageGrant[]=tasks.map(task=>task.kind==='source'?{id:task.id,kind:'source',text:originalRange(plan,task)}:
      {id:task.id,kind:'merge',children:[...task.children]});
    try{
      publish('running');
      const begin=api.bookBegin({generation:plan.book.generation,provider,model,stages}).then(value=>{
        let ended=false;
        active.end=()=>{if(!ended){ended=true;void api.bookEnd(value.batchId).catch(()=>{});}};
        if(!live())active.end();
        return value;
      });
      const {batchId}=await wait(begin,signal);
      for(const task of tasks){
        if(!live())return finish('stopped');
        const children=task.kind==='merge'?task.children.map(id=>cache.summaries.get(id)!):[];
        const text=task.kind==='source'?originalRange(plan,task):mergeInput(children);
        const bound=task.kind==='source'?task.sourceBytes:task.maxInputBytes;
        if(bookBytes(text)>bound||bookBytes(text)>plan.book.inputBytes||nestedBytes(text)>plan.transportInputBytes){cache.issue='The complete stage exceeded its reviewed byte limit.';return finish('partial');}
        cache.spent.add(task.id);
        const raw=await wait(api.bookStage({batchId,id:task.id,text}),signal);
        if(!live())return finish('stopped');
        const checked=validate(plan,task,raw,children);
        if(!checked){cache.issue='A response could not be validated against the original evidence. Its stage is unavailable for reuse.';return finish('partial');}
        cache.summaries.set(task.id,checked);
        publish('running');
      }
      return finish(cache.summaries.has(plan.rootId??'')?'complete':'partial');
    }catch{
      if(!signal.aborted)cache.issue='The reviewed batch was interrupted. A submitted stage may have completed remotely.';
      return finish(signal.aborted?'stopped':'partial');
    }finally{
      active.end?.();
      if(this.active===active)this.active=undefined;
    }
  }
}
