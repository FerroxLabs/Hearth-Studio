<script lang="ts">
  import { diffLines } from 'diff'
  import type { Doc } from './shell-types'
  let {docs, doc}: {docs: Doc[]; doc: Doc} = $props()
  let selected = $state('')
  let changesOnly = $state(false)
  const others = $derived(docs.filter(item => item.id !== doc.id))
  const other = $derived(others.find(item => item.id === selected) ?? others[0])
  const chunks = $derived(other && doc.text.length + other.text.length <= 1000000
    ? diffLines(doc.text, other.text, {timeout:250, maxEditLength:5000}) : undefined)
  const rows = $derived.by(() => {
    const output: {before:string;after:string;changed:boolean}[] = []
    if (!chunks) return output
    for (let i=0; i<chunks.length; i++) {
      const part = chunks[i]
      const before = part.added ? '' : part.value
      const after = part.removed ? (chunks[i+1]?.added ? chunks[++i].value : '') : part.value
      output.push({before,after,changed:before!==after})
    }
    return output
  })
</script>

{#if other}
  <label>Compare with
    <select aria-label="Compare with" value={other.id} onchange={event => selected = event.currentTarget.value}>
      {#each others as item}<option value={item.id}>{item.path ?? item.name}</option>{/each}
    </select>
  </label>
  <label><input type="checkbox" bind:checked={changesOnly}/> Changes only</label>
  {#if !chunks}<p>These files are too large or too different for a quick comparison.</p>
  {:else if !rows.some(row => row.changed)}<p>Both documents have identical text.</p>
  {:else}
    <section class="file-diff" aria-label="Side-by-side comparison">
      <strong title={doc.path ?? doc.name}>{doc.name}</strong><strong title={other.path ?? other.name}>{other.name}</strong>
      {#each rows as row}
        {#if !changesOnly || row.changed}
          <pre class:removed={row.changed && !!row.before}>{row.before}</pre><pre class:added={row.changed && !!row.after}>{row.after}</pre>
        {/if}
      {/each}
    </section>
  {/if}
{/if}
<style>
  :global(.dialog:has(.file-diff)) {width:min(1100px,96vw)}
  label {display:flex; gap:8px; align-items:center; margin:12px 0}
  select {max-width:75%}
  label input[type=checkbox] {width:auto}
  section {display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); max-height:52vh; overflow:auto; border:1px solid var(--line)}
  strong {position:sticky;top:0;background:var(--panel);padding:10px;overflow-wrap:anywhere}
  pre {margin:0;white-space:pre-wrap;overflow-wrap:anywhere;padding:0 10px;border-right:1px solid var(--line)}
  .removed {background:#ffebe6}
  .added {background:#ddf5ed}
</style>
