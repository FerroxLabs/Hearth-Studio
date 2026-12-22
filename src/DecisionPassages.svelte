<script lang="ts">
  import {decisionLimit,type decisionPassages} from './decision-passages'
  let {text,onLine}:{text:string;onLine:(line:number)=>void}=$props()
  let open=$state(false)
  let offset=$state(-1)
  let result=$state.raw<ReturnType<typeof decisionPassages>>()
  let failed=$state(false)
  $effect(()=>{
    result=undefined
    failed=false
    if(!open || text.length>decisionLimit)return
    const worker=new Worker(new URL('./decision-passages.worker.ts',import.meta.url))
    let active=true
    worker.onmessage=event=>{if(active)result=event.data;worker.terminate()}
    worker.onerror=()=>{if(active)failed=true;worker.terminate()}
    worker.postMessage({text,offset})
    return ()=>{active=false;worker.terminate()}
  })
</script>
<details bind:open>
  <summary>Find decisions and reversals</summary>
  {#if open}
    {#if text.length>decisionLimit}
      <p>File exceeds the local scan limit. No lines checked. Use Find in Source.</p>
    {:else if failed}
      <p role="alert">Scan unavailable. Close and reopen to retry.</p>
    {:else if !result}
      <small role="status">Checking this file locally…</small>
    {:else}
      <p role="status">{result.total} matching {result.total===1?'line':'lines'} · {result.lines} lines scanned locally</p>
      {#if result.unclosed}<p role="alert">Incomplete coverage. An unclosed metadata or code block hides the remaining lines. Check the ending in Source.</p>{/if}
      <small>English keywords only. Quotes, comments and struck text may match. {result.excluded} metadata, fenced or indented lines skipped. Check the wording before relying on a decision.</small>
      {#if result.total>8}
        {#if offset===-1}
          <p>Showing the first four and last four matches.</p>
          <button onclick={()=>offset=0}>Browse all matches</button>
        {:else}
          <nav aria-label="Decision matches">
            <button disabled={offset===0} onclick={()=>offset-=8}>Previous</button>
            <button disabled={offset+8>=result.total} onclick={()=>offset+=8}>Next</button>
          </nav>
          <p>{offset+1}–{Math.min(offset+8,result.total)} of {result.total}</p>
          <button onclick={()=>offset=-1}>Show first and last</button>
        {/if}
      {/if}
      {#each result.matches as match,i}
        {#if result.total>8 && i===4 && offset===-1}<small>{result.total-8} matches in between</small>{/if}
        <button onclick={()=>onLine(match.line)}>
          <small>{match.section?match.section+' · ':''}Line {match.line}</small>
          <span>{match.text??'Long passage · Open in Source'}</span>
        </button>
      {/each}
    {/if}
  {/if}
</details>
<style>
  details{margin:8px 0;overflow-wrap:anywhere}
  summary{cursor:pointer;color:var(--teal)}
  p{margin:8px 0}
  button{display:grid;gap:4px;width:100%;border-bottom:1px solid var(--line);padding:10px 4px;text-align:left;white-space:normal}
  nav{display:flex}
  button small{color:var(--teal)}
  button span{color:var(--ink);white-space:pre-wrap}
</style>
