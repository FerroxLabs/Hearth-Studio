<script lang="ts">
  import { diffLines } from 'diff'
  let { saved, draft }:{saved:string;draft:string}=$props()
  let open=$state(false)
  const changes=$derived.by(()=>{
    if(!open || saved.length+draft.length>1000000)return
    const parts=diffLines(saved,draft,{timeout:50,maxEditLength:2000})
    if(!parts)return
    let added=0,removed=0,line=1
    const rows:{line:number;removed:boolean;value:string}[]=[]
    for(const part of parts){
      if(part.removed)removed+=part.count
      else if(part.added)added+=part.count
      if(part.added||part.removed){
        if(rows.length===40 || part.value.length>4000)return
        rows.push({line,removed:!!part.removed,value:part.value})
      }
      if(!part.removed)line+=part.count
    }
    return {added,removed,rows}
  })
</script>

<details bind:open>
  <summary>Changes since last save</summary>
  {#if open}
    <section aria-label="Unsaved changes">
      {#if changes}
        <small>Whole document · Local only</small>
        <p>{changes.added} lines added · {changes.removed} removed</p>
        {#each changes.rows as row}
          <small>{row.removed?'Removed near':'Added at'} line {row.line}</small>
          <pre class:removed={row.removed}>{row.value}</pre>
        {/each}
      {:else}
        <p>Too many changes for a quick preview. Review the draft in Source.</p>
      {/if}
    </section>
  {/if}
</details>
<style>
  details{margin:10px 0}
  summary{cursor:pointer;color:var(--teal)}
  section{max-height:35vh;overflow:auto}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#def3e8;color:#18372a;padding:6px;margin:4px 0 10px}
  pre.removed{background:#fbe6e2;color:#632a1d}
</style>
