<script lang="ts">
  import {onMount, untrack} from 'svelte'
  import {native, type Doc} from './shell-types'
  import {linkStore} from './link-storage'
  import {freezeSource, isCurrent, publishDocument, rasterSnapshot, type PublishKind} from './publish'

  let {doc, initialKind='html', agent, onClose, onNotice}: {
    doc: Doc; agent?:{requestId:string;grantId:string}; initialKind?:PublishKind; onClose:()=>void; onNotice:(message:string)=>void
  } = $props()
  let source=$state.raw(untrack(()=>freezeSource(doc)))
  let kind=$state<PublishKind>(untrack(()=>initialKind))
  let approvedLinks=$state<string[]>([])
  let approved=$state.raw(new Map<string,string>())
  let loading=$state('')
  let sending=$state(false)
  let error=$state('')
  let linked=$state(false)
  let ready=$state(false)
  let confirmed=$state(false)
  let alive=true
  const stale=$derived(!isCurrent(source,doc))
  const result=$derived.by(()=>{
    try { return {report:publishDocument(source,approved,linked,kind==='docx'&&!agent?approvedLinks:[])} }
    catch (failure) { return {error:failure instanceof Error?failure.message:'Cannot prepare this document.'} }
  })

  onMount(()=>{
    const unsubscribe=linkStore().subscribe((items,failure)=>{
      linked=!!failure || !!items?.some(item=>item.targetId===source.id || source.path && item.targetPath===source.path)
      ready=items!==null || !!failure
    })
    return ()=>{ alive=false; unsubscribe() }
  })

  async function include(path:string, checked:boolean) {
    error=''
    if (!checked) {
      const next=new Map(approved)
      next.delete(path)
      approved=next
      return
    }
    if (!source.path || stale || sending || loading) return
    loading=path
    try {
      const png=await rasterSnapshot(await native.image(source.path,path))
      if (!alive || stale) return
      const next=new Map(approved).set(path,png)
      publishDocument(source,next,linked)
      approved=next
    } catch { error='Image unavailable or too large. Use a local raster image under 12 megapixels or omit it.' }
    finally { loading='' }
  }

  async function submit() {
    if (!result.report || stale || !ready || loading || sending || linked && !confirmed) return
    error=''
    sending=true
    try {
      const completed=await native.publish({kind,html:result.report.html,name:source.name,links:kind==='docx'&&!agent?[...approvedLinks]:[],agent:agent?{grantId:agent.grantId,requestId:agent.requestId}:undefined})
      if (completed) {
        onNotice((kind==='print'?'Sent to print':'Exported')+' · '+source.name+' · revision '+source.revision)
        if (alive) onClose()
      }
    } catch { error='Could not complete the export. Check the destination and try again.' }
    finally { sending=false }
  }
</script>

<p><strong>{source.name}</strong> · Revision {source.revision} · Current draft</p>
<label>Export format
  <select bind:value={kind} disabled={sending||!!agent}>
    <option value="html">Standalone HTML</option>
    <option value="pdf">PDF</option>
    <option value="docx">Word document (DOCX)</option>
    <option value="print">Print</option>
  </select>
</label>
<p>{kind==='print'?'Choose a printer in the system dialog.':'Choose a destination in the next step.'} Pending suggestions stay out.</p>

{#if kind === "docx"}<p>DOCX preserves basic text, headings, lists, tables and approved images. Links stay as plain labels unless you include their destinations below. Word supports up to nine list levels. Layout and nested styling may differ.</p>{/if}

{#if stale}
  <p role="alert">The document changed. Close this dialog and rebuild the preview.</p>
{:else if result.report}
  {@const report=result.report}
  <p>{report.tables} tables · {report.included} images included</p>
  {#if kind==='docx' && !agent && report.links.length}
    <details><summary>Include web links ({approvedLinks.length} of {report.links.length})</summary>
      <p>Selected addresses will be visible to anyone with the Word file.</p>
      {#each report.links as url}
        <label style="overflow-wrap:anywhere"><input type="checkbox" bind:group={approvedLinks} value={url} disabled={sending}/>{url}</label>
      {/each}
    </details>
  {/if}
  {#if report.images.length}
    <fieldset disabled={!!loading || sending}>
      <legend>Include local image snapshots</legend>
      {#each report.images as path}
        <label><input type="checkbox" checked={approved.has(path)} onchange={event=>{
          const checked=event.currentTarget.checked
          event.currentTarget.checked=approved.has(path)
          void include(path,checked)
        }}/>{decodeURIComponent(path)}</label>
      {/each}
      <small>Unchecked images are omitted. Animated images become stills.</small>
    </fieldset>
  {/if}
  {#if loading}<p role="status">Preparing image…</p>{/if}
  {#if linked}
    <label><input type="checkbox" bind:checked={confirmed} disabled={sending}/>Keep linked values as last-approved snapshots without refreshing sources</label>
  {/if}
  {#if report.warnings.length}
    <ul>{#each report.warnings as warning}<li>{warning}</li>{/each}</ul>
  {/if}
  <h3>Preview</h3>
  <article class="preview" aria-label="Export preview">{@html report.body}</article>
{:else}
  <p role="alert">{result.error}</p>
{/if}
{#if error}<p role="alert">{error}</p>{/if}
<div class="dialog-actions">
  <button disabled={sending} onclick={onClose}>Cancel</button>
  <button class="primary" disabled={!ready || stale || !result.report || !!loading || sending || linked && !confirmed} onclick={submit}>
    {sending?'Working…':kind==='print'?'Print…':kind==='pdf'?'Export PDF…':kind==='docx'?'Export DOCX…':'Export HTML…'}
  </button>
</div>

<style>
  label { display:flex; align-items:center; gap:9px; margin:7px 0; overflow-wrap:anywhere }
  input[type=checkbox] { width:auto; flex:none }
  .preview { max-height:32vh; overflow:auto; padding:14px; border:1px solid var(--line); border-radius:6px; font:15px/1.5 Georgia,serif; overflow-wrap:anywhere }
  .preview :global(img) { max-width:100% }
  .preview :global(table) { width:100%; table-layout:fixed; border-collapse:collapse }
  .preview :global(th), .preview :global(td) { padding:5px; border:1px solid var(--line) }
  .preview :global(pre) { white-space:pre-wrap }
  [role=alert] { color:#913918 }
</style>
