<script lang="ts">
  import {reviewWriting,writingReviewLimit,type WritingHint} from './readability';
  let {text,onReveal,disabled=false}:{text:string;onReveal:(text:string,line?:number)=>void;disabled?:boolean}=$props();
  let open=$state(false);
  let enabled=$state(false);
  let scan=$state.raw<{source:string;review:ReturnType<typeof reviewWriting>}>();
  let dismissed=$state<string[]>([]);
  const current=$derived(enabled && !disabled && scan?.source===text ? scan.review : undefined);
  const key=(hint:WritingHint)=>JSON.stringify([hint.kind,hint.line,hint.text]);
  $effect(()=>{
    if (!enabled || !open || disabled) return;
    const source=text;
    const timer=setTimeout(()=>{scan={source,review:reviewWriting(source)};},250);
    return ()=>clearTimeout(timer);
  });
  function stop(){enabled=false;scan=undefined;dismissed=[];}
  function show(hint:WritingHint){if(current && !disabled)onReveal('',hint.line);}
</script>

<details bind:open>
  <summary>Writing review</summary>
  {#if open}
    {#if !enabled}
      <p>Review plain English prose locally for readability and possible improvements.</p>
      <button disabled={disabled} onclick={()=>enabled=true}>Enable writing review</button>
    {:else}
      <button onclick={stop}>Turn off writing review</button>
      {#if disabled}
        <small role="status">Review paused while the document is busy.</small>
      {:else if !current}
        <small role="status">Checking current prose locally…</small>
      {:else}
        {#if current.partial}<p>Partial review · first {writingReviewLimit.toLocaleString()} characters at most.</p>{/if}
        <small>{current.proseLines} prose lines checked · {current.excluded} guarded or non-prose lines skipped. Estimates use inspected prose only.</small>
        <p>{current.wordCount.toLocaleString()} words · {current.minutes} min reading time at 200 words/min</p>
        {#if current.ease!==null}<p>Estimated English reading ease: <strong>{current.ease}</strong> (higher is easier).</p>{:else}<small>Reading ease requires at least 30 words and three sentences.</small>{/if}
        <p>These are approximate editorial cues. Keep intentional wording, dialogue and technical terminology.</p>
        {#if current.totalHints>current.hints.length}<small>Showing the first {current.hints.length} of {current.totalHints} cues.</small>{/if}
        {#each current.hints.filter(hint=>!dismissed.includes(key(hint))) as hint}
          <article>
            <strong>{hint.kind}</strong>
            <p>{hint.reason}</p>
            <blockquote>{hint.text}</blockquote>
            <div class="actions"><button onclick={()=>show(hint)}>Show line {hint.line}</button><button onclick={()=>dismissed=[...dismissed,key(hint)]}>Dismiss</button></div>
          </article>
        {:else}
          <p>No visible cues for the inspected prose.</p>
        {/each}
        {#if dismissed.length}<button onclick={()=>dismissed=[]}>Restore dismissed cues</button>{/if}
      {/if}
    {/if}
  {/if}
</details>

<style>
  details { margin: 8px 0; overflow-wrap: anywhere; }
  summary { cursor: pointer; color: var(--teal); }
  p { margin: 8px 0; }
  small { display: block; color: var(--muted); margin: 8px 0; }
  article { border-top: 1px solid var(--line); padding: 8px 0; }
  blockquote { margin: 8px 0; padding-left: 8px; border-left: 2px solid var(--line); }
  button { border: 1px solid var(--line); padding: 6px 8px; min-height: 32px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
</style>
