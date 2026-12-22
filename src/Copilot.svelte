<script lang="ts">
  import { tick, onMount, onDestroy, untrack } from 'svelte';
  import { followUps } from './copilot-followup';
  import { tableScope, type CopilotSession } from './copilot-session';
  import { Sparkles, X, Settings2, Cable, ArrowLeft } from '@lucide/svelte';
  import type { VisibleRange } from './data/links';
  import {describeStyle,spellingPreference} from './editor/style-guidance';
  import {captureWritingTarget,styleChanges,type WritingEdit} from './editor/writing-review';
  import {documentProfile} from './overview';
  import {recommendedInput,recommendedOutput} from './ai-settings';
  import PrivateHistory from './PrivateHistory.svelte'
  import VaultWriting from './VaultWriting.svelte'
  import VaultEvidence from './VaultEvidence.svelte'
  import type {VaultIndex,VaultFile} from './vault-resolve'
  import DecisionPassages from './DecisionPassages.svelte'
  import DraftChanges from './DraftChanges.svelte';
  import WritingBatch from './pilot/WritingBatch.svelte';
  import KeptAnswer from './pilot/KeptAnswer.svelte';
  import {native,type KeptState,type SavedTurn,type WritingChoice,type WritingDefaults} from './shell-types';
  import {validateReplay} from './pilot/validate-replay';
  import SuggestionSettings from './SuggestionSettings.svelte'
  import Links from './Links.svelte';
  import AgentPanel from './AgentPanel.svelte';
  import type {Settings} from './ai-settings'
  import UsageReceipt from './pilot/UsageReceipt.svelte'
  import AnswerText from './pilot/AnswerText.svelte'
  import BookPlan from './pilot/BookPlan.svelte'
  import AggregateResult from './pilot/AggregateResult.svelte'
  import SummaryReview from './pilot/SummaryReview.svelte'
  import type {AggregatePreview} from './data/analysis-brief'
  import WritingReview from './pilot/WritingReview.svelte'
  import { startAnalysis } from './data/analysis-client'
  import { extrapolate } from './data/analysis';
  import { tableAdvice } from './data/table-advice';
  import { markdownSections, shortSelection, sameCapturedScope, scopeGrantKey, stripFluxKeys } from './provider-scope';
  import { suggestMarkdown, suggestionScanLimit, type Suggestion } from './suggestions';
  import type { Doc, Proposal } from './shell-types';
  import type { ResultRequest as Request } from './results';
  let { onBookRange, updatedAI, settingsOpen=false, openSettings, displayName, recovering=false, busy=false, composing, vault, onEvidence, vaultNote, onConnections, doc, docs, scope, dataRange, action, temporary, workspace, rangeIdentity, onScopeLabel, onReview, onReveal, onNote, onClose, session }: {
    onBookRange:(id:string,start:number,end:number)=>void; updatedAI?:Settings; settingsOpen?:boolean; openSettings:()=>void;
    vault?:VaultIndex|null;onEvidence?:(file:VaultFile,line:number,text:string)=>Promise<void>;
    recovering?:boolean;busy?:boolean;displayName:string;composing:boolean;vaultNote?:boolean; onConnections?:()=>void; doc: Doc; docs: Doc[]; scope: string; dataRange?: VisibleRange | null; action: {kind:string;seq:number;origin:Doc;revision:number;mode:string;scope:string;range:string} | null;
    temporary:boolean; workspace:string; rangeIdentity:()=>string;
    onScopeLabel?: (label: string) => void;
    onReview: (proposal: Proposal) => void; onReveal: (text: string, line?:number) => void; onNote: (text: string) => void; onClose: () => void; session: CopilotSession;
  } = $props();

  const hearth = (window as unknown as {hearth?: {onSuspend?:(callback:()=>void)=>()=>void;openExternal?: (url: string) => Promise<void>; ai: {
    settings(): Promise<Settings>;
    configure(settings: {expectedGeneration?:string;provider: Settings['provider']; model?: string; maxChars?: number; maxOutputTokens?:number; key?: string}): Promise<Settings>;
    run(input: {generation?:string;id:string; provider:string; model:string; action:string; scopeId:string; text:string; question:string; consent:boolean;reference?:string}): Promise<string>;
    cancel(id: string): Promise<void>;
  }}}).hearth;
  const ai = hearth?.ai;
  const forSetup=(value:Settings):Settings=>value.provider?value:{...value,maxChars:recommendedInput,maxOutputTokens:recommendedOutput}
  let settings = $state<Settings>({provider:null, model:'', maxChars:recommendedInput, maxOutputTokens:recommendedOutput, generation:'', hasKey:false});
  let provider = $state<NonNullable<Settings['provider']>>('flux');
  let connecting = $state(false);
  // Only process a save that happened while this instance was mounted.
  let lastSettings=untrack(()=>updatedAI)
  $effect(()=>{
    if(settingsOpen)untrack(()=>{resetPending();key=''})
    if(updatedAI && updatedAI!==lastSettings){
      lastSettings=updatedAI
      const next=updatedAI
      untrack(()=>{
        resetPending()
        settings=forSetup(next);provider=next.provider??'flux';model=next.model;limit=next.provider?next.maxChars:recommendedInput
        key='';providerNotice='Settings saved.'
      })
    }
  })
  let keyField = $state<HTMLInputElement>();
  $effect(() => { if (keyField) keyField.focus(); });
  let providerNotice = $state('');
  let model = $state('');
  let limit = $state(recommendedInput);
  const validLimit=$derived(Number.isInteger(limit) && limit>=1 && limit<=200000)
  let key = $state('');
  let panel = $state('');
  let question = $state('');
  type SavedReference={owner:Doc;path:string;token:string;identity:string;revision:number;text:string;workspace:string;
    id:string;generation:number;turnId:string;answer:string}
  let answerReference=$state.raw<SavedReference>()
  let activeReference=$state.raw<SavedReference>()
  let referenceApproval=$state.raw<{request:Request;proof:SavedReference;provider:NonNullable<Settings['provider']>;model:string}>()
  let referenceId=$state('')
  let styleDraft=$state(false)
  let savedDraft=$state(false)
  const writingContext=$derived({doc,id:doc.id,revision:doc.revision,path:doc.path,token:doc.token,
    identity:doc.linkIdentity,vault,vaultNote,root:vaultNote?vault?.root:undefined,workspace})
  let savedReveal=$state.raw<{binding:object;defaults:WritingDefaults}>()
  let fileBinding=$state.raw<object>()
  let fileRule=$state.raw<KeptState>()
  const fileChoice=$derived<WritingChoice|undefined>(fileRule && fileBinding===writingContext && !vaultNote ? {
    locale:fileRule.locale??'default',tone:fileRule.tone??'default',
  }:undefined)
  function writingRevealed(binding:object,defaults?:WritingDefaults){
    if(defaults && binding===writingContext)savedReveal={binding,defaults}
    else if(!defaults && savedReveal?.binding===binding)savedReveal=undefined
  }
  function fileRevealed(choice?:KeptState){
    // KeptAnswer publishes only a deliberately revealed current conversation.
    // Do not subscribe its effect to Copilot's document context.
    untrack(()=>{
      fileRule=choice
      fileBinding=choice?writingContext:undefined
    })
  }
  // Local proof for this draft only. The provider receives the edited question.
  let guidance=$state.raw<{origin:string; generation?:number; root?:string; file?:KeptState; sessionChoice?:WritingChoice}>()
  async function guidanceCurrent(){
    const proof=guidance
    if(!proof || temporary || session.historyPaused(doc) || doc.importOrigin)return false
    if(proof.root!==(vaultNote?vault?.root:undefined))return false
    if(proof.sessionChoice!==(proof.root?session.vaultChoices.get(proof.root):session.fileChoices.get(doc)))return false
    if(proof.file && !await validateReplay(proof.file,doc.path,doc.token))return false
    if(proof.generation!==undefined){
      try{
        const fresh=await native.writingDefaults?.('validate',{root:proof.root,generation:proof.generation})
        if(fresh?.generation!==proof.generation)return false
      }catch{return false}
    }
    return guidance===proof && !temporary && !session.historyPaused(doc)
  }
  const references=$derived(docs.filter(item=>item!==doc && !item.importOrigin && /^(md|markdown)$/.test(item.kind)))
  const reference=$derived(references.find(item=>item.id===referenceId))
  const referenceStyle=$derived(reference?describeStyle(reference.text):'')
  const repeatedScope=$derived(!!scope && doc.text.indexOf(scope)!==doc.text.lastIndexOf(scope))
  function useReference(){
    if(!referenceStyle || !selected || repeatedScope || question.trim())return
    question=referenceStyle+' Rewrite the selection using only these style choices. Preserve names, numbers, dates, claims, negations and Markdown. Return a replacement for review.'
    styleDraft=true
    shortcut=capture('Ask')
    showPanel('Ask')
  }
  let choices=$state.raw<{request:Request; edits:WritingEdit[]}>()
  let styleFields=$state<HTMLFieldSetElement>()
  let includedEdits=$state<string[]>([])
  $effect(()=>{
    if(choices && (choices.request!==result?.request || !canRepeat(choices.request))){
      choices=undefined
      includedEdits=[]
    }
  })
  function shorteningCurrent(request:Request){
    return !composing && !askingComposition && !busy && !recovering && !repeatedScope && selected &&
      request.scopeId==='selection' && request.generation===settings.generation && sameCapturedScope(request,capture('Ask'))
  }
  function reviewRewrite(){
    if(!result?.rewrite || result.request.usesReference || !scope)return
    if(result.localShortening && !shorteningCurrent(result.request))return
    if(result.request.styleOnly){
      try{
        const example=session.styleExample(result.request)
        if(!example || !canRepeat(result.request))throw Error('The selection or example changed. Prepare the edit again.')
        const edits=styleChanges(doc.text,scope,result.rewrite)
        const choose=edits.length>1 && choices?.request!==result.request
        const ids=choose || edits.length===1 ? edits.map(edit=>edit.id) : includedEdits
        // Validate enclosing Markdown blocks before offering any choices.
        const preview=captureWritingTarget(doc,[example])(edits,ids,()=>({docs,composing}),'style')
        if(choose){
          choices={request:result.request,edits}
          includedEdits=ids
          void tick().then(()=>styleFields?.querySelector('input')?.focus())
          return
        }
        onReview(preview)
      }catch(failure){report(failure)}
      return
    }
    onReview({id:doc.id,revision:doc.revision,text:doc.text.replace(scope,()=>result!.rewrite!),actor:'Assistant',source:scopeLabel,reason:'Replace selected passage'})
  }
  let shortcut=$state.raw<Request|null>(null);
  function setPaused(paused:boolean){
    resetPending()
    question='';shortcut=null;styleDraft=false;savedDraft=false;guidance=undefined;referenceId=''
    rememberScope=false
    session.setHistoryPaused(doc,paused)
  }
  function canRepeat(request:Request){
    if(request.aggregate || request.guidedWriting || request.usesReference)return false
    return !request.styleOnly || (!!session.styleExample(request) && selected && sameCapturedScope(request,capture('Ask')))
  }
  function repeat(request:Request){
    if(!canRepeat(request))return
    if(request.kind==='Ask'){
      if(request.styleOnly)referenceId=session.styleExample(request)!.id
      shortcut=request.styleOnly?request:null
      styleDraft=!!request.styleOnly
      savedDraft=!!request.freshConsent
      question=request.question
    }
    start(request.kind)
  }
  function resetShortcut(){
    if(!shortcut)return;
    if(question===shortcut.question) question='';
    shortcut=null;
    styleDraft=false; savedDraft=false; guidance=undefined;
  }
  let error = $state('');
  const running = $derived(session.running(doc));
  const failure = $derived(session.failure(doc));
  const result = $derived.by(() => {
    const answer = session.answer(doc);
    if (!answer || answer.request.revision !== doc.revision || answer.request.name !== doc.name) return null;
    if (answer.request.scopeId.startsWith('["table"') && (!grid || (!answer.request.aggregate && answer.request.text !== scope) ||
        answer.request.scopeId !== tableScope(dataRange))) return null;
    return answer;
  });
  let pending = $state.raw<Request | null>(null);
  let awaitingConnection = $state<Request | null>(null);
  let rememberScope = $state(false);
  let intent = 0;
  let available = $state(false);
  let destroyed = false;

  const advice=$derived(session.adviceFor(doc))
  let urgentLink=$state(false)
  let blockedSuggestions=$state(true)
  // Save As can move this tab under the root before the next vault refresh.
  const muteRoot=$derived.by(()=>{
    if(!vault || !doc.path)return
    if(vaultNote)return vault.root
    const win=/^[A-Za-z]:\\|^\\\\/.test(vault.root)
    const normalize=(file:string)=>win?file.replaceAll('\\','/').toLowerCase():file
    const prefix=normalize(vault.root).replace(/\/$/,'')+'/'
    if(normalize(doc.path).startsWith(prefix))return vault.root
  })
  const pausedSuggestions=$derived(advice.muted || blockedSuggestions || session.historyPaused(doc))
  let askingComposition=$state(false)
  let ready=$state(false)
  $effect(()=>{
    void writingContext
    ready=false
    void question
    if(composing || askingComposition || busy || recovering || running || pending ||
      connecting || awaitingConnection || (panel && panel!=='Ask') || pausedSuggestions || temporary || !/^(md|markdown)$/.test(doc.kind))return
    const timer=setTimeout(()=>{ready=true},2000)
    return ()=>clearTimeout(timer)
  })
  const markdownFile=$derived(/^(md|markdown)$/.test(doc.kind))
  const grid = $derived(doc.mode === 'Table' || doc.mode === 'Chart');
  const dataFile = $derived(doc.kind === 'csv' || doc.kind === 'tsv');
  const tableEligible=$derived(grid && dataFile && !!dataRange && dataRange.revision===doc.revision &&
    !dataRange.editing && doc.text===doc.saved && !composing && !askingComposition &&
    !busy && !recovering && !running && !pending && !connecting && !awaitingConnection &&
    (!panel || panel==='Ask') && !question.trim() && !error && !pausedSuggestions && !temporary && !urgentLink && !result)
  let quietRange=$state.raw<VisibleRange|null>(null)
  $effect(()=>{
    void doc.id
    void doc.mode
    void question
    void panel
    quietRange=null
    if(!tableEligible || !dataRange)return
    const captured=dataRange
    const timer=setTimeout(()=>{quietRange=captured},2000)
    return ()=>clearTimeout(timer)
  })
  const tableSuggestion=$derived(tableEligible && quietRange===dataRange && dataRange
    ? tableAdvice(dataRange,advice.hidden) : undefined)
  // Saved choices are supplied only by a current, visible reveal. Session
  // choices retain their existing per-tab or per-vault lifetime, but each
  // reminder is validated against the exact current document context.
  const spellingCandidate=$derived.by(()=>{
    if(!ready || !markdownFile || pausedSuggestions || urgentLink || result ||
      composing || askingComposition || busy || recovering || running || pending || connecting ||
      awaitingConnection || panel || question.trim() || error || failure || temporary || doc.importOrigin ||
      doc.status==='Conflict' || doc.status==='File missing' || doc.status==='Recovery paused' ||
      choice==='multiple' || !docs.includes(doc) || (muteRoot && !vaultNote) ||
      (vaultNote && (!vault || !doc.path || !doc.token || !doc.linkIdentity)))return
    const binding=writingContext
    const defaults=savedReveal?.binding===binding?savedReveal.defaults:undefined
    const file=fileChoice?fileRule:undefined
    const current=binding.root?session.vaultChoices.get(binding.root):session.fileChoices.get(doc)
    const spelling=spellingPreference(defaults??{generation:0},!!binding.root,current,fileChoice,binding.root?undefined:current)
    if(spelling)return {binding,defaults,file,spelling}
  })
  let checkedSpelling=$state.raw<typeof spellingCandidate>()
  $effect(()=>{
    const candidate=spellingCandidate
    checkedSpelling=undefined
    if(!candidate)return
    let active=true
    const {binding,defaults,file}=candidate
    void (async()=>{
      try{
        if(binding.path && (!binding.token || !binding.identity ||
          !await native?.checkLinkedFile(binding.path,binding.token,binding.identity)))return
        if(!active)return
        if(binding.root){
          const flags=await native?.suggestionMutes('check',{root:binding.root})
          if(!flags || flags.profile || flags.vault)return
        }
        if(!active)return
        if(file && !await validateReplay(file,binding.path,binding.token))return
        if(!active)return
        if(defaults){
          const fresh=await native?.writingDefaults?.('validate',{root:binding.root,generation:defaults.generation})
          if(fresh?.generation!==defaults.generation)return
        }
        if(active && spellingCandidate===candidate)checkedSpelling=candidate
      }catch{/* Unavailable or stale preferences must remain inactive. */}
    })()
    return ()=>{active=false}
  })
  const suggestions=$derived(ready && markdownFile && !pausedSuggestions && !urgentLink && !result
    ? suggestMarkdown(doc.text,advice.hidden,spellingCandidate===checkedSpelling?checkedSpelling?.spelling:undefined).slice(0,vaultNote?2:3) : [])
  function showSuggestion(item: Suggestion, earlier = false) {
    if(!suggestions.includes(item))return
    const target = earlier ? item.earlier : item;
    if(!target)return
    const passage = target.quote.trimEnd();
    const visible = passage.replace(/^ {0,3}(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, '');
    const visibleOffset = target.offset + passage.length - visible.length;
    const ambiguous = (quote: string, offset: number) =>
      doc.text.indexOf(quote) !== offset || doc.text.indexOf(quote, offset + 1) >= 0;
    if (ambiguous(passage, target.offset) || (visible !== passage && ambiguous(visible, visibleOffset))) onReveal('', target.line);
    else onReveal(passage);
  }
  function dismissSuggestion(item:Suggestion){
    if(suggestions.includes(item))session.changeAdvice(doc,item.offset)
  }
  const sections = $derived(/^(md|markdown)$/.test(doc.kind) ? markdownSections(doc.text) : []);
  let choice = $state('auto');
  let scanned=$state.raw<{owner:Doc;revision:number;text:string;path:Doc['path'];token:Doc['token'];value:ReturnType<typeof documentProfile>}|null>(null)
  const canProfile=$derived(!composing && !panel && !pending && !running && !result && !scope && choice==='auto' &&
    !busy && !recovering && !temporary && /^(md|markdown)$/.test(doc.kind))
  $effect(()=>{
    scanned=null
    if(!canProfile)return
    const owner=doc, {revision,text,path,token}=owner
    const timer=setTimeout(()=>{
      if(canProfile && doc===owner && doc.revision===revision && doc.text===text && doc.path===path && doc.token===token)
        scanned={owner,revision,text,path,token,value:documentProfile(owner)}
    },650)
    return ()=>clearTimeout(timer)
  })
  const overview=$derived(canProfile && scanned?.owner===doc && scanned.revision===doc.revision &&
    scanned.text===doc.text && scanned.path===doc.path && scanned.token===doc.token ? scanned.value : null)
  let included = $state<string[]>([]);
  let picker = $state<HTMLSelectElement>();
  let inspectScope=$state(false);
  let scopePanel = $state<HTMLDetailsElement>();
  const section = $derived(sections.find(s => choice === 'heading-' + s.start));
  const selected = $derived(choice === 'auto' && !!scope);
  const additional = $derived(choice === 'multiple' ? docs.filter(item => item.id !== doc.id && included.includes(item.id)) : []);
  const sources = $derived(additional.length ? [doc,...additional] : []);
  const input = $derived(grid || selected ? scope : section ? doc.text.slice(section.start,section.end)
    : sources.length ? sources.map((item,index) => '[Document ' + (index+1) + ' · ' + item.name + ']\n' + item.text).join('\n\n')
    : choice === 'document' || choice === 'auto' ? doc.text : '');
  const scopeLabel = $derived(grid ? 'Table scope · ' + (dataRange?.sourceRows ? dataRange.sourceRows.length.toLocaleString() + ' of ' + dataRange.table.rows.length.toLocaleString() + ' rows · ' : '') + doc.name
    : selected ? 'Selection · ' + scope.trim().split(/\s+/).length + ' words'
    : section ? 'Section · ' + section.label
    : choice === 'multiple' ? (1 + additional.length) + ' documents'
    : 'Document · ' + displayName);
  const byteCount = $derived(new TextEncoder().encode(input).length);
  const compactLabel = $derived(grid ? 'Rows' : selected ? 'Selection' : section ? 'Section' : choice === 'multiple' ? 'Documents' : 'Document');
  $effect(() => { onScopeLabel?.(compactLabel); });
  let questionField = $state<HTMLTextAreaElement>()
  const referenceEligible=$derived(!temporary && !vaultNote && !doc.importOrigin && !session.historyPaused(doc) &&
    !busy && !recovering && !composing && markdownFile && !grid && !selected && (choice==='auto'||choice==='document') &&
    docs.includes(doc) && !!doc.path && !!doc.token && !!doc.linkIdentity && doc.text===doc.saved &&
    !['Conflict','File changed on disk','File missing','Recovery paused','Recovered'].includes(doc.status) && !!native?.keptWork)
  function referenceBound(proof:SavedReference){
    return !destroyed && referenceEligible && proof.owner===doc && proof.path===doc.path && proof.token===doc.token &&
      proof.identity===doc.linkIdentity && proof.revision===doc.revision && proof.text===doc.text && proof.workspace===workspace
  }
  async function referenceCurrent(proof:SavedReference,valid:()=>boolean){
    if(!referenceBound(proof) || !valid())return false
    try{
      if(!await native.checkLinkedFile(proof.path,proof.token,proof.identity) || !valid())return false
      const fresh=await native.keptWork?.('resume',{path:proof.path,token:proof.token,id:proof.id,generation:proof.generation})
      return referenceBound(proof) && valid() && fresh?.state==='current' && fresh.id===proof.id && fresh.generation===proof.generation &&
        !!fresh.turns?.some(turn=>turn.turnId===proof.turnId && turn.answer===proof.answer)
    }catch{return false}
  }
  function clearAnswerReference(){
    if(answerReference || activeReference || referenceApproval || pending?.usesReference || awaitingConnection?.usesReference)intent++
    if(answerReference)session.discardReference(answerReference.owner)
    if(activeReference)session.discardReference(activeReference.owner)
    session.discardReference(doc)
    answerReference=undefined;activeReference=undefined;referenceApproval=undefined
    if(pending?.usesReference)pending=null
    if(awaitingConnection?.usesReference)awaitingConnection=null
  }
  function chooseAnswerReference(saved:KeptState,turn:SavedTurn){
    if(!referenceEligible || running || saved.state!=='current' || !saved.id || saved.generation===undefined ||
      !saved.turns?.includes(turn) || !turn.answer.trim() || !doc.path || !doc.token || !doc.linkIdentity)return
    if(styleDraft || savedDraft || guidance){
      showPanel('Ask');error='Finish or clear the current prepared instruction first.';return
    }
    showPanel('Ask')
    answerReference={owner:doc,path:doc.path,token:doc.token,identity:doc.linkIdentity,revision:doc.revision,text:doc.text,
      workspace,id:saved.id,generation:saved.generation,turnId:turn.turnId,answer:turn.answer}
    const ticket=intent
    void tick().then(()=>{if(!destroyed && ticket===intent)questionField?.focus()})
  }
  $effect(()=>{
    if((answerReference && !referenceBound(answerReference)) || (activeReference && !referenceBound(activeReference)))
      untrack(clearAnswerReference)
  })
  const nextQuestions=$derived(result && !result.request.usesReference && ready && !pausedSuggestions && !urgentLink && !panel && !pending && !running && !composing &&
    !error && !failure && !styleDraft && !savedDraft && (!question.trim() || question===result.request.question)
    ? followUps(result,capture(result.request.kind)) : [])
  async function prepareFollowUp(prompt:string){
    if(!result || !nextQuestions.some(choice=>choice.prompt===prompt) ||
      !sameCapturedScope(result.request,capture(result.request.kind)))return
    question=prompt
    savedDraft=true
    shortcut=capture('Ask')
    showPanel('Ask')
    const ticket=intent
    await tick()
    if(!destroyed && intent===ticket)questionField?.focus()
  }
  let calculation=$state.raw<ReturnType<typeof startAnalysis>>()
  let chosenMeasures=$state<string[]>([])
  let aggregateQuestion=$state('')
  let totalsForm=$state<HTMLDetailsElement>()
  let compareLocally=$state(false)
  let editingTotals=$state.raw<Request>()
  const summaryResult=$derived(result?.request.totals && result.request!==editingTotals && !panel && !pending && !running && !calculation ? result : null)
  function editTotals(compare:boolean){
    const prior=summaryResult?.request
    if(!prior?.totals)return
    chosenMeasures=prior.totals.preview.fields.map(field=>field.name)
    aggregateQuestion=prior.question
    compareLocally=compare||prior.totals.comparison
    editingTotals=prior
    if(compare){
      resetPending()
      void calculate(capture('Analyze'),[...chosenMeasures],true)
    }else void tick().then(()=>{
      if(totalsForm){totalsForm.open=true;totalsForm.querySelector('textarea')?.focus()}
    })
  }
  let reviewButton=$state<HTMLButtonElement>()
  let prepared=$state.raw<{preview:AggregatePreview;sourceCount:number;filter?:string;request:Request;owner:Doc;provider:Settings['provider'];model:string}>()
  function stopCalculation(){
    calculation?.cancel()
    calculation=undefined
  }
  $effect(()=>{
    void doc.id; void doc.path; void doc.revision; void doc.mode; void workspace; void scope; void temporary
    if(grid)void dataRange?.sourceRows
    untrack(()=>{
      stopCalculation()
      if(pending?.aggregate)pending=null
      prepared=undefined
      compareLocally=false
      editingTotals=undefined
      chosenMeasures=[]
      aggregateQuestion=''
    })
  })
  async function calculate(request:Request,columns?:string[],localOnly=false){
    if(grid && (!dataRange || dataRange.editing || dataRange.revision!==doc.revision)){
      error='Finish editing the table before analyzing it.';return
    }
    const owner=doc
    const ticket=intent
    const prompt=aggregateQuestion.trim()
    const comparison=compareLocally
    let job:ReturnType<typeof startAnalysis>|undefined
    error=''
    try{
      job=startAnalysis({text:request.text,kind:doc.kind,sourceRows:grid?dataRange?.sourceRows:undefined,columns,comparison})
      calculation=job
      const data=await job.result
      if(destroyed || calculation!==job || owner!==doc || intent!==ticket || !requestStillCurrent(request))return
      if(columns){
        if(!data.brief || !data.preview || !dataRange){error=data.briefError || 'No summary could be prepared.';return}
        if(stripFluxKeys(prompt+'\n'+data.brief).found){error='Remove the API key before continuing.';return}
        const summary:Request={...request,kind:'Ask',aggregate:true,freshConsent:true,
          text:data.brief,question:prompt,label:'Column summary · '+(dataRange?.sourceRows?.length??0).toLocaleString()+' rows'}
        summary.totals={preview:data.preview,sourceCount:dataRange.table.rows.length,filter:dataRange.filter,comparison}
        if(localOnly){
          session.cancel(owner)
          session.publish(owner,{request:summary,generated:false,answer:'',quotes:[],unsupported:false})
          return
        }
        prepared={request:summary,owner,provider:settings.provider,model:settings.model,preview:data.preview,sourceCount:dataRange.table.rows.length,filter:dataRange.filter}
        requestConsent(summary)
      }else{
        session.publish(owner,{request,answer:data.answer,rowEvidence:data.rowEvidence,quotes:[],generated:false,unsupported:false})
        panel=''
      }
    }catch(e){
      if(!destroyed && owner===doc && intent===ticket && !(e instanceof DOMException && e.name==='AbortError'))report(e)
    }finally{if(calculation===job)calculation=undefined}
  }
  function cancelSummary(){
    resetPending()
    void tick().then(()=>reviewButton?.focus())
  }
  function sendSummary(request:Request){
    const proof=prepared
    const current=capture('Analyze')
    if(!proof || proof.request!==request || proof.owner!==doc || pending!==request || !grid || !ai ||
       request.generation!==settings.generation || !settings.provider || proof.provider!==settings.provider || proof.model!==settings.model || dataRange?.editing ||
       request.identity!==current.identity || request.scopeId!==current.scopeId || request.revision!==doc.revision ||
       requestBytes(request)>settings.maxChars || !dataRange || dataRange.revision!==doc.revision || temporary || busy || composing){
      resetPending();error='The table or connection changed. Prepare the summary again.';return
    }
    resetPending()
    void session.run(doc,request,ai,settings.provider,settings.model)
  }
  function resetPending() {
    stopCalculation()
    prepared=undefined
    clearAnswerReference()
    pending = null;
    awaitingConnection = null;
    intent++;
    error = '';
  }
  function setChoice(value:string) {
    resetPending();
    included = [];
    choice = value;
    if(shortcut && !sameCapturedScope(shortcut,capture('Ask'))){
      if(question===shortcut.question)resetShortcut();
      else error='Selection changed. Clear this instruction before asking about another passage.';
    }
    if (value === 'multiple' && scopePanel) scopePanel.open = true;
  }
  $effect(() => {
    // A new selection, revision or tab starts again with its own default.
    void doc.id; void doc.revision; void doc.mode; void scope;
    referenceId=''
    untrack(() => setChoice('auto'));
  });
  function needsPreview(request:Request) {
    return !!request.usesReference || !!request.freshConsent || !!request.sources || request.scopeId === 'selection' && shortSelection(request.text);
  }

  onMount(() => {
    const currentSettings=lastSettings
    void ai?.settings().then(value => {
      if(destroyed || currentSettings!==lastSettings){available=true;return}
      settings = forSetup(value); provider = value.provider ?? 'flux'; model = value.model; limit = value.provider?value.maxChars:recommendedInput; available = true;
    }).catch(reason => { available = true; report(reason); });
    if (!ai) available = true;
    const stop=hearth?.onSuspend?.(()=>{
      resetPending()
      const captured=settings
      available=false
      void ai?.settings().then(value=>{
        if(!destroyed && settings===captured)settings=forSetup(value)
      }).catch(report).finally(()=>available=true)
      referenceId='';question='';shortcut=null;styleDraft=false;savedDraft=false;guidance=undefined
      savedReveal=undefined;fileRevealed()
    });
    const changed=native?.onHistoryChanged?.(()=>{
      clearAnswerReference()
      savedReveal=undefined;fileBinding=undefined
    })
    return ()=>{stop?.();changed?.()}
  });
  onDestroy(() => {
    stopCalculation()
    destroyed = true;
    clearAnswerReference()
    intent++;
  });

  function report(reason: unknown) { error = reason instanceof Error ? reason.message : String(reason); }

  function providerName(value: Settings['provider']) {
    return value === 'flux' ? 'Flux Router' : value === 'ollama' ? 'Ollama' : value === 'anthropic' ? 'Anthropic' : 'No provider connected';
  }

  function destination(value: Settings['provider']) {
    return providerName(value) + (value === 'ollama' ? ' · local' : value ? ' · cloud' : '');
  }

  async function forgetAll(){
    if(!native?.keptWork)return
    try{
      const status=await native.keptWork('clear',{})
      if(status.state==='cancelled')return
      session.reset()
      providerNotice='Saved work, writing preferences and suggestion mutes forgotten.'
    }catch(e){
      providerNotice=String(e).includes('No saved work was removed')
        ? 'History unavailable. No saved work was removed.'
        : 'Some saved work may remain. Unlock the profile and retry.'
    }
  }
  function showPanel(next: string, preserveReference=false) {
    stopCalculation()
    prepared=undefined
    if(!preserveReference)clearAnswerReference()
    intent++;
    key = '';
    pending = null;
    awaitingConnection = null;
    providerNotice = '';
    error = '';
    if(panel==='Ask' && next==='' && shortcut?.question===question)resetShortcut();
    askingComposition=false
    panel = next;
  }

  async function configure(disconnect = false) {
    if (!ai || connecting || (!disconnect && !validLimit)) return;
    connecting = true;
    error = '';
    providerNotice = '';
    try {
      settings = await ai.configure(disconnect ? { provider: null,expectedGeneration:settings.generation } : {
        expectedGeneration:settings.generation,
        provider, model: provider === 'flux' ? undefined : model.trim() || undefined,
        maxChars: limit, maxOutputTokens: settings.provider?settings.maxOutputTokens:recommendedOutput, key: key.trim() || undefined,
      });
      if(disconnect){settings=forSetup(settings);limit=settings.maxChars}
      key = '';
      model = settings.model;
      if(disconnect){clearAnswerReference();session.revoke()}
      else session.revokeProviderGrants()
      intent++;
      const request = awaitingConnection ? {...awaitingConnection,generation:settings.generation} : null;
      awaitingConnection = null;
      pending = null;
      if (!destroyed && !disconnect && request && panel === 'Settings' && requestStillCurrent(request)) {
        panel = '';
        if(request.guidedWriting || request.usesReference)await checkGrant(request,intent,false,true)
        else requestConsent(request);
      }
      providerNotice = disconnect ? 'Disconnected.' : settings.provider === 'flux' ? 'Flux Router connected.' : providerName(settings.provider) + ' configured.';
    } catch (failure) { report(failure); }
    finally { connecting = false; }
  }

  function capture(kind: string): Request {
    const scopeId = grid ? tableScope(dataRange) : selected ? 'selection'
      : section ? 'section-' + section.start : sources.length ? JSON.stringify(sources.map(d => [d.id,d.revision])) : 'document';
    const identity = JSON.stringify([session.key(doc),workspace,doc.path,doc.mode,selected ? rangeIdentity() : '',
      ...additional.map(item=>[session.key(item), item.path])]);
    const usesReference=kind==='Ask' && !!answerReference
    return {id:doc.id, revision:doc.revision, name:doc.name, identity,generation:settings.generation,
      styleReference:kind==='Ask'&&styleDraft&&reference?session.styleReference(reference):undefined,
      guidedWriting:kind==='Ask'&&!!guidance,
      styleOnly:kind==='Ask'&&styleDraft,usesReference,freshConsent:usesReference||session.historyPaused(doc)||kind==='Ask'&&(styleDraft||savedDraft), text:input, label:scopeLabel,
      sources: sources.length ? sources.map(({id,revision,name}) => ({id,revision,name})) : undefined,
      fileKind:doc.kind, scopeId, kind, question:kind === 'Ask' ? question : ''};
  }

  function requestStillCurrent(request: Request) {
    const current = capture(request.kind);
    return !destroyed && !temporary && !settingsOpen && request.generation===settings.generation && (!request.styleOnly || (!!reference && session.styleExample(request)===reference)) &&
      !!request.usesReference===!!current.usesReference && sameCapturedScope(request, current) && request.question === current.question;
  }

  function requestBytes(request:Request,proof?:SavedReference){
    const encoder=new TextEncoder()
    return encoder.encode(request.text).length+encoder.encode(request.question).length+(proof?encoder.encode(proof.answer).length:0)
  }
  function requestConsent(request: Request) {
    const proof=request.usesReference?answerReference:undefined
    if(request.usesReference && (!proof || !referenceBound(proof)))return
    const size=requestBytes(request,proof);
    if (size > settings.maxChars) {
      error = 'This request needs ' + size.toLocaleString() + ' bytes. Limit ' + settings.maxChars.toLocaleString() + '. ' + (proof?'Shorten the question or remove the saved answer reference.':grid?'Filter the table or select fewer rows. Use Ask about totals for a smaller summary, or Analyze to work locally.':'Choose a section or a smaller selection.');
      if(proof)panel='Ask'
      return;
    }
    rememberScope = false;
    referenceApproval=proof&&settings.provider?{request,proof,provider:settings.provider,model:settings.model}:undefined
    pending = request;
  }

  function start(kind: string, requireConfirmation = false) {
    if(kind==='Ask' && (askingComposition || composing))return;
    stopCalculation()
    prepared=undefined
    if(kind!=='Ask')clearAnswerReference()
    session.clearFailure(doc);
    if(kind==='Ask' && styleDraft && (!reference || !shortcut || session.styleExample(shortcut)!==reference)){
      error='The style example changed. Clear this instruction and prepare the edit again.'
      return
    }
    if(kind==='Ask' && shortcut && !sameCapturedScope(shortcut,capture('Ask'))){
      error='The selection changed. Choose the passage again before using this instruction.';
      return;
    }
    const sequence = ++intent;
    error = '';
    pending = null;
    awaitingConnection = null;
    referenceApproval=undefined
    if (kind === 'Scope') {
      if (scopePanel) scopePanel.open = true;
      void tick().then(() => picker?.focus());
      return;
    }
    if (kind === 'Settings' || kind === 'Agents' || (kind === 'Ask' && !question.trim())) { showPanel(kind); return; }
    if (kind === 'Ask') {
      const sanitized = stripFluxKeys(question);
      if (sanitized.found) {
        question = sanitized.text;
        showPanel('Ask');
        error = 'A Flux Router key was removed from your question. Enter it in Provider settings.';
        return;
      }
    }
    if (choice === 'multiple' && (!additional.length || additional.length !== included.length)) {
      error = 'Choose at least one other open document for this request.';
      return;
    }
    session.cancel(doc);
    const request = capture(kind);
    if (!request.text.trim()) { error = 'Add content or select text first.'; return; }
    if (doc.kind === 'csv' || doc.kind === 'tsv') {
      if (kind === 'Analyze' || kind === 'Extract' || kind === 'Extrapolate') {
        if(kind==='Analyze'){panel='';void calculate(request);return}
        const answer=kind==='Extrapolate'?extrapolate(request.text,doc.kind):request.text
        session.publish(doc,{request,answer,rowEvidence:[],quotes:[],generated:false,unsupported:false})
        panel = '';
        return;
      }
    } else if (kind === 'Extrapolate') { error = 'Open a table with a time column and a numeric measure.'; return; }
    if(request.usesReference && (!answerReference || !referenceBound(answerReference) || stripFluxKeys(answerReference.answer).found)){
      clearAnswerReference();error='The selected saved answer is unavailable for this request. Select it again or remove it before asking.';return;
    }
    if (requestBytes(request,request.usesReference?answerReference:undefined) > settings.maxChars) {
      requestConsent(request);
      return;
    }
    if (!settings.provider) {
      showPanel('Settings',!!request.usesReference);
      awaitingConnection = request;
      return;
    }
    panel = '';
    void checkGrant(request, sequence, false, requireConfirmation);
  }

  async function checkGrant(request: Request, sequence: number, allowed: boolean, requireConfirmation = false) {
    const { provider, model } = settings;
    if (!provider || request.generation!==settings.generation) return;
    if(request.usesReference){
      const proof=answerReference
      const approved=referenceApproval
      const valid=()=>intent===sequence && provider===settings.provider && model===settings.model &&
        answerReference===proof && requestStillCurrent(request) && (!allowed ||
          approved?.request===request && approved.proof===proof && approved.provider===provider && approved.model===model)
      if(!proof || !await referenceCurrent(proof,valid)){
        if(intent===sequence){
          clearAnswerReference();error='The selected saved answer or its source changed. Select it again before sending.'
        }
        return
      }
      if(allowed)await dispatch(request,proof,sequence)
      else requestConsent(request)
      return
    }
    if(allowed && pending!==request)return
    const remember = allowed && rememberScope && !needsPreview(request);
    try {
      const grant = await scopeGrantKey(provider, model, request)+request.generation;
      if(request.guidedWriting && !await guidanceCurrent()){
        if(intent===sequence){
          // Keep a separately appended user instruction without bringing a
          // revoked preference back into a later prompt.
          const prior=shortcut?.question
          const added=prior && question.startsWith(prior)?question.slice(prior.length).trim():''
          pending=null
          question=''
          resetShortcut()
          if(added){
            question=added
            savedDraft=true
            shortcut=capture('Ask')
            showPanel('Ask')
          }
          error='The writing preferences changed or are unavailable. Review them again before sending.'
        }
        return
      }
      if (intent !== sequence || provider !== settings.provider || model !== settings.model || request.generation!==settings.generation) return;
      if (!requestStillCurrent(request)) {
        pending = null;
        error = 'The scope changed. Start the action again.';
        return;
      }
      if (remember) session.grants.set(grant,Date.now()+30*60*1000);
      if (allowed || (!requireConfirmation && !needsPreview(request) && (session.grants.get(grant)??0)>Date.now())) await dispatch(request);
      else requestConsent(request);
    } catch (failure) {
      if (intent === sequence) report(failure);
    }
  }

  function cancel() { clearAnswerReference();session.cancel(doc); }

  async function dispatch(request: Request,proof?:SavedReference,sequence=intent) {
    if (!ai || !settings.provider || !requestStillCurrent(request)) {
      pending = null; error = 'The scope changed. Start the action again.'; return;
    }
    if(request.usesReference){
      if(!proof || answerReference!==proof || intent!==sequence || !referenceBound(proof))return
      const owner=doc,{provider,model}=settings
      activeReference=proof
      answerReference=undefined;referenceApproval=undefined
      pending=null;panel='';question=''
      // Only this submission retains the chosen answer. Revalidate before
      // sending and publishing, including changes while the model is running.
      const valid=()=>activeReference===proof && intent===sequence && provider===settings.provider && model===settings.model &&
        sameCapturedScope(request,capture('Ask'))
      try{await session.run(owner,request,ai,provider,model,{answer:proof.answer,valid:()=>referenceCurrent(proof,valid)})}
      finally{if(activeReference===proof)activeReference=undefined}
      return
    }
    pending = null;
    panel = '';
    // Retire submitted guided text with its consent and style flags.
    // A different action must not detach a still-edited draft from its scope.
    if(request.kind==='Ask'){
      if(styleDraft||savedDraft)question=''
      resetShortcut()
      styleDraft=false;savedDraft=false
    }
    if (request.sources) setChoice('auto');
    await session.run(doc,request,ai,settings.provider,settings.model);
  }

  $effect(() => {
    void doc.id; void doc.path; void temporary; void vault?.root;
    untrack(() => {
      question = '';
      referenceId='';styleDraft=false;savedDraft=false;guidance=undefined;fileRevealed();savedReveal=undefined;
      shortcut=null;
      showPanel(panel === 'Agents' && !temporary ? 'Agents' : '');
      if (scopePanel) scopePanel.open = false;
    });
  });
  let lastWorkspace:string | undefined;
  $effect(() => {
    const root = workspace;
    if (lastWorkspace !== undefined && lastWorkspace !== root) untrack(() => {
      resetPending();
    });
    lastWorkspace = root;
  });

  $effect(() => {
    const command = action;
    if (available && command && command.seq > lastAction) {
      lastAction = command.seq;
      if (!temporary && command.origin === doc && command.revision === doc.revision &&
          command.mode === doc.mode && command.scope === scope && command.range === rangeIdentity())
        untrack(() => start(command.kind));
    }
  });
</script>

<script lang="ts" module>
  let lastAction = 0;
</script>

{#if panel === 'Agents' && !temporary}
  <div class="copilot-header"><Cable size={18}/><h2>Local MCP</h2><button aria-label="Close assistant" onclick={onClose}><X size={17}/></button></div>
  <AgentPanel {docs} {doc} {scope} {dataRange}/>
  <button class="back-assistant" onclick={()=>showPanel('Ask')}><ArrowLeft size={15}/> Ask Hearth</button>
{:else}
<div class="copilot-header"><Sparkles size={18}/><h2>Assistant</h2><button aria-label="AI Settings" title="AI Settings" disabled={connecting} onclick={openSettings}><Settings2 size={16}/></button><button style="margin-left:0" aria-label="Close assistant" onclick={onClose}><X size={17}/></button></div>
{#if temporary}
  <p>Viewing a result. Return to its source to use Ask Hearth.</p>
{:else}
{#if pending?.aggregate && prepared && prepared.request===pending}
  {@const approved=pending}
  <SummaryReview preview={prepared.preview} request={approved} sourceCount={prepared.sourceCount}
    filter={prepared.filter} destination={destination(prepared.provider)} model={prepared.model}
    bytes={requestBytes(approved)} limit={settings.maxChars} outputLimit={settings.maxOutputTokens} local={prepared.provider==='ollama'}
    allow={()=>sendSummary(approved)} cancel={cancelSummary}/>
{/if}
<div hidden={!!pending?.aggregate}>
<div class="copilot-actions">
  <button class="section-toggle" aria-expanded={panel==='Ask'} onclick={() => showPanel(panel==='Ask'?'':'Ask')}>Ask</button>
  <button class="section-toggle" aria-expanded={panel==='Settings'} onclick={() => showPanel(panel==='Settings'?'':'Settings')}>Provider settings</button>
</div>
{#if !dataFile}
  <select class="scope-picker" aria-label="AI scope" bind:this={picker} value={choice} onchange={e => setChoice(e.currentTarget.value)}>
    {#if scope}<option value="auto">Selection</option>{/if}
    <option value={scope ? 'document' : 'auto'}>Entire document</option>
    {#if sections.length}
      <optgroup label="Sections">
        {#each sections as s,index}<option value={'heading-' + s.start}>{index+1}. {s.label}</option>{/each}
      </optgroup>
    {/if}
    {#if docs.length > 1}<option value="multiple">Add open documents…</option>{/if}
  </select>
  {#if choice === 'multiple'}
    <fieldset class="scope-files">
      <legend>Include once with {doc.name}</legend>
      <p>Each checked file shares its full text.</p>
      {#each docs.filter(item => item.id !== doc.id) as item (item.id)}
        <label title={item.path ?? item.name}><input type="checkbox" value={item.id} bind:group={included} onchange={resetPending}/>{docs.filter(d => d.name === item.name).length > 1 ? item.path || item.name : item.name}</label>
      {/each}
    </fieldset>
  {/if}
{/if}
<details bind:this={scopePanel} bind:open={inspectScope} class="copilot-scope"><summary>{scopeLabel}</summary>
  {#if inspectScope}
    <p>{destination(settings.provider)}</p>
    {#if input.length>200000}<p>First 200,000 characters shown. Narrow the scope to review less.</p>{/if}
    <pre>{input.slice(0,200000)}</pre>
  {/if}
</details>
{#if !grid}<small class:over={byteCount > settings.maxChars}>{byteCount.toLocaleString()} of {settings.maxChars.toLocaleString()} bytes · {destination(settings.provider)}</small>{/if}
{#if selected && !grid && shortSelection(scope)}
  <p class="scope-fragment">Selected “{scope}”</p>
{/if}
  {#if markdownFile && panel!=='Settings' && !pending}
    {#key workspace}<BookPlan {doc} {docs} provider={settings.provider} model={settings.model} maxChars={settings.maxChars} maxOutputTokens={settings.maxOutputTokens} generation={settings.generation} disabled={composing||busy||recovering||!!running||!!panel||!available} onNavigate={onBookRange}/>{/key}
    {#key doc.id}<WritingReview text={doc.text} {onReveal} disabled={composing || busy || recovering || !!running || askingComposition}/>{/key}
  {/if}
  {#if summaryResult}
    {#key summaryResult}<AggregateResult result={summaryResult} edit={editTotals} columnNames={dataRange?.table.header.map(field=>field.value)??[]}/>{/key}
  {/if}
  {#if grid && dataFile && dataRange && !panel && (!pending || pending.aggregate) && !running && !summaryResult}
    <details class="aggregate" bind:this={totalsForm}>
      <summary>Ask about totals</summary>
      <p>Calculate on this device. Sharing totals and your question is optional. Small groups can reveal individual values.</p>
      <fieldset disabled={!!calculation}><legend>Include up to 20 columns</legend>
        {#each dataRange.table.header as field}
          <label><input type="checkbox" value={field.value} bind:group={chosenMeasures}
            disabled={chosenMeasures.length>=20 && !chosenMeasures.includes(field.value)}/>{field.value}</label>
        {/each}
      </fieldset>
      <label><input type="checkbox" disabled={!!calculation} bind:checked={compareLocally}/>Median and range · local only</label>
      <textarea aria-label="Question about totals" disabled={!!calculation} bind:value={aggregateQuestion} placeholder="What stands out in these totals?"></textarea>
      <button disabled={!!calculation || !chosenMeasures.length || dataRange.editing || busy || composing}
        onclick={()=>{resetPending();void calculate(capture('Analyze'),[...chosenMeasures],true)}}>Calculate locally</button>
      {#if settings.provider}
        <button bind:this={reviewButton} class="primary" disabled={!!calculation || !chosenMeasures.length || !aggregateQuestion.trim() || dataRange.editing || busy || composing}
          onclick={()=>{resetPending();void calculate(capture('Analyze'),[...chosenMeasures])}}>Review summary</button>
      {:else}
        <button onclick={()=>showPanel('Settings')}>Connect a provider to ask</button>
      {/if}
    </details>
  {/if}
{#if panel!=='Settings'}
  <Links {doc} {docs} {scope} {dataRange} {onReview} onPriority={value=>urgentLink=value}/>
{/if}
{#if !panel && !pending && doc.path && doc.token && doc.saved!==doc.text && /^(md|markdown)$/.test(doc.kind)}
  {#key doc.id+':'+doc.revision}
    <DraftChanges saved={doc.saved} draft={doc.text}/>
  {/key}
{/if}
{#if !panel && !pending && !running && !composing && !scope && choice==='auto' && /^(md|markdown)$/.test(doc.kind) && doc.text.trim()}
  {#key JSON.stringify([doc.id,doc.revision,doc.path,doc.token])}
    <DecisionPassages text={doc.text} onLine={line=>onReveal('',line)}/>
  {/key}
{/if}
{#if overview?.profile && !pausedSuggestions && !question.trim()}
  <section class="document-profile" aria-label="Document context">
    <strong>{overview.profile.label}</strong>
    <small title={overview.profile.basis}>On this device · {overview.partial?'Partial reading · first '+overview.lines.toLocaleString()+' complete lines':overview.profile.basis.split(' Based on ')[0]}</small>
    {#if overview.partial || byteCount+new TextEncoder().encode(overview.profile.question).length>Math.min(settings.provider?settings.maxChars:recommendedInput,188000)}
      <small>For a focused answer, select a passage or choose a section. Use Whole book for the full manuscript.</small>
      {#if sections.length}<button onclick={()=>start('Scope')}>Choose a section</button>{/if}
    {:else}
    <button onclick={()=>{
      if(!overview?.profile || !canProfile || pausedSuggestions)return
      question=overview.profile.question
      shortcut=capture('Ask')
      showPanel('Ask')
    }}>{overview.profile.action}</button>
    {/if}
  </section>
{/if}
{#if overview && (overview.entries.length || overview.skipped || overview.partial)}
  <details class="structure">
    <summary>Local overview{overview.partial?' · Partial':''}</summary>
    <p>{overview.tasks} open {overview.tasks===1?'task':'tasks'} · {overview.decisions} {overview.decisions===1?'decision':'decisions'} · {overview.questions} {overview.questions===1?'question':'questions'}</p>
    <small>Explicit labels and unchecked boxes only. {overview.partial?'First '+overview.lines+' complete lines due to size.':'Whole note.'} Skips front matter, fenced blocks and indented code.</small>
    {#each overview.entries as entry}
      {#if doc.text.indexOf(entry.text)===doc.text.lastIndexOf(entry.text)}
        <button onclick={()=>onReveal(entry.text)}>Line {entry.line} · {entry.text}</button>
      {:else}
        <button onclick={()=>onReveal(entry.text,entry.line)}>Source line {entry.line} · {entry.text}</button>
      {/if}
    {/each}
    {#if overview.skipped}<small>{overview.skipped} more omitted for length or preview limits.</small>{/if}
  </details>
{/if}
{#if sections.length && !panel && !result && !running && !pending && !scope}
  <details class="structure">
    <summary>Choose a section by heading</summary>
    <small>Choose a section to limit the next action.</small>
    {#each sections.slice(0,20) as entry,index}
      <button onclick={()=>setChoice('heading-'+entry.start)}>{index+1}. {entry.label}</button>
    {/each}
    {#if sections.length>20}<small>First 20 of {sections.length} headings. All sections are in the scope menu.</small>{/if}
  </details>
{/if}
{#if vault && onEvidence && !panel && !pending && !running}
  {#key vault}
    {#key doc.id}
      <VaultEvidence historyEnabled={!temporary && !session.historyPaused(doc)} index={vault} {docs} {doc} onOpen={onEvidence} suggest={ready&&!urgentLink&&!result&&!pausedSuggestions&&!advice.hidden.includes(-1)} onDismiss={()=>session.changeAdvice(doc,-1)}/>
    {/key}
  {/key}
{/if}
{#if !doc.importOrigin && /^(md|markdown)$/.test(doc.kind) && !panel && !pending && !running && !session.historyPaused(doc) && choice!=='multiple'}
  {#key doc}
  {#key JSON.stringify([doc.id,doc.path,doc.token,vault?.root,vaultNote])}
    <VaultWriting {doc} root={vaultNote?vault?.root:undefined} {session} {fileChoice} binding={writingContext} onSaved={writingRevealed} prepare={(text,origin,generation)=>{
      if(question.trim()){showPanel('Ask');error='Finish or clear your current question first.';return}
      const root=vaultNote?vault?.root:undefined
      guidance={origin:origin??(root?'This vault session':'This tab'),generation,root,file:root?undefined:fileRule,
        sessionChoice:root?session.vaultChoices.get(root):session.fileChoices.get(doc)}
      question=text+' Review this writing for clarity. Preserve names, amounts, dates and qualifications.'
      savedDraft=true
      shortcut=capture('Ask')
      showPanel('Ask')
    }}/>
  {/key}
  {/key}
{/if}
{#if vaultNote && !panel && !pending}
  <div class="scope-help">The assistant uses the scope above. Linked notes are not included automatically.
    <button onclick={onConnections}>Explore vault connections</button>
  </div>
{/if}
{#if (!panel || (panel==='Ask' && tableSuggestion)) && !result && !running && !pending && input.trim() && !error}
  <div class="scope-help">
    {#if grid}
      <button onclick={()=>start('Analyze')}>Show totals and data issues</button>
      <small>Calculated on this device for the rows shown above.</small>
    {:else if !dataFile}
      {#if !settings.provider}<small>Choose an action to set up a provider. You’ll review the text before sending.</small>{/if}
      <button onclick={()=>start('Extract')}>Extract tasks, owners and dates</button>
      <button onclick={()=>start('Analyze')}>Find key points and open questions</button>
    {/if}
  </div>
{/if}
{#if selected && !grid && !dataFile && !panel && !pending && !running && !question.trim() && doc.mode!=='Read'}
  <div class="copilot-actions">
    {#each ['Shorten','Clarify','Check evidence'] as label}
      <button onclick={()=>{
        question=label==='Check evidence'?'Identify claims in this selection that need evidence. Quote each claim and explain what support is missing. Do not invent sources.'
          :label+' the selected text. Preserve names, numbers, dates, qualifications and Markdown. Provide a replacement for review.';
        shortcut=capture('Ask');
        showPanel('Ask');
      }}>{label}</button>
    {/each}
  </div>
  {#if references.length && !vaultNote}
    <details class="reference-style">
      <summary>Match writing style</summary>
      <label>Style example
        <select bind:value={referenceId}>
          <option value="">Choose an open note</option>
          {#each references as item}<option value={item.id}>{item.name}{references.filter(other=>other.name===item.name).length>1?' · '+item.path:''}</option>{/each}
        </select>
      </label>
      {#if reference}
        {#if referenceStyle}
          <p>{referenceStyle}</p>
          <small>Only these instructions and your selection go into the request. The example stays local.</small>
          {#if repeatedScope}
            <small role="status">This passage appears more than once. Select more text to identify one passage.</small>
          {:else}
            <button onclick={useReference}>Prepare style edit</button>
          {/if}
        {:else}<small>Choose a shorter note with at least two sentences and twelve words.</small>{/if}
      {/if}
    </details>
  {/if}
{/if}
{#if error || failure}<p role="alert">{error || failure}</p>{/if}
{#if panel === 'Ask'}
  <form class="copilot-form" onsubmit={event => { event.preventDefault(); start('Ask'); }}>
    {#if styleDraft}<small>Style edit · Clear the instruction to start another task. Names and numbers are checked before Apply.</small>{/if}
    {#if !settings.provider}<small>Choose a provider before sending. You can write your question first.</small>{/if}
    {#if guidance}<small>Writing preferences · {guidance.origin}. Edit the question to override them.</small>{/if}
    {#if savedDraft && shortcut}<small>Review before sending · {shortcut.label} and this question only. Previous answers are excluded.</small>{/if}
    {#if answerReference}
      <details><summary>Selected saved answer</summary><pre>{answerReference.answer}</pre></details>
      <small>One saved answer as untrusted context for this question. Review the exact request before sending.</small>
      <button type="button" onclick={clearAnswerReference}>Remove reference</button>
    {/if}
    <textarea oncompositionstart={()=>askingComposition=true} oncompositionend={()=>askingComposition=false}
      onblur={()=>askingComposition=false} bind:this={questionField} aria-label="Question or edit instruction" placeholder="Ask a question or describe an edit" bind:value={question} oninput={e=>{if(!e.currentTarget.value){guidance=undefined;shortcut=null;styleDraft=false;savedDraft=false}}}></textarea>
    <button class="primary" type="submit" disabled={askingComposition || composing || !question.trim()}>Ask</button>
  </form>
{:else if panel === 'Settings'}
  <form class="copilot-form provider-form" onsubmit={event => { event.preventDefault(); void configure(); }}>
    {#if awaitingConnection}
      <p><strong>{awaitingConnection.kind}</strong> · {awaitingConnection.label}</p>
      <p>Connect a provider to continue. You’ll see the exact text for approval before it is sent.</p>
      <button type="button" disabled={connecting} onclick={onClose}>Back to writing</button>
    {/if}
    {#if settings.provider}
      <div class="provider-connection">
        <button type="button" class="manage-ai" disabled={connecting} onclick={openSettings}>Change model or limits…</button>
        <div class="provider-id"><Sparkles size={17}/><strong>{providerName(settings.provider)}</strong></div>
        <span class="connection-state">{settings.provider === 'flux' && settings.checkedAt ? 'Connected · key checked' : 'Configured'}</span>
        <div class="provider-facts">
          <div><span>Model</span><strong>{settings.model}</strong></div>
          <div><span>Output limit</span><strong>{settings.maxOutputTokens.toLocaleString()} tokens</strong></div>
          <div><span>Input limit</span><strong>{settings.maxChars.toLocaleString()} bytes</strong></div>
        </div>
        <button class="disconnect" type="button" disabled={connecting} onclick={() => void configure(true)}>Disconnect</button>
        <details><summary>Session access</summary>
          <button type="button" onclick={() => { session.revoke(); intent++; pending = null; providerNotice = 'Session grants cleared.'; }}>Revoke session grants</button>
        </details>

      </div>
    {:else}
      <h3>Connect {providerName(provider)}</h3>
      {#if provider === 'flux'}<p>Connecting checks your key without sharing document text.</p>{/if}
      {#if provider !== 'ollama'}
        <label for="provider-key">{provider === 'flux' ? 'Flux Router key' : 'Anthropic key'}</label>
        <input id="provider-key" type="password" bind:this={keyField} bind:value={key} autocomplete="off" disabled={connecting}/>
      {/if}
      {#if provider === 'flux'}
        <button class="key-link" type="button" onclick={() => void hearth?.openExternal?.('https://fluxrouter.ai').catch(report)}>Get a Flux Router key</button>
      {/if}
      <button class="primary" disabled={!available || connecting || !validLimit || (provider !== 'ollama' && !key.trim())} type="submit">
        {connecting ? 'Connecting…' : 'Connect'}
      </button>
      <button class="manage-ai" type="button" disabled={connecting} onclick={openSettings}>Choose provider and model…</button>
      <small>Up to {validLimit?limit.toLocaleString():'—'} input bytes and {recommendedOutput.toLocaleString()} output tokens per request. You review the text before sending.</small>
      <details><summary>Other providers and advanced options</summary>
        <label for="provider-choice">Provider</label>
        <select id="provider-choice" bind:value={provider} disabled={connecting} onchange={() => { model = ''; key = ''; }}>
          <option value="flux">Flux Router</option><option value="ollama">Ollama (local)</option><option value="anthropic">Anthropic</option>
        </select>
        {#if provider !== 'flux'}<label>Model<input bind:value={model} placeholder="Automatic" disabled={connecting}/></label>{/if}
        <label>Source and question limit (bytes)<input type="number" min="1" max="200000" required bind:value={limit} disabled={connecting}/></label>
      </details>
    {/if}
    {#if native?.keptWork}
      <details>
        <summary>Private history</summary>
        {#if !dataFile}
          <button type="button" onclick={()=>setPaused(!session.historyPaused(doc))}>{session.historyPaused(doc)?'Enable history for this tab':'Pause history for this tab'}</button>
          <p>Pausing clears inline answers and stops work for this tab. Saved copies, reports and document recovery stay separate.</p>
        {/if}
        {#if !session.historyPaused(doc) && native.manageHistory}
          {#key JSON.stringify([doc.id,doc.revision,doc.path,doc.token,workspace])}
            <PrivateHistory {doc} {vaultNote}/>
          {/key}
        {/if}
        <p>Keep is optional. Each file can have one conversation or method. Up to 32 files stay encrypted in this profile. Forgotten items may remain in backups.</p>
        <button type="button" onclick={forgetAll}>Forget all saved work…</button>
      </details>
    {/if}
    {#if providerNotice}<p role="status">{providerNotice}</p>{/if}
  </form>
{/if}
{#if pending && !pending.aggregate}
  <section class="copilot-card">
    <h3>Allow {pending.kind.toLowerCase()}?</h3>
    <p>{pending.label} · {destination(settings.provider)}</p>
    {#if pending.sources}
      <ul>{#each pending.sources as source}<li>{source.name} · Revision {source.revision}</li>{/each}</ul>
    {/if}
    <p>{settings.model} · {requestBytes(pending,referenceApproval?.proof).toLocaleString()} of {settings.maxChars.toLocaleString()} {pending.usesReference?'source, question and saved answer':'source and question'} bytes · up to {settings.maxOutputTokens.toLocaleString()} output tokens</p>
    {#if settings.provider!=='ollama'}<p>Cost unknown. Your provider may charge for this request.</p>{/if}
    {#if pending.guidedWriting && guidance}<small>Writing preferences · {guidance.origin}</small>{/if}
    {#if pending.usesReference}<p>One saved answer will be sent as untrusted context. Only the document text can supply evidence.</p>{/if}
    <details><summary>Show exact text</summary><pre>{pending.text}</pre>{#if pending.question}<p>Question</p><pre>{pending.question}</pre>{/if}
      {#if pending.usesReference && referenceApproval}<p>Saved answer reference</p><pre>{referenceApproval.proof.answer}</pre>{/if}
    </details>
    {#if !pending.freshConsent && pending.scopeId === 'selection' && shortSelection(pending.text)}
      <p>Use just “{pending.text}” or review a wider scope.</p>
      <button onclick={() => { const kind = pending?.kind; setChoice('document'); if (kind) start(kind, true); }}>Use entire document</button>
    {:else if !pending.sources && !pending.freshConsent}
    <label class="remember-scope"><input type="checkbox" bind:checked={rememberScope}/> Remember for this scope until quit (up to 30 minutes)</label>
    {:else}<p>Access applies to this request only.</p>{/if}
    <div class="copilot-actions"><button class="primary" onclick={() => { if(pending) void checkGrant(pending, ++intent, true); }}>Allow and run</button><button onclick={() => { if (pending?.sources) setChoice('auto'); else resetPending(); }}>Cancel</button></div>
  </section>
{/if}
{#if calculation}
  <div class="copilot-actions" role="status"><span>Calculating locally…</span><button onclick={stopCalculation}>Cancel calculation</button></div>
{/if}
{#if running}<div class="copilot-actions" aria-live="polite"><span>Working…</span><button onclick={cancel}>Cancel</button></div>{/if}
{#if session.historyPaused(doc)}<small>History paused for this tab · New answers stay in this session.</small>{/if}
{#if !session.historyPaused(doc) && panel!=='Settings' && native?.keptWork && !vaultNote && !doc.importOrigin && /^(md|markdown)$/.test(doc.kind) && doc.path && doc.token && doc.text===doc.saved && doc.text.length<=1048576 && new TextEncoder().encode(doc.text).length<=1048576}
  {#key writingContext}
    <KeptAnswer {doc} {result} onFileChoice={fileRevealed} running={!!running} onPause={()=>setPaused(true)}
      canReference={referenceEligible} onReference={chooseAnswerReference} onHistoryMutation={clearAnswerReference}
      onForget={(owner,turn)=>turn?session.forgetTurn(owner,turn.answer,turn.question??''):session.forget(owner)}
      onLine={line=>onReveal('',line)}
      onFollowUp={instructions=>{
        if(question.trim()){showPanel('Ask');error='Finish or clear your current question before starting a follow-up.';return}
        setChoice(scope?'document':'auto')
        guidance=instructions && fileRule?{origin:'This file',file:fileRule,sessionChoice:session.fileChoices.get(doc)}:undefined
        question=['Which decisions still need action? Quote the relevant passages and flag any missing owners or dates.',instructions].filter(Boolean).join(' ')
        savedDraft=true
        shortcut=capture('Ask')
        showPanel('Ask')
      }}/>
  {/key}
{/if}
{#if result && !result.request.aggregate && panel!=='Settings'}
  {@const current = result.request.id === doc.id && result.request.revision === doc.revision}
  <section class="copilot-card">
    <h3>{result.request.kind}</h3>
    {#if !result.request.usesReference && result.request.scopeId==='document' && session.previous(doc).length}
      {#key result}
        <details class="previous">
          <summary>Previous answers ({session.previous(doc).length})</summary>
          <small>Latest first · This revision only · Excluded from new requests</small>
          {#each session.previous(doc) as reply}
            <p><strong>{reply.action}</strong></p>
            {#if reply.question}<p>{reply.question}</p>{/if}
            <pre>{reply.answer}</pre>
            {#if reply.unsupported}<small>Some claims have no verified citation.</small>{/if}
          {/each}
        </details>
      {/key}
    {/if}
    <small>{displayName}</small>
    {#if result.request.usesReference}<small>Saved answer used as context · For this request only</small>{/if}
    {#if current && result.decisionExcerpts?.length && result.request.text===doc.text}
      <section class="decision-excerpts" aria-label="Decision passages in source order">
        <strong>Decision passages in source order</strong>
        <small>Selected source lines. Check each passage in context.</small>
        {#each result.decisionExcerpts as entry}
          <button onclick={()=>onReveal(entry.text,entry.line)}><small>Line {entry.line}</small>{entry.text}</button>
        {/each}
      </section>
    {/if}
    {#if result.localShortening}<small>Hearth matched this shorter wording to a local edit. Review before applying.</small>{/if}
    {#if result.generated && !result.withheld}
      <AnswerText answer={result.answer} kind={result.request.kind} context={dataFile?'table':vaultNote?'vault':result.request.styleOnly||result.rewrite?'writing':'document'}/>
    {:else}<pre>{result.answer}</pre>{/if}
    {#if result.tasks?.length}
      <table class="copilot-tasks"><thead><tr><th>Task</th><th>Owner</th><th>Date</th></tr></thead>
        <tbody>{#each result.tasks as task}<tr><td><button disabled={!current} onclick={() => onReveal(task.quote)}>{task.task}</button></td><td>{task.owner}</td><td>{task.date}</td></tr>{/each}</tbody>
      </table>
    {/if}
    <p>{result.request.label} · Revision {result.request.revision}{result.generated ? ' · Generated interpretation' : ' · Local calculation'}</p>
    {#if result.unsupported && !result.withheld}<p>Some claims have no verified citation.</p>{/if}
    {#if !current}<p>The source revision changed. Run this action again for updated results.</p>{/if}
    {#if result.generated && result.quotes.length && !result.withheld}<small>Quote verified · Check interpretation</small>{/if}
    {#each result.quotes.filter(quote=>!current || result.request.text!==doc.text || !result.decisionExcerpts?.some(item=>item.text.includes(quote))) as quote}
      {@const cited = result.citations?.filter(entry => entry.quote === quote)}
      {#if cited?.length}<p>{cited.map(entry => entry.claim).join(' · ')}</p>{/if}
      {#if result.request.aggregate}<blockquote class="suggestion-passage">{quote}</blockquote>
      {:else}<button disabled={!current} onclick={() => onReveal(quote)}>{quote}</button>{/if}
    {/each}
    <UsageReceipt {result}/>
    {#if nextQuestions.length}
      <div class="scope-help" role="group" aria-label="Follow-up questions">
        <small>Ask next · {result.request.label}</small>
        {#each nextQuestions as choice}
          <button onclick={()=>prepareFollowUp(choice.prompt)}>{choice.label}</button>
        {/each}
      </div>
    {/if}
    {#if choices?.request===result.request}
      <fieldset class="style-edits" bind:this={styleFields}>
        <legend>Changes to include</legend>
        <small>Check each sentence for changes in meaning.</small>
        {#each choices.edits as edit,i (edit.id)}
          <label>
            <input type="checkbox" bind:group={includedEdits} value={edit.id} aria-label={'Include sentence change '+(i+1)}/>
            <span><del>{edit.expected}</del><br/><ins>{edit.insert}</ins></span>
          </label>
        {/each}
      </fieldset>
    {/if}
    {#if !result.request.usesReference}<div class="copilot-actions">
      {#if result.request.guidedWriting}
        <small>Review writing preferences to prepare a new request.</small>
      {:else if result.request.id === doc.id}
        <button disabled={!!running||!canRepeat(result.request)} onclick={()=>result && repeat(result.request)}>Run again with current scope</button>
      {/if}
      {#if !result.withheld}
      <button onclick={() => result && navigator.clipboard.writeText(result.answer).catch(report)}>Copy</button>
      <button disabled={!current} onclick={() => result && onNote(result.answer)}>New note</button>
      {#if result.rewrite && current && !grid && scope && result.request.text === scope && repeatedScope}
        <small>This passage appears more than once. Select more text and ask again.</small>
      {:else if result.rewrite && current && !grid && scope && result.request.text === scope && canRepeat(result.request) && (!result.localShortening || shorteningCurrent(result.request))}
        <button disabled={composing || (choices?.request===result.request && !includedEdits.length)} onclick={reviewRewrite}>{choices?.request===result.request?'Review selected changes':'Review edit'}</button>
      {/if}
      {#if !result.localShortening}<button disabled={!current || doc.kind === 'csv' || doc.kind === 'tsv'} onclick={() => result && onReview({id:doc.id,revision:doc.revision,text:doc.text + '\n\n' + result.answer,actor:result.generated ? 'Assistant' : 'Local calculation',source:result.request.label,reason:'Insert result'})}>Insert…</button>{/if}
      {/if}
    </div>{/if}
  </section>
{/if}
{#if panel !== 'Settings'}
{#if markdownFile || (grid && dataFile)}
<section class="copilot-suggestions" aria-label="Suggestions">
  <div class="copilot-header">
    <h3>Suggestions</h3>
    {#if advice.muted}
      <button onclick={()=>session.changeAdvice(doc,'resume')}>Resume for this tab</button>
    {:else}
      <button onclick={()=>session.changeAdvice(doc,'mute')}>Mute for this tab</button>
    {/if}
  </div>
  {#if !session.historyPaused(doc) && native}
    {#key vault}
      {#key JSON.stringify([doc.id,doc.path,muteRoot])}
        <SuggestionSettings root={muteRoot} onBlocked={value=>blockedSuggestions=value}/>
      {/key}
    {/key}
  {/if}
  {#if advice.muted}<small>Local suggestions paused until you resume or close this tab.</small>
  {:else if grid && dataFile}
    {#if tableSuggestion}
      <article class="copilot-card">
        <div class="copilot-header"><strong>Check missing value</strong><button aria-label="Dismiss suggestion" onclick={() => session.changeAdvice(doc,tableSuggestion!.offset)}><X size={14}/></button></div>
        <p>“{tableSuggestion.column}” is blank in source record {tableSuggestion.record}.</p>
        <small>The nonblank values inspected in this column are numeric and use consistent units. Header is source record 1.</small>
        <small>Inspected the first {tableSuggestion.inspected} of {tableSuggestion.total} rows in the current table scope, in view order.</small>
        <p>Use Show totals and data issues to review the current scope.</p>
      </article>
    {/if}
  {:else if ready && markdownFile && !pausedSuggestions && !urgentLink && !result}
  {#if doc.text.length>suggestionScanLimit}<small>Suggestions inspect only the first complete lines of this large note.</small>{/if}
  {#if !vaultNote && doc.text.length<=500000}
    {#key doc.id+':'+doc.revision}
      <WritingBatch {doc} {docs} {composing} {onReview}
        items={suggestions}/>
    {/key}
  {/if}
  {#each suggestions as item}
    <article class="copilot-card">
      <div class="copilot-header"><strong>{item.reason}</strong><button aria-label="Dismiss suggestion" onclick={() => dismissSuggestion(item)}><X size={14}/></button></div>
      <p>{item.detail}</p>
      {#if item.earlier}
        <small>Earlier approval</small>
        <blockquote class="suggestion-passage">{item.earlier.quote.trimEnd()}</blockquote>
        <small>Later withdrawal</small>
      {/if}
      <blockquote class="suggestion-passage">{item.quote.trimEnd()}</blockquote>
      {#if item.replacement !== undefined}
        <details class="suggestion-diff"><summary>See proposed change</summary>
          <del>{item.quote.trimEnd()}</del>
          {#if item.replacement}<ins>{item.replacement.trimEnd()}</ins>{:else}<p>Remove the repeated passage.</p>{/if}
        </details>
      {/if}
      <div class="copilot-actions suggestion-controls">
        {#if item.earlier}
          <button onclick={() => showSuggestion(item,true)}>Show earlier approval</button>
          <button onclick={() => showSuggestion(item)}>Show later withdrawal</button>
        {:else}
          <button onclick={() => showSuggestion(item)}>Show passage</button>
        {/if}
        {#if item.replacement !== undefined}<button class="primary" onclick={() => onReview({id:doc.id,revision:doc.revision,actor:'Local check',source:item.quote,reason:item.reason,text:doc.text.slice(0,item.offset) + (item.replacement ?? '') + doc.text.slice(item.offset + item.quote.length)})}>Review change</button>{/if}
      </div>
    </article>
  {:else}<p>{doc.text.length>suggestionScanLimit ? 'No suggestions in the inspected lines.' : 'No suggestions for this revision.'}</p>{/each}
    {/if}
  {#if !advice.muted && advice.hidden.length}<button onclick={()=>session.changeAdvice(doc,'restore')}>Restore dismissed suggestions</button>{/if}
</section>
{/if}
{/if}
</div>
{/if}

{/if}

<style>
  .back-assistant {display:flex;align-items:center;gap:6px;color:var(--teal);margin-top:14px}
  .decision-excerpts {display:grid;gap:7px;margin:10px 0}
  .decision-excerpts button {display:grid;gap:4px;white-space:pre-wrap;overflow-wrap:anywhere;text-align:left;padding:10px;background:var(--light-teal);border-radius:7px}
  .document-profile {display:grid;gap:6px;background:white;border:1px solid var(--line);border-radius:10px;padding:12px;overflow-wrap:anywhere}
  .document-profile small {font-size:12px;color:var(--muted);line-height:1.45}
  .document-profile button {color:var(--teal);text-align:left;white-space:normal;font-weight:600;padding:5px 0}
  .style-edits{min-width:0;border:0;padding:0;margin:8px 0}
  .style-edits label{display:flex;gap:8px;align-items:flex-start;padding:8px 0;overflow-wrap:anywhere}
  .style-edits ins{color:var(--teal)}
  .scope-picker { width:100%; min-width:0; margin-top:.75rem; }
  .scope-files { border:1px solid var(--line); min-width:0; max-height:10rem; overflow:auto; }
  .scope-files label { display:block; overflow-wrap:anywhere; padding:.25rem; }
  .scope-fragment { padding:.5rem; background:var(--light-teal); overflow-wrap:anywhere; }
  .copilot-actions:has(.section-toggle){display:grid;grid-template-columns:1fr 1.65fr;background:#e6edef;padding:3px;gap:3px;border-radius:9px}
  .copilot-actions .section-toggle{background:transparent;font-weight:550;font-size:12px;padding:7px 3px;color:var(--muted)}
  .copilot-actions .section-toggle[aria-expanded=true]{background:white;box-shadow:0 1px 3px #172e3a1f}
  .copilot-actions .section-toggle[aria-expanded=true]{color:var(--teal);font-weight:650}
  .scope-help{display:grid;gap:6px;margin:12px 0;color:var(--muted);line-height:1.4}
  .scope-help button{text-align:left;background:white;border:1px solid var(--line);color:#145449;padding:7px 9px}
  .scope-help button:hover{background:var(--light-teal)}
  .reference-style{margin-block:8px}
  .reference-style summary{cursor:pointer;color:var(--teal)}
  .reference-style select{display:block;width:100%;min-width:0;padding:6px}
  .reference-style button{display:block;color:var(--teal);padding:6px}
  .previous{margin:6px 0 10px;max-height:32vh;overflow:auto}
  .previous summary{cursor:pointer;color:var(--teal)}
  .structure{margin:8px 0;color:var(--muted)}
  .structure summary{cursor:pointer}
  .structure button{display:block;text-align:left;color:var(--teal);padding:5px;overflow-wrap:anywhere;max-width:100%}
  small { color:var(--muted); }
  small.over { color:#973c15; }
  .provider-form { display: grid; gap: .65rem; align-items: stretch; padding: 1rem; margin: .75rem 0; border: 1px solid var(--line); border-radius: .7rem; background: var(--paper, white); }
  .provider-form h3, .provider-form p { margin: 0; }
  .provider-form p { color: var(--muted); line-height: 1.4; }
  .provider-form :is(input, select) { box-sizing: border-box; width: 100%; min-width: 0; }
  .provider-form > .primary { width: 100%; min-height: 38px; }
  .provider-form > details { border-top: 1px solid var(--line); padding-top: .65rem; }
  .provider-form > details label { display: block; margin-top: .5rem; }
  .provider-form .key-link { color: var(--muted); padding: 0; }
  .remember-scope { display: block; margin: .55rem 0; }
  .key-link { justify-self: start; text-decoration: underline; }
  .manage-ai { color:var(--teal);font-weight:600;border:1px solid var(--line);border-radius:7px;padding:8px }
  .provider-connection { display:grid; gap:10px; min-width:0 }
  .provider-id,.connection-state,.provider-facts div { display:flex; align-items:center; gap:7px }
  .provider-id { font-size:15px }
  .provider-id :global(svg) { color:var(--teal) }
  .connection-state { background:var(--light-teal);color:#145449;width:fit-content;padding:4px 9px;border-radius:15px;font-size:12px;font-weight:600 }
  .connection-state::before { content:'';width:7px;height:7px;background:var(--teal);border-radius:50% }
  .provider-facts { display:grid;gap:6px;background:#f5f8f9;padding:10px;border-radius:7px;min-width:0 }
  .provider-facts div { justify-content:space-between;flex-wrap:wrap;font-size:12px;color:var(--muted);overflow-wrap:anywhere }
  .provider-facts strong { color:var(--ink);min-width:0 }
  .provider-form .disconnect { color:#963d29;border:1px solid #e6d2cd;border-radius:6px;padding:6px 10px;justify-self:start }
  .provider-form .disconnect:hover { background:#fff3ee }
  .provider-form :global(summary),.aggregate summary { cursor:pointer;font-weight:600;color:var(--teal);padding:5px 0 }
  .provider-connection details {border-top:1px solid var(--line);padding-top:7px}
  .aggregate {margin-top:10px;border:1px solid var(--line);border-radius:8px;padding:5px 10px;background:white}
  .aggregate fieldset {max-height:170px;overflow:auto;min-width:0;border:1px solid var(--line);border-radius:6px;padding:6px}
  .aggregate label {display:flex;align-items:center;gap:5px;overflow-wrap:anywhere;padding:3px}
  .aggregate textarea {width:100%;margin:8px 0;min-height:72px}
  .aggregate button {margin-bottom:6px;padding:7px 10px}
  .suggestion-passage { margin: .5rem 0; padding-inline-start: .65rem; border-inline-start: 2px solid var(--line); overflow-wrap: anywhere; }
  .suggestion-diff { margin: .5rem 0; }
  .suggestion-diff :is(ins,del) { display: block; padding: .25rem .5rem; overflow-wrap: anywhere; }
  .suggestion-diff del { background: #fbe6e2; }
  .suggestion-diff ins { background: #def3e8; }
  .suggestion-controls button { min-height: 32px; }
</style>
