<script lang="ts">
  import {BookOpen, ChevronDown, ChevronUp, X} from '@lucide/svelte';
  import {onMount,untrack} from 'svelte';
  import {native,type Doc} from '../shell-types';
  import {bookBytes,planBook,matchesBookPlan,type BookPlan,type BookSource,type BookSourceTask} from './book-plan';
  import {BookSession,type BookProgress,type BookCitation} from './book-session';
  import {readLocalBookStage} from './book-excerpts';
  import BookSynthesis from './BookSynthesis.svelte';
  import {BookSynthesisSession,planSynthesis} from './book-synthesis';

  let {doc,docs,maxChars,maxOutputTokens,generation,provider=null,model='',disabled,onNavigate}:{
    doc:Doc;docs:Doc[];maxChars:number;maxOutputTokens:number;generation:string;disabled:boolean;
    provider?:string|null;model?:string;
    onNavigate?:(id:string,start:number,end:number)=>void;
  }=$props();
  let anchorId=$state('');
  let ordered=$state<string[]>([]);
  let multiple=$state(false);
  let review=$state.raw<BookPlan|null>(null);
  let rangeId=$state('');
  let rangesOpen=$state(false);
  let staleNotice=$state(false);
  let digest=$state.raw<BookProgress|null>(null);
  let excerptsOpen=$state(false);
  let excerptLimit=$state(12);
  let runSerial=0;
  const session=new BookSession();
  const synthesisSession=new BookSynthesisSession();
  const markdown=(item:Doc)=>/^(md|markdown)$/.test(item.kind);
  const available=$derived(docs.filter(markdown));
  const opened=$derived(!!anchorId && available.some(item=>item.id===anchorId) &&
    (anchorId===doc.id || ordered.includes(doc.id)));
  const duplicateNames=$derived(new Set(available.filter(item=>
    available.some(other=>other.id!==item.id&&other.name===item.name)).map(item=>item.name)));
  const included=$derived(ordered.flatMap(id=>{
    const match=available.find(item=>item.id===id);
    return match?[match]:[];
  }));
  const excluded=$derived(available.filter(item=>!ordered.includes(item.id)));
  const instructions='Summarize the manuscript in order, preserving contradictions and original evidence.';
  const limits=$derived({owner:anchorId||doc.id,generation:generation||'unconfigured',instructions,
    inputBytes:maxChars,outputTokens:maxOutputTokens});
  const sources=$derived(included.map(({id,path,name,revision,text,token,linkIdentity,encoding,importOrigin})=>
    ({id,path,name,revision,text,token,linkIdentity,encoding,importOrigin})));
  const stale=$derived(review!==null && !matchesBookPlan(review,sources,limits));
  const synthesisPlan=$derived(review?planSynthesis(review):null);
  const ranges=$derived(review?.tasks.filter((task):task is BookSourceTask=>task.kind==='source')??[]);
  const merges=$derived(review?.tasks.filter(task=>task.kind==='merge').length??0);
  const chosen=$derived(ranges.find(task=>task.id===rangeId));
  const chosenSource=$derived(review?.sources.find(item=>item.id===chosen?.sourceId));
  const readByChapter=$derived(review?.sources.map(source=>({
    source,covered:digest?.coverage.filter(range=>range.sourceId===source.id).reduce((total,range)=>total+range.bytes,0)??0,
    total:bookBytes(source.text)
  }))??[]);

  function chapterLabel(item:Pick<BookSource,'id'|'name'|'path'>) {
    if(!duplicateNames.has(item.name))return item.name;
    const others=available.filter(other=>other.id!==item.id && other.name===item.name);
    const parts=item.path?.split(/[\\/]/)??[];
    for(let count=2;count<=parts.length;count++){
      const suffix=parts.slice(-count).join('/');
      if(others.every(other=>other.path?.split(/[\\/]/).slice(-count).join('/')!==suffix))return suffix;
    }
    return item.name+' ('+item.id+')';
  }
  function chapterTitle(item:Pick<BookSource,'id'|'name'|'path'>) {
    return item.path??item.name+' · '+item.id;
  }

  $effect(()=>{
    if(anchorId && (disabled||!opened))untrack(close);
  });
  $effect(()=>{
    // Track subsequent edits and identity changes even while the old
    // comparison is hidden and the user has yet to review a fresh plan.
    const currentSources=sources;
    const currentLimits=limits;
    if(stale || (staleNotice&&!review))untrack(()=>{
      session.invalidateForEdit(currentSources,currentLimits);
      synthesisSession.invalidateForEdit(currentSources,currentLimits);
      if(review){
        clearVisibleReview();
        staleNotice=true;
      }
    });
  });
  onMount(()=>{
    const stop=native?.onSuspend?.(close);
    const history=native?.onHistoryChanged?.(close);
    return ()=>{runSerial++;session.clear();synthesisSession.clear();stop?.();history?.()};
  });

  function open() {
    anchorId=doc.id;
    ordered=[doc.id];
    multiple=false;
    resetReview();
  }
  function close() {
    anchorId='';
    ordered=[];
    resetReview();
  }
  function resetReview() {
    session.clear();
    synthesisSession.clear();
    clearVisibleReview();
  }
  function clearVisibleReview() {
    runSerial++;
    digest=null;
    excerptsOpen=false;
    excerptLimit=12;
    review=null;
    rangeId='';
    rangesOpen=false;
    staleNotice=false;
  }
  function changeMode(value:boolean) {
    anchorId=doc.id;
    multiple=value;
    ordered=[doc.id];
    resetReview();
  }
  function toggle(id:string) {
    ordered=ordered.includes(id)?ordered.filter(item=>item!==id):[...ordered,id];
    resetReview();
  }
  function move(index:number,step:number) {
    const next=[...ordered];
    [next[index],next[index+step]]=[next[index+step],next[index]];
    ordered=next;
    resetReview();
  }
  function prepare() {
    if(disabled || !included.length || included.length!==ordered.length || (review&&!stale))return;
    if(stale||staleNotice){session.invalidateForEdit(sources,limits);synthesisSession.invalidateForEdit(sources,limits);}
    else {session.clear();synthesisSession.clear();}
    clearVisibleReview();
    review=planBook(sources,limits);
    if(review.problem){session.clear();synthesisSession.clear();}
  }
  async function runDigest() {
    const plan=review;
    if(!plan || plan.problem || disabled || stale || !opened)return;
    excerptsOpen=true;
    const restored=session.reopen(plan);
    if(restored?.state==='complete'){digest=restored;return}
    const serial=++runSerial;
    const current=()=>review===plan && !stale && !disabled && opened?plan:null;
    const result=await session.run(plan,current,(stage,signal)=>readLocalBookStage(plan,stage,signal),true,value=>{
      if(serial===runSerial&&current())digest=value;
    });
    if(serial===runSerial&&current())digest=result;
  }
  function navigateCitation(citation:BookCitation) {
    if(review && !stale && !disabled && opened)onNavigate?.(citation.sourceId,citation.start,citation.end);
  }
  function excerptRange(citation:BookCitation) {
    return ranges.find(range=>range.sourceId===citation.sourceId&&range.start<=citation.start&&range.end>=citation.end);
  }
  function navigate() {
    if(chosen && !stale && !disabled)onNavigate?.(chosen.sourceId,chosen.start,chosen.end);
  }
  const bytes=(value:number)=>value.toLocaleString()+' bytes';
</script>

{#if markdown(doc)}
  {#if !opened}
    <button class="book-action" data-testid="whole-book" onclick={open} {disabled}>
      <BookOpen size={15}/> Whole book
    </button>
  {:else}
    <section class="book-plan" aria-label="Whole book plan" data-testid="book-plan">
      <header>
        <h3>Whole book</h3>
        <button title="Close whole book" aria-label="Close whole book" onclick={close}><X size={16}/></button>
      </header>
      <p>Review a local plan for your manuscript. No AI request is sent.</p>
      <div class="scope-choice" aria-label="Manuscript scope">
        <button type="button" class:chosen={!multiple} aria-pressed={!multiple} onclick={()=>changeMode(false)} {disabled}>Current manuscript</button>
        <button type="button" class:chosen={multiple} aria-pressed={multiple} onclick={()=>changeMode(true)} {disabled}>Choose open chapters</button>
      </div>
      {#if multiple}
        <h4>Chapter order</h4>
        {#if ordered.length===0}<p>Select chapters below.</p>{/if}
        <ol class="chapters">
          {#each ordered as id,index (id)}
            {@const item=available.find(tab=>tab.id===id)}
            <li>
              <span title={item?chapterTitle(item):undefined}>{item?chapterLabel(item):'Chapter no longer open'}</span>
              <div class="reorder">
                <button title={item?'Move '+chapterTitle(item)+' up':'Move up'} aria-label={'Move '+(item?chapterLabel(item):'chapter')+' up'} disabled={disabled||index===0} onclick={()=>move(index,-1)}><ChevronUp size={14}/></button>
                <button title={item?'Move '+chapterTitle(item)+' down':'Move down'} aria-label={'Move '+(item?chapterLabel(item):'chapter')+' down'} disabled={disabled||index===ordered.length-1} onclick={()=>move(index,1)}><ChevronDown size={14}/></button>
                <button title={item?'Remove '+chapterTitle(item):'Remove chapter'} aria-label={'Remove '+(item?chapterLabel(item):'chapter')} {disabled} onclick={()=>toggle(id)}><X size={14}/></button>
              </div>
            </li>
          {/each}
        </ol>
        {#if excluded.length}
          <h4>Other open Markdown files</h4>
          {#each excluded as item (item.id)}
            <button class="chapter-add" title={chapterTitle(item)} onclick={()=>toggle(item.id)} {disabled}>Add {chapterLabel(item)}</button>
          {/each}
        {/if}
      {:else}
        <strong class="manuscript-name" title={chapterTitle(doc)}>{chapterLabel(doc)}</strong>
      {/if}
      <p>{included.length} {included.length===1?'file':'files'} included · {excluded.length} other open Markdown {excluded.length===1?'file':'files'} excluded</p>
      {#if included.length!==ordered.length}<p class="notice" role="status">Remove chapters that are no longer open.</p>{/if}
      <button class="review-button" data-testid="book-review" onclick={prepare} disabled={disabled||!included.length||included.length!==ordered.length}>Review plan</button>

      {#if staleNotice||stale}
        <p class="notice" role="status">The manuscript, chapter selection or AI limits changed. Review the plan again.</p>
      {/if}
      {#if review && !stale}
          <div class="plan-receipt">
            <strong>Local reading plan · no model calls</strong>
            <strong>{bytes(review.sourceBytes)} of source text</strong>
            <span>{ranges.length} source {ranges.length===1?'section':'sections'} · {merges} synthesis {merges===1?'step':'steps'}</span>
            <span>{review.tasks.length.toLocaleString()} planned {review.tasks.length===1?'stage':'stages'}</span>
            <span>{bytes(review.inputBytes)} per-stage input allowance · {bytes(review.totalInputBytes)} total bounded local stage input</span>
            <span>{bytes(review.summaryBytes)} per local stage excerpt</span>
            <span data-testid="book-coverage">{bytes(review.plannedSourceBytes)} of {bytes(review.sourceBytes)} accounted for in source ranges</span>
            {#if review.problem}<p class="notice">{review.problem}</p>{/if}
          </div>
          {#if synthesisPlan}
            {#key synthesisPlan}
              <BookSynthesis activeId={doc.id} plan={synthesisPlan} session={synthesisSession} {provider} {model} {disabled}
                current={()=>!!review&&!stale&&opened&&!disabled} {chapterLabel} {chapterTitle} {onNavigate}/>
            {/key}
          {/if}
          {#if !review.problem && review.rootId}
            <div class="local-excerpts">
              <h4>Local excerpts</h4>
              <p>Read selected original quotations from each planned range. Check the originals for meaning and context. This uses your device only.</p>
              {#if digest?.state==='running'}
                <button data-testid="book-stop" onclick={()=>session.cancel()}>Stop local excerpts</button>
              {:else}
                <button class="review-button" data-testid="book-read" onclick={runDigest} {disabled}>
                  {digest?.state==='complete'?'Review local excerpts':digest?.state==='cancelled'||digest?.state==='failed'?'Resume local excerpts':'Extract local excerpts'}
                </button>
              {/if}
              {#if digest}
                <div class="digest-progress" data-testid="book-digest-progress" role="status">
                  <strong>{digest.state==='complete'?'Complete local reading':digest.state==='running'?'Reading source ranges':digest.state==='cancelled'?'Stopped · partial reading':'Reading interrupted · partial coverage'}</strong>
                  <span>{digest.coverage.length.toLocaleString()} of {ranges.length.toLocaleString()} source ranges read · {bytes(digest.coveredBytes)} of {bytes(review.sourceBytes)} accounted for</span>
                  {#if digest.reusedRanges}
                    <span data-testid="book-reused">{digest.reusedRanges.toLocaleString()} unchanged source {digest.reusedRanges===1?'range':'ranges'} reused after review</span>
                  {/if}
                  {#if digest.failedTask}<span>Interrupted step {digest.failedTask}. Resume to continue.</span>{/if}
                  {#each readByChapter as entry (entry.source.id)}
                    <span title={chapterTitle(entry.source)}>{chapterLabel(entry.source)} · {bytes(entry.covered)} of {bytes(entry.total)}</span>
                  {/each}
                </div>
                {#if digest.excerpts.length}
                  <button class="range-toggle" onclick={()=>excerptsOpen=!excerptsOpen} aria-expanded={excerptsOpen}>{excerptsOpen?'Hide':'Review'} {digest.excerpts.length} local excerpts</button>
                  {#if excerptsOpen}
                    <div class="excerpts" data-testid="book-excerpts">
                      {#each digest.excerpts.slice(0,excerptLimit) as citation (`${citation.sourceId}-${citation.start}-${citation.end}`)}
                        {@const source=review.sources.find(item=>item.id===citation.sourceId)!}
                        {@const range=excerptRange(citation)}
                        <article class="excerpt">
                          <strong title={chapterTitle(source)}>{chapterLabel(source)} · {range?.label??source.name}</strong>
                          <blockquote>{citation.quote}</blockquote>
                          <small>Revision {citation.revision} · offsets {citation.start.toLocaleString()}–{citation.end.toLocaleString()}</small>
                          {#if onNavigate}<button onclick={()=>navigateCitation(citation)} {disabled}>Open excerpt in source</button>{/if}
                        </article>
                      {/each}
                      {#if digest.excerpts.length>excerptLimit}<button onclick={()=>excerptLimit+=12}>More local excerpts</button>{/if}
                    </div>
                  {/if}
                {/if}
              {/if}
            </div>
          {/if}
          <button class="range-toggle" onclick={()=>{rangesOpen=!rangesOpen;rangeId=''}} aria-expanded={rangesOpen}>
            {rangesOpen?'Hide':'Review'} source ranges
            {#if rangesOpen}<ChevronUp size={14}/>{:else}<ChevronDown size={14}/>{/if}
          </button>
          {#if rangesOpen}
            <div class="source-ranges">
              {#each ranges as task (task.id)}
                {@const original=review.sources.find(item=>item.id===task.sourceId)}
                <button class:chosen={rangeId===task.id} class="range-button" onclick={()=>rangeId=task.id} aria-pressed={rangeId===task.id}>
                  <strong title={original?chapterTitle(original):undefined}>{original?chapterLabel(original):task.sourceId} · {task.label}</strong>
                  <span>{bytes(task.sourceBytes)} · offsets {task.start.toLocaleString()}–{task.end.toLocaleString()}</span>
                </button>
              {/each}
            </div>
            {#if chosen && chosenSource}
              <div class="range-review">
                <strong title={chapterTitle(chosenSource)}>{chapterLabel(chosenSource)} · revision {chosenSource.revision}</strong>
                {#if onNavigate}<button onclick={navigate} {disabled}>Go to source</button>{/if}
                <pre data-testid="book-source-text">{chosenSource.text.slice(chosen.start,chosen.end)}</pre>
              </div>
            {/if}
          {/if}
      {/if}
    </section>
  {/if}
{/if}

<style>
  .book-action,.range-toggle { display:flex; align-items:center; gap:6px; justify-content:center; min-height:32px }
  .book-plan { display:grid; gap:8px; border:1px solid var(--line); border-radius:var(--panel-radius); padding:10px; min-width:0; overflow-wrap:anywhere; background:white }
  header,.reorder { display:flex; align-items:center; justify-content:space-between; gap:4px }
  header h3 { font-size:15px; margin:0 }
  header button,.reorder button { min-width:26px; min-height:26px; display:grid; place-items:center; padding:2px }
  p { font-size:12px; color:var(--muted); margin:0 }
  h4 { font-size:12px; margin:4px 0 0 }
  .scope-choice { display:flex; flex-wrap:wrap; gap:5px }
  .scope-choice button { flex:1 1 auto; min-height:32px; padding:4px 7px; font-size:12px; white-space:normal; border:1px solid var(--line); background:white }
  .scope-choice button.chosen,.range-button.chosen { background:var(--light-teal); border-color:var(--teal) }
  .chapters { margin:0; padding-left:19px; font-size:12px; display:grid; gap:4px }
  .chapters li { padding:4px 0; }
  .reorder { justify-content:flex-start; margin-top:4px }
  .chapter-add { text-align:left; font-size:12px; white-space:normal; border:1px solid var(--line); padding:6px }
  .manuscript-name { font-size:13px }
  .review-button { min-height:33px; background:var(--teal); color:white; padding:5px 10px; font-weight:600 }
  .review-button:disabled { opacity:.5 }
  .plan-receipt { display:grid; gap:5px; background:var(--light-teal); padding:8px; border-radius:6px; font-size:12px }
  .plan-receipt strong { font-size:14px }
  .notice { color:#80511c; line-height:1.4 }
  .local-excerpts {display:grid;gap:6px;border:1px solid var(--line);border-radius:6px;padding:8px;min-width:0}
  .local-excerpts h4 {font-size:14px;margin:0}
  .local-excerpts button {min-height:30px;white-space:normal}
  .digest-progress {display:grid;gap:4px;font-size:12px;background:var(--light-teal);padding:6px;border-radius:5px}
  .excerpts {display:grid;gap:6px;max-height:380px;overflow:auto}
  .excerpt {display:grid;gap:4px;border:1px solid var(--line);border-radius:5px;padding:7px;font-size:12px;min-width:0}
  .excerpt blockquote {margin:0;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--ink)}
  .excerpt small {color:var(--muted);font-size:11px}
  .excerpt button {color:var(--teal);text-align:left}
  .range-toggle { justify-content:space-between; padding:5px; color:var(--teal) }
  .source-ranges { display:grid; gap:4px; max-height:220px; overflow:auto }
  .range-button { display:grid; gap:3px; text-align:left; padding:6px; white-space:normal; border:1px solid var(--line); font-size:11px; min-width:0; overflow-wrap:anywhere }
  .range-review { display:grid; gap:5px; min-width:0; font-size:12px }
  .range-review pre { white-space:pre-wrap; overflow-wrap:anywhere; max-height:240px; overflow:auto; border:1px solid var(--line); border-radius:5px; padding:6px; margin:0; font:11px/1.4 ui-monospace,monospace }
</style>
