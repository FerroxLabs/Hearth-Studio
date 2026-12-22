import { SvelteMap } from 'svelte/reactivity'
import type { Doc,FileLocale,FileTone } from './shell-types'
import type { CopilotResult as Result, ResultRequest as Request } from './results'
import type { VisibleRange } from './data/links'
import {supportedSummary} from './data/aggregate-grounding'
import {decisionExcerpts,recoverShortening} from './offline-assistance'
import { groundResponse } from './intelligence'

export interface SessionAI {
  run(input: {withReceipt?:boolean;generation?:string;id:string;provider:string;model:string;action:string;scopeId:string;text:string;question:string;consent:true;reference?:string}): Promise<string|{answer:string;usage?:Result['usage'];reportedModel?:string}>
  cancel(id:string): Promise<void>
}

// A single reviewed answer is transient context. The proof and its text never
// enter ResultRequest, retained replies, or the recoverable session.
export interface AnswerReference {
  answer:string
  valid:()=>Promise<boolean>
}

export function tableScope(range?: VisibleRange | null) {
  return JSON.stringify(['table',range?.rows,range?.filter,range?.sourceRows])
}

type Binding = {doc:Doc; path:Doc['path']; revision:number; name:string}
type Job = {id:string; request:Request; sources:Binding[]; referenceToken?:string; cancel:()=>Promise<void>}
type PastReply = {action:string; question:string; answer:string; unsupported:boolean}
type Stored = {value:Result; sources:Binding[]; referenceToken?:string}
function wholeNote(value:Result){
  return value.generated && !value.withheld && !value.request.usesReference && !value.request.sources && value.request.scopeId==='document' &&
    ['md','markdown'].includes(value.request.fileKind)
}
function referenceCurrent(owner:Doc,request:Request,token:string|undefined){
  return !!token && owner.token===token && !!owner.path && !owner.importOrigin && owner.text===owner.saved &&
    !['Recovered','Conflict','File missing','File changed on disk','Recovery paused'].includes(owner.status) &&
    ['md','markdown'].includes(owner.kind) && owner.kind===request.fileKind && owner.text===request.text &&
    request.kind==='Ask' && request.scopeId==='document' && !!request.question.trim() && request.freshConsent===true &&
    !request.sources && !request.styleOnly && !request.styleReference && !request.guidedWriting
}
type ResultTab = Stored & {id:string}

// One instance per window. Nothing here is part of the recoverable session.
// Bind by tab object AND revision: a reopened path can reuse a document ID.
export class CopilotSession {
  private answers = new SvelteMap<Doc,Stored>()
  private advice=new SvelteMap<Doc,{revision:number;muted:boolean;hidden:readonly number[]}>()
  adviceFor(owner:Doc){
    const state=this.advice.get(owner)
    return {revision:owner.revision,muted:state?.muted??false,hidden:state?.revision===owner.revision?state.hidden:[]}
  }
  changeAdvice(owner:Doc,action:number|'restore'|'mute'|'resume'){
    if(!this.documents().includes(owner))return
    const state=this.adviceFor(owner)
    if(typeof action==='number')state.hidden=[...new Set([...state.hidden,action])]
    else if(action==='restore')state.hidden=[]
    else state.muted=action==='mute'
    this.advice.set(owner,state)
  }
  readonly fileChoices=new SvelteMap<Doc,{tone:FileTone;locale:FileLocale}>()
  readonly vaultChoices=new SvelteMap<string,{tone:FileTone;locale:FileLocale}>()
  private paused=new SvelteMap<Doc,boolean>()
  historyPaused(owner:Doc){return this.paused.has(owner)}
  setHistoryPaused(owner:Doc,paused:boolean){
    this.forget(owner)
    this.fileChoices.delete(owner)
    this.keys.delete(owner)
    if(paused)this.paused.set(owner,true)
    else this.paused.delete(owner)
  }
  private history=new SvelteMap<Doc,{sources:Binding[];replies:PastReply[]}>()
  private jobs = new SvelteMap<Doc,Job>()
  private failures = new SvelteMap<Doc,{message:string;job:Job}>()
  readonly tabs = new SvelteMap<string,ResultTab>()
  readonly grants = new Map<string,number>()
  private keys = new WeakMap<Doc,string>()
  constructor(
    private documents:()=>Doc[],
    private epoch:()=>number,
    private activate:(id:string,owner:Doc)=>void,
  ) {}

  key(doc:Doc) {
    if(!this.keys.has(doc))this.keys.set(doc,crypto.randomUUID())
    return this.keys.get(doc)!
  }
  styleReference(doc:Doc) {
    return {key:this.key(doc),revision:doc.revision,path:doc.path,name:doc.name}
  }
  styleExample(request:Request) {
    const ref=request.styleReference
    return ref && this.documents().find(doc=>doc.id!==request.id && this.key(doc)===ref.key &&
      doc.revision===ref.revision && doc.path===ref.path && doc.name===ref.name)
  }
  private bind(owner:Doc,request:Request) {
    const docs=this.documents()
    if(!docs.includes(owner)||owner.id!==request.id||owner.revision!==request.revision||owner.name!==request.name)return
    const sources:Binding[]=[]
    for(const input of request.sources??[request]){
      const doc=docs.find(d=>d.id===input.id)
      if(!doc || doc.revision!==input.revision || doc.name!==input.name)return
      sources.push({doc,path:doc.path,revision:doc.revision,name:doc.name})
    }
    if(request.styleOnly){
      const doc=this.styleExample(request)
      if(!doc || request.scopeId!=='selection' || request.sources)return
      sources.push({doc,path:doc.path,revision:doc.revision,name:doc.name})
    }
    return sources
  }
  private attached(sources:Binding[]) {
    const docs=this.documents()
    return sources.every(s=>docs.includes(s.doc)&&s.doc.path===s.path&&s.doc.name===s.name)
  }
  private current(sources:Binding[]) {
    return this.attached(sources)&&sources.every(s=>s.doc.revision===s.revision)
  }

  answer(owner:Doc) {
    const saved=this.answers.get(owner)
    return saved && this.current(saved.sources) && (!saved.value.request.usesReference ||
      referenceCurrent(owner,saved.value.request,saved.referenceToken))?saved.value:null
  }
  previous(owner:Doc):readonly PastReply[] {
    const stored=this.history.get(owner)
    return stored && this.current(stored.sources) ? stored.replies : []
  }
  running(owner:Doc) { return this.jobs.get(owner)?.id }
  failure(owner:Doc) { return this.failures.get(owner)?.message }
  clearFailure(owner:Doc) { this.failures.delete(owner) }
  cancel(owner:Doc) {
    const job=this.jobs.get(owner)
    if(!job)return
    this.jobs.delete(owner)
    void job.cancel().catch(()=>{})
  }
  discardReference(owner:Doc){
    if(this.answers.get(owner)?.value.request.usesReference)this.answers.delete(owner)
    if(this.jobs.get(owner)?.request.usesReference)this.cancel(owner)
    if(this.failures.get(owner)?.job.request.usesReference)this.clearFailure(owner)
  }
  // External replacement can retain the same file name, byte content and
  // document revision. Drop every dependent binding, including late replies.
  detach(owner:Doc){
    this.fileChoices.delete(owner)
    this.keys.delete(owner)
    this.advice.delete(owner)
    this.history.delete(owner)
    const includes=(bindings:Binding[])=>bindings.some(s=>s.doc===owner)
    for(const [doc,answer] of this.answers)if(includes(answer.sources))this.answers.delete(doc)
    for(const [doc,job] of this.jobs)if(includes(job.sources))this.cancel(doc)
    for(const [doc,failure] of this.failures)if(includes(failure.job.sources))this.failures.delete(doc)
    for(const [id,entry] of this.tabs)if(includes(entry.sources))this.tabs.delete(id)
  }
  forgetTurn(owner:Doc,answer:string,question:string){
    this.discardReference(owner)
    const current=this.answer(owner)
    if(current?.answer===answer && current.request.question===question)this.answers.delete(owner)
    const history=this.history.get(owner)
    if(history)this.history.set(owner,{sources:history.sources,replies:history.replies.filter(item=>
      item.answer!==answer || item.question!==question.slice(0,300))})
  }
  forget(owner:Doc){
    this.cancel(owner)
    this.history.delete(owner)
    this.answers.delete(owner)
    this.clearFailure(owner)
  }
  revoke(){
    this.vaultChoices.clear()
    this.fileChoices.clear()
    this.revokeProviderGrants()
  }
  revokeProviderGrants(){
    this.grants.clear()
    this.failures.clear()
    for(const owner of [...this.jobs.keys()])this.cancel(owner)
    for(const owner of [...this.answers.keys()])this.discardReference(owner)
  }
  reset(){
    this.revoke()
    this.keys=new WeakMap()
    this.paused.clear()
    this.advice.clear()
    this.history.clear()
    this.answers.clear()
    this.tabs.clear()
  }
  reconcile(active:Doc,scope:string,range:VisibleRange|null){
    for(const owner of this.fileChoices.keys())if(!this.documents().includes(owner))this.fileChoices.delete(owner)
    for(const owner of this.paused.keys())if(!this.documents().includes(owner))this.paused.delete(owner)
    for(const owner of this.advice.keys())if(!this.documents().includes(owner))this.advice.delete(owner)
    for(const [owner,entry] of this.history)if(!this.current(entry.sources))this.history.delete(owner)
    for(const [owner,saved] of this.answers)if(!this.current(saved.sources) || saved.value.request.usesReference &&
      (owner!==active || !referenceCurrent(owner,saved.value.request,saved.referenceToken)))this.answers.delete(owner)
    const stale=(owner:Doc,job:Job)=>!this.current(job.sources) ||
      job.request.usesReference && (owner!==active || !referenceCurrent(owner,job.request,job.referenceToken)) ||
      owner===active && job.request.scopeId.startsWith('["table"') &&
      (owner.mode!=='Table'&&owner.mode!=='Chart'||range && (tableScope(range)!==job.request.scopeId||(!job.request.aggregate && scope!==job.request.text)))
    for(const [owner,job] of this.jobs)if(stale(owner,job))this.cancel(owner)
    for(const [owner,{job}] of this.failures){
      if(stale(owner,job) || (active===owner && job.request.scopeId==='selection' && scope!==job.request.text))
        this.clearFailure(owner)
    }
    for(const [id,entry] of this.tabs)if(!this.attached(entry.sources))this.tabs.delete(id)
  }

  publish(owner:Doc,value:Result,focus=true,referenceToken?:string){
    const sources=this.bind(owner,value.request)
    if(!sources || value.request.usesReference && !referenceCurrent(owner,value.request,referenceToken))return
    this.clearFailure(owner)
    const stored=this.answers.get(owner)
    if(stored && wholeNote(stored.value) && this.current(stored.sources)){
      // Keep display text only. Earlier replies never enter a new request.
      const last=stored.value
      const reply={action:last.request.kind,question:last.request.question.slice(0,300),answer:last.answer,unsupported:last.unsupported}
      this.history.set(owner,{sources:stored.sources,replies:[reply,...this.previous(owner)].slice(0,5)})
    }
    // Style edits and reference discussions stay in the current panel,
    // even when the provider returns a long explanation.
    if(!value.request.styleOnly && !value.request.usesReference && !value.request.aggregate && (value.rowEvidence?.length||value.request.sources||value.request.kind==='Extract'||value.answer.length>900||value.answer.split('\n').length>10)){
      const id=crypto.randomUUID()
      this.answers.delete(owner)
      // A local analysis tab displays the derived facts and their row evidence.
      // It cannot apply a rewrite or extract and must not retain a second raw grid.
      if(!value.generated && value.request.kind==='Analyze' && ['csv','tsv'].includes(value.request.fileKind)){
        value={...value,request:{...value.request,text:''}}
      }
      this.tabs.set(id,{id,value,sources})
      if(focus)this.activate(id,owner)
    }else this.answers.set(owner,{value,sources,referenceToken})
  }

  async run(owner:Doc,input:Request,ai:SessionAI,provider:string,model:string,reference?:AnswerReference){
    const sources=this.bind(owner,input)
    const referenceToken=reference?owner.token:undefined
    const referenceAnswer=reference?.answer
    if(!sources || !!input.usesReference!==!!reference || reference &&
      (!referenceAnswer?.trim() || this.historyPaused(owner) || !referenceCurrent(owner,input,referenceToken)))return
    this.discardReference(owner)
    this.cancel(owner)
    this.clearFailure(owner)
    const request:Request={...input,sources:input.sources?.map(s=>({...s}))}
    const id=crypto.randomUUID()
    const epoch=this.epoch()
    const job={id,request,sources,referenceToken,cancel:()=>ai.cancel(id)}
    this.jobs.set(owner,job)
    const valid=()=>this.jobs.get(owner)===job && epoch===this.epoch() && this.current(sources) &&
      (!reference || reference.answer===referenceAnswer && !this.historyPaused(owner) && referenceCurrent(owner,request,referenceToken))
    try{
      if(reference && (!valid() || !await reference.valid() || !valid())){
        if(valid())this.failures.set(owner,{job,message:'The saved answer changed or is unavailable. Choose it again.'})
        return
      }
      const action=request.kind.toLowerCase()
      const response=await ai.run({id,provider,model,action,...(request.generation?{generation:request.generation,withReceipt:true}:{}),scopeId:request.scopeId,text:request.text,question:request.question,consent:true,
        ...(reference?{reference:referenceAnswer}:{})})
      if(!valid())return
      if(reference && (!await reference.valid() || !valid())){
        if(valid())this.failures.set(owner,{job,message:'The saved answer changed or is unavailable. Choose it again.'})
        return
      }
      const {answer,usage,reportedModel}=typeof response==='string'?{answer:response,usage:undefined,reportedModel:undefined}:response
      const raw=JSON.parse(answer)
      let grounded=groundResponse(raw,request.text,action,request.question)
      if(request.aggregate && request.totals && !supportedSummary(grounded,request.totals.preview)){
        grounded={answer:'',unsupported:true,withheld:true,quotes:[],tasks:[]}
      }
      if(reference || request.aggregate)grounded.rewrite=undefined
      if(request.sources||request.scopeId==='selection'||request.scopeId.startsWith('section-')){
        if(request.sources)grounded.rewrite=undefined
        const validQuotes=grounded.quotes.filter(quote=>{
          const evidenceSources=request.styleOnly?sources.slice(0,1):sources
          const matched=evidenceSources.filter(s=>s.doc.text.includes(quote))
          return matched.length===1&&matched[0].doc.text.indexOf(quote)===matched[0].doc.text.lastIndexOf(quote)
        })
        if(validQuotes.length!==grounded.quotes.length){
          grounded.rewrite=undefined
          grounded.unsupported=true
        }
        grounded.quotes=validQuotes
        grounded.citations=grounded.citations?.filter(entry=>validQuotes.includes(entry.quote))
        grounded.tasks=grounded.tasks.filter(task=>validQuotes.includes(task.quote))
        for(const preset of ['People','Dates','Amounts'] as const){
          if(grounded.presets?.[preset])grounded.presets[preset]=grounded.presets[preset].filter(row=>validQuotes.includes(row.quote))
        }
      }
      const excerpts=request.text===owner.text ? decisionExcerpts(request,grounded) : []
      const localEdit=reference?undefined:recoverShortening(request,raw,grounded,owner.text)
      this.publish(owner,{request,...grounded,generated:true,provider,model,usage,reportedModel,
        ...(excerpts.length?{decisionExcerpts:excerpts}:{}),
        ...(localEdit?{localShortening:true,rewrite:localEdit,answer:localEdit}:{})
      },true,referenceToken)
    }catch(error){
      if(valid() && request.aggregate && request.totals){
        this.publish(owner,{request,generated:false,unavailable:true,answer:'',quotes:[],unsupported:false,provider,model})
        return
      }
      if(valid())this.failures.set(owner,{job,message:reference?'The reference request could not be completed. Choose the saved answer again.':error instanceof Error?error.message:String(error)})
    }finally{
      if(this.jobs.get(owner)===job)this.jobs.delete(owner)
    }
  }
}
