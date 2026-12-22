<script lang="ts">
  import {onDestroy} from 'svelte';
  import {bookBytes,type BookSource} from './book-plan';
  import {BookSynthesisSession, type SynthesisAPI,type SynthesisEvidence,type SynthesisPlan,type SynthesisProgress} from './book-synthesis';

  let {activeId,plan,session,provider,model,disabled,current,chapterLabel,chapterTitle,onNavigate}:{
    activeId:string;plan:SynthesisPlan;session:BookSynthesisSession;provider:string|null;model:string;disabled:boolean;
    current:()=>boolean;chapterLabel:(source:BookSource)=>string;chapterTitle:(source:BookSource)=>string;
    onNavigate?:(id:string,start:number,end:number)=>void;
  }=$props();
  const ai=(window as unknown as {hearth?:{ai?:SynthesisAPI}}).hearth?.ai;
  let progress=$state.raw<SynthesisProgress|null>(null);
  let reviewedTab=$state<string|null>(null);
  let inspecting=$state('');
  const preview=$derived(reviewedTab!==null && reviewedTab===activeId);
  $effect(()=>{
    if(reviewedTab!==null && reviewedTab!==activeId)reviewedTab=null;
    if(!preview)inspecting='';
  });
  let details=$state(false);
  let detailLimit=$state(8);
  let mergeLimit=$state(8);
  let mergesOpen=$state(false);
  let alive=true;
  let serial=0;
  const ready=$derived(!!ai?.bookBegin&&!!model&&!!provider&&(provider==='ollama'||(provider==='flux'&&model==='flux-auto')));
  const pending=$derived.by(()=>{progress;return session.preview(plan);});
  const blocked=$derived(provider==='flux'&&pending.length>50);
  const sources=$derived(plan.tasks.filter(task=>task.kind==='source'));
  const remainingSources=$derived(pending.filter(task=>task.kind==='source'));
  const remainingBytes=$derived(pending.reduce((total,task)=>total+(task.kind==='source'?task.sourceBytes:task.maxInputBytes),0));
  const coveredBytes=$derived(progress?.coverage.reduce((total,task)=>total+task.sourceBytes,0)??0);
  const sourceSummaries=$derived(progress?.summaries.filter(summary=>sources.some(task=>task.id===summary.id))??[]);
  const mergeSummaries=$derived(progress?.summaries.filter(summary=>summary.id!==plan.rootId&&plan.tasks.some(task=>task.id===summary.id&&task.kind==='merge'))??[]);
  const allEvidence=$derived(new Map(sourceSummaries.flatMap(summary=>summary.evidence.map(item=>[item.id,item] as const))));
  const number=(value:number)=>value.toLocaleString();
  const money=(value:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(value);
  $effect(()=>{
    plan;
    progress=session.status(plan);
  });
  $effect(()=>{
    if(disabled){session.cancel();reviewedTab=null;}
  });
  onDestroy(()=>{alive=false;serial++;session.cancel();});

  function openPreview(){
    if(!disabled&&current()&&ready&&!blocked&&!plan.problem&&pending.length)reviewedTab=activeId;
  }
  async function start(){
    if(!preview||disabled||!current()||!ready||blocked||plan.problem||!pending.length||!provider||!ai)return;
    reviewedTab=null;details=true;
    const run=++serial;
    const valid=()=>alive&&run===serial&&current()&&!disabled;
    const result=await session.run(plan,provider,model,ai,valid,true,value=>{if(valid())progress=value;});
    if(valid())progress=result;
  }
  function stageLabel(id:string){
    const range=sources.find(task=>task.id===id);
    if(!range)return id+' (combined summary)';
    const source=plan.book.sources.find(item=>item.id===range.sourceId)!;
    return id+' ('+chapterLabel(source)+' · '+range.label+')';
  }
  function navigate(evidence:SynthesisEvidence){
    if(current()&&!disabled)onNavigate?.(evidence.sourceId,evidence.start,evidence.end);
  }
</script>

<section class="synthesis" aria-label="AI book synthesis" data-testid="book-synthesis">
  <h4>AI book synthesis</h4>
  {#if !ready}
    <p class="notice">AI generation is unavailable. Connect a local Ollama model or Flux Auto to review a bounded batch.</p>
  {:else if plan.problem}
    <p class="notice">{plan.problem}</p>
  {:else}
    <p>Generate cited interpretations of each source range, then combine them in order. Inspect the original quotations to verify meaning.</p>
    {#if blocked}
      <p class="notice">Flux Auto permits at most 50 stages in one reviewed batch. Choose fewer chapters or a smaller manuscript.</p>
    {/if}
    {#if progress?.state==='running'}
      <button data-testid="synthesis-stop" onclick={()=>session.cancel()}>Stop AI synthesis</button>
    {:else if pending.length}
      <button class="primary" data-testid="synthesis-review" onclick={openPreview} disabled={disabled||blocked||preview}>
        {progress?.stages||progress?.spent.length?'Review remaining stages':'Review AI batch'}
      </button>
    {/if}
    {#if preview}
      <div class="batch-preview" data-testid="synthesis-preview">
        <strong>Review and approve this batch</strong>
        <span>Destination: {provider==='ollama'?'Local Ollama':'Flux Router Auto'} · {model}</span>
        <span>{number(remainingSources.length)} source range{remainingSources.length===1?'':'s'} · {number(pending.length-remainingSources.length)} synthesis stage{pending.length-remainingSources.length===1?'':'s'}</span>
        <span>Up to {number(pending.length)} model call{pending.length===1?'':'s'} · {number(remainingBytes)} bytes of source and derived inputs · {number(pending.length*plan.book.outputTokens)} output tokens</span>
        <span>Per stage: {number(plan.book.inputBytes)} configured input bytes · {number(plan.book.outputTokens)} output tokens</span>
        <span>Transport allowance: {number(plan.transportInputBytes)} nested JSON input bytes after framing and reserved output. Escaped content may require smaller ranges.</span>
        {#if provider==='flux'}
          <strong>Maximum reservation: {money(pending.length)} USD ({money(1)} per stage)</strong>
          <span>Current bounded pricing is checked before sending. Actual charges may be lower.</span>
        {:else}
          <span>Local inference on this device. No cloud model calls.</span>
        {/if}
        <span>The source ranges and subsequent cited summaries may be sent to the displayed destination. Only the selected manuscript and chapters are included.</span>
        <details>
          <summary>Included source ranges</summary>
          <div class="manifest">
            {#each remainingSources as task (task.id)}
              {@const source=plan.book.sources.find(item=>item.id===task.sourceId)!}
              <article>
                <strong title={chapterTitle(source)}>{chapterLabel(source)} · {task.label}</strong>
                <small>Revision {source.revision} · offsets {number(task.start)}–{number(task.end)} · {number(task.sourceBytes)} bytes</small>
                <button aria-expanded={inspecting===task.id} onclick={()=>inspecting=inspecting===task.id?'':task.id}>
                  {inspecting===task.id?'Hide exact text':'Show exact text'}
                </button>
                {#if inspecting===task.id}<pre>{source.text.slice(task.start,task.end)}</pre>{/if}
              </article>
            {/each}
          </div>
        </details>
        <span>Stopping preserves checked stages for this session. An interrupted or rejected stage may have been charged and is skipped in later batches.</span>
        <button class="primary" data-testid="synthesis-approve" onclick={start} {disabled}>Approve and run AI batch</button>
        <button onclick={()=>reviewedTab=null}>Cancel review</button>
      </div>
    {/if}
    {#if progress&&progress.state!=='ready'}
      <div class="progress" data-testid="synthesis-progress" role="status">
        <strong>{progress.state==='running'?'Generating cited summaries':progress.state==='complete'?'Complete AI synthesis':progress.state==='stopped'?'Stopped · partial synthesis':'Incomplete AI synthesis'}</strong>
        <span>{number(progress.stages)} of {number(plan.tasks.length)} stages checked</span>
        <span>{number(progress.coverage.length)} of {number(sources.length)} source ranges checked · {number(coveredBytes)} of {number(plan.book.sourceBytes)} bytes</span>
        {#each plan.book.sources as source (source.id)}
          {@const checked=progress.coverage.filter(task=>task.sourceId===source.id).reduce((sum,task)=>sum+task.sourceBytes,0)}
          <span title={chapterTitle(source)}>{chapterLabel(source)} · {number(checked)} of {number(bookBytes(source.text))} bytes</span>
        {/each}
        {#if progress.spent.length}<span class="notice">Unconfirmed stages: {progress.spent.map(stageLabel).join(', ')}. These stages will not be resent in this review.</span>{/if}
        {#if progress.issue}<span class="notice">{progress.issue}</span>{/if}
        {#if progress.state!=='running'&&progress.state!=='complete'&&!pending.length}<span>Remaining synthesis requires missing evidence. Review the available original passage summaries below.</span>{/if}
      </div>
      {#if progress.answer}
        <div class="answer" data-testid="synthesis-answer">
          <strong>Whole-book interpretation</strong>
          {#each progress.answer.claims as claim}
            <article>
              <p>{claim.text}</p>
              {#each claim.citations as id}
                {@const evidence=allEvidence.get(id)!}
                {@const source=plan.book.sources.find(item=>item.id===evidence.sourceId)!}
                <blockquote title={chapterTitle(source)}>{evidence.quote}</blockquote>
                {#if onNavigate}<button onclick={()=>navigate(evidence)} {disabled} title={chapterTitle(source)}>{chapterLabel(source)} · Open original</button>{/if}
              {/each}
            </article>
          {/each}
        </div>
      {/if}
      {#if sourceSummaries.length}
        <button class="toggle" aria-expanded={details} onclick={()=>details=!details}>{details?'Hide':'Review'} {number(sourceSummaries.length)} source-range interpretations</button>
        {#if details}
          <div class="source-summaries" data-testid="synthesis-source-summaries">
            {#each sourceSummaries.slice(0,detailLimit) as summary (summary.id)}
              {@const range=sources.find(task=>task.id===summary.id)!}
              {@const source=plan.book.sources.find(item=>item.id===range.sourceId)!}
              <article>
                <strong title={chapterTitle(source)}>{chapterLabel(source)} · {range.label}</strong>
                {#each summary.claims as claim}
                  <p>{claim.text}</p>
                  {#each claim.citations as id}
                    {@const evidence=allEvidence.get(id)!}
                    <blockquote>{evidence.quote}</blockquote>
                    <small>Revision {evidence.revision} · offsets {number(evidence.start)}–{number(evidence.end)}</small>
                    {#if onNavigate}<button onclick={()=>navigate(evidence)} {disabled}>Open original</button>{/if}
                  {/each}
                {/each}
              </article>
            {/each}
            {#if sourceSummaries.length>detailLimit}<button onclick={()=>detailLimit+=8}>More source-range interpretations</button>{/if}
          </div>
        {/if}
      {/if}
      {#if mergeSummaries.length}
        <button class="toggle" aria-expanded={mergesOpen} onclick={()=>mergesOpen=!mergesOpen}>{mergesOpen?'Hide':'Review'} {number(mergeSummaries.length)} intermediate synthesis stages</button>
        {#if mergesOpen}
          <div class="source-summaries" data-testid="synthesis-merge-summaries">
            {#each mergeSummaries.slice(0,mergeLimit) as summary (summary.id)}
              <article>
                <strong>Synthesis stage {summary.id}</strong>
                {#each summary.claims as claim}
                  <p>{claim.text}</p>
                  {#each claim.citations as id}
                    {@const evidence=allEvidence.get(id)!}
                    {@const source=plan.book.sources.find(item=>item.id===evidence.sourceId)!}
                    <blockquote>{evidence.quote}</blockquote>
                    {#if onNavigate}<button onclick={()=>navigate(evidence)} {disabled} title={chapterTitle(source)}>{chapterLabel(source)} · Open original</button>{/if}
                  {/each}
                {/each}
              </article>
            {/each}
            {#if mergeSummaries.length>mergeLimit}<button onclick={()=>mergeLimit+=8}>More synthesis stages</button>{/if}
          </div>
        {/if}
      {/if}
    {/if}
  {/if}
</section>

<style>
  .synthesis {display:grid;gap:8px;border:1px solid var(--line);border-radius:6px;padding:8px;min-width:0;overflow-wrap:anywhere}
  h4 {font-size:14px;margin:0}
  p {font-size:12px;line-height:1.4;margin:0;color:var(--muted)}
  button {min-height:32px;white-space:normal;overflow-wrap:anywhere}
  .primary {background:var(--teal);color:white;font-weight:600;padding:5px 10px}
  .primary:disabled {opacity:.5}
  .notice {color:#80511c;font-size:12px}
  .batch-preview,.progress,.answer {display:grid;gap:6px;font-size:12px;background:var(--light-teal);border-radius:5px;padding:8px;min-width:0}
  .manifest,.source-summaries {display:grid;gap:6px;max-height:380px;overflow:auto;min-width:0}
  .manifest pre {margin:0;white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;font:inherit}
  article {background:white;padding:7px;border:1px solid var(--line);border-radius:5px;display:grid;gap:5px;font-size:12px;min-width:0}
  article p {color:var(--ink)}
  article button,.toggle {color:var(--teal);text-align:left}
  blockquote {white-space:pre-wrap;margin:0;color:var(--ink);border-left:2px solid var(--teal);padding-left:6px}
  small {color:var(--muted);font-size:11px}
</style>
