<script lang="ts">
  import { untrack } from 'svelte'
  import { editableProperties, changeProperties } from './property-edit'

  let { text, onReview }: { text: string; onReview: (text: string) => void } = $props()
  const original = untrack(() => text)
  const fields = editableProperties(original)
  let values = $state(fields.map(field => field.value))
  const proposal = $derived.by(() => {
    if (text !== original) return { error: 'The note changed. Reopen Properties to continue.' }
    try {
      const edits = new Map(fields.map((field, i) => [field.key, values[i]]))
      return { text: changeProperties(original, edits) }
    } catch (error) { return { error: (error as Error).message } }
  })
</script>

{#if fields.length}
  <p>Edit simple values here. Use Source for lists, nested properties and multiline text.</p>
  <form onsubmit={event => {
    event.preventDefault()
    if (proposal.text && proposal.text !== original) onReview(proposal.text)
  }}>
    {#each fields as field, i}
      <label>{field.key}<input bind:value={values[i]} autocomplete="off"/></label>
    {/each}
    {#if proposal.error}<p role="alert">{proposal.error}</p>{/if}
    <div class="dialog-actions">
      <button class="primary" disabled={!proposal.text || proposal.text === original}>Review changes</button>
    </div>
  </form>
{:else}
  <p>No simple properties are available. Open Source to add or edit YAML between the opening and closing <code>---</code> lines at the top of this note.</p>
{/if}

<style>
  label { display:grid; grid-template-columns:minmax(6em,1fr) 3fr; align-items:center; gap:10px; margin:10px 0; overflow-wrap:anywhere }
  input { min-width:0 }
  [role=alert] { color:#97390e }
</style>
