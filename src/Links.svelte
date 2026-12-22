<script lang="ts">
  import { onMount } from 'svelte'
  import { linkStore } from './link-storage'
  import { native, isData, isMarkdown, type Doc, type Proposal } from './shell-types'
  import { findLinkedValue, linkedValue, sameLinkedTarget, updateLinkedAnchors, type LinkRecord, type VisibleRange } from './data/links'
  import { formatSum, linkedSum, pinSelectedRows, type DataRange } from './data/analysis'
  import { parseDelimited } from './data/delimited'
  import { lineEnding } from './editor/source-map'

  type LinkProposal = Proposal & { dependencies?: { id: string; revision: number }[]; onApplied?: () => void }
  let { doc, docs, scope, dataRange, onReview, onPriority }: {
    onPriority?:(urgent:boolean)=>void;doc: Doc; docs: Doc[]; scope: string; dataRange?: VisibleRange | null; onReview(proposal: LinkProposal): boolean | void
  } = $props()
  const links = linkStore()
  let records = $state.raw<LinkRecord[]>([])
  let storageReady = $state(false)
  let storageFailure = $state('')
  onMount(() => links.subscribe((items, failure) => {
    records = items ?? []
    storageReady = items !== null
    storageFailure = failure
  }))
  let sumExpanded = $state(false)
  let column = $state('')
  let custom = $state(false)
  let relinking = $state('')
  let replacementSource = $state('')
  let changeRange = $state(false)
  let replacementColumn = $state('')
  let first = $state<number>()
  let last = $state<number>()
  let filter = $state('')
  let divisor = $state<number>(1)
  let targetId = $state('')
  let message = $state('')
  const data = $derived(isData(doc.kind) && (doc.mode === 'Table' || doc.mode === 'Chart'))
  const targets = $derived(docs.filter(tab => isMarkdown(tab.kind)))
  const current = $derived(records.filter(record => record.targetPath
    ? record.targetPath===doc.path : !doc.path && record.targetId===doc.id))

  const table = $derived(data && dataRange?.revision === doc.revision ? dataRange.table : undefined)
  const inputRange = $derived(custom ? { first, last, filter: filter.trim() || undefined }
    : dataRange && !dataRange.empty ? { filter: dataRange.filter, rows: dataRange.rows } : undefined)
  const measures = $derived.by(() => {
    if (!sumExpanded || !table || !inputRange) return []
    try {
      return table.header.flatMap(({ value }) => {
        try { linkedSum(table, { ...inputRange, column: value }); return [value] }
        catch { return [] }
      })
    } catch { return [] }
  })
  const measure = $derived(measures.includes(column) ? column : measures[0] ?? '')
  const sources = $derived(docs.filter(tab => isData(tab.kind) && tab.path))

  const replacementMeasures = $derived.by(() => {
    if (!changeRange || !relinking) return []
    const source = sources.find(tab => tab.id === replacementSource)
    if (!source) return []
    try {
      const rows = parseDelimited(source.text, source.kind)
      return rows.header.flatMap(({ value }) => {
        try { linkedSum(rows, { column: value }); return [value] }
        catch { return [] }
      })
    } catch { return [] }
  })
  const replacementMeasure = $derived(replacementMeasures.includes(replacementColumn) ? replacementColumn
    : replacementMeasures[0] ?? '')

  // Bind the actual tabs as well as their revisions. A reopened tab may use
  // the same id. A dirty tab must still be based on the same saved file.
  async function reviewLink(source:Doc,target:Doc,proposal:LinkProposal,validRecords?:(items:LinkRecord[])=>boolean){
    if(!source.linkIdentity || (target.path && !target.linkIdentity)){
      message='This storage cannot verify the original files. Use regular local files or copy the value.'
      return
    }
    const captured=[source,target].map(item=>({
      item,path:item.path,token:item.token,identity:item.linkIdentity,text:item.text,revision:item.revision,
    }))
    const validate=()=>captured.every(c=>docs.includes(c.item) && c.item.path===c.path &&
      c.item.token===c.token && c.item.linkIdentity===c.identity && c.item.revision===c.revision &&
      c.item.text===c.text) && (!validRecords || links.matches(validRecords))
    const verifyFiles=async()=>{
      for(const c of captured){
        if(c.path && (!c.token || !c.identity || !await native.checkLinkedFile(c.path,c.token,c.identity)))
          throw Error('The source or report changed on disk. Reopen the file and review the link again.')
      }
      if(!validate())throw Error('The source or report changed. Review the link again.')
    }
    try{
      const active=doc
      await verifyFiles()
      if(active===doc)onReview({...proposal,validate,verifyFiles})
    }catch(e){message=(e as Error).message}
  }

  async function create(linked: boolean) {
    message = ''
    if (!table || !measure || !inputRange) { message = 'Choose a measure with visible data rows.'; return }
    const source = doc
    try {
      const candidate = { ...inputRange, column: measure }
      const range: DataRange = linked ? pinSelectedRows(table, candidate) : candidate
      const result = linkedValue(source.text, source.kind, range, divisor)
      if (!linked) {
        await navigator.clipboard.writeText(result.formatted)
        message = 'Value copied.'
        return
      }
      if (!source.path) { message = 'Save the source file before linking.'; return }
      const target = targets.find(tab => tab.id === targetId)
      if (!target) { message = 'Choose an open Markdown report.'; return }
      const eol = lineEnding(target.text)
      const prefix = target.text ? target.text + eol + eol : ''
      const record: LinkRecord = {
        id: crypto.randomUUID(), sourceId: source.id, sourcePath: source.path, targetId: target.id,
        sourceIdentity:source.linkIdentity,targetIdentity:target.linkIdentity,
        targetPath: target.path, range, divisor, previous: result.formatted, before: prefix.slice(-64),
        units: result.units, digits: 2,
      }
      await reviewLink(source,target,{
        id: target.id, revision: target.revision, text: prefix + result.formatted,
        actor: 'Local linked value', source: source.path, reason: `Insert linked ${measure} sum`,
        dependencies: [{ id: source.id, revision: source.revision }],
        onApplied: () => void links.update(items => [...items, record]),
      })
    } catch (error) { message = (error as Error).message }
  }

  function sourceLabel(source:Doc){
    return sources.some(other=>other!==source && other.name===source.name)?source.path:source.name
  }

  // Keep the numerical work independent of changes to the report text.
  const totals=$derived.by(()=>{
    const tables=new Map<Doc,ReturnType<typeof parseDelimited>>()
    return current.map(record=>{
      const source=sources.find(tab=>tab.path===record.sourcePath)
      if(!source)return {record,message:'Open the source file to check this link.',inactive:true}
      if(!record.sourceIdentity || source.linkIdentity!==record.sourceIdentity ||
          record.targetPath && (!record.targetIdentity || doc.linkIdentity!==record.targetIdentity))
        return {record,message:'Could not verify the original file. Relink or unlink this value.'}
      try{
        let data=tables.get(source)
        if(!data){
          data=parseDelimited(source.text,source.kind)
          tables.set(source,data)
        }
        const range=record.range
        const sum=linkedSum(data,range,record.divisor)
        if(sum.units!==record.units)return {record,message:'Source units changed. Relink or unlink this value.'}
        const scope=[range.rowKeys?'Selected rows':'',
          range.first!==undefined||range.last!==undefined?'Rows '+(range.first??1)+'–'+(range.last??'end'):'',
          range.filter?'Filter “'+range.filter+'”':''].filter(Boolean).join(' · ')||'All rows'
        const evidence=sourceLabel(source)+' · '+sum.count+(sum.count===1?' row':' rows')+' · '+
          formatSum(sum.value*record.divisor,'')+' ÷ '+record.divisor+' '+sum.units+' · '+scope+
          (source.saved!==source.text?' · unsaved changes':'')
        return {record,source,evidence,formatted:formatSum(sum.value,sum.units)}
      }catch(e){return {record,message:(e as Error).message}}
    })
  })
  const checks=$derived(totals.map(({record,source,evidence,formatted,message,inactive})=>{
    if(!source || !formatted)return {record,next:{message,current:inactive}}
    const anchor=findLinkedValue(doc.text,record)
    if(!anchor)return {record,next:{message:'The target changed. Relink or unlink this value.'}}
    if(anchor.value===formatted)return {record,next:{current:true,evidence,message:anchor.value+' approved'}}
    return {record,next:{source,evidence,message:anchor.value+' → '+formatted,next:formatted,anchor}}
  }))
  $effect(()=>{
    onPriority?.(!!storageFailure || checks.some(entry=>!entry.next.current))
    return ()=>onPriority?.(false)
  })

  function planUpdate(record:LinkRecord,updated:LinkRecord,text:string,anchor:{from:number;to:number;value:string},relink=false){
    const snapshot=records
    if(!snapshot.includes(record))throw Error('Linked values changed. Review the link again.')
    const planned=updateLinkedAnchors(snapshot,record,updated,text,anchor,relink)
    const relevant=(items:LinkRecord[])=>items.filter(item=>item.id===record.id || sameLinkedTarget(item,updated))
    const expected=JSON.stringify(relevant(snapshot))
    const validRecords=(items:LinkRecord[])=>JSON.stringify(relevant(items))===expected
    const changed=new Map(planned.filter((item,index)=>item!==snapshot[index]).map(item=>[item.id,item]))
    const apply=()=>void links.update(items=>{
      if(!validRecords(items))throw Error('Linked values changed. Review the link again.')
      return items.map(item=>changed.get(item.id)??item)
    })
    return {validRecords,apply}
  }

  async function refresh(record: LinkRecord) {
    const next=checks.find(item=>item.record===record)?.next
    if (!next?.source || !next.anchor || !next.next) return
    message = ''
    const target = doc
    const source = next.source
    try {
      const updated = { ...record, sourceId: source.id, sourcePath: source.path ?? record.sourcePath,
        targetId: target.id, targetPath: target.path, previous: next.next }
      const plan=planUpdate(record,updated,target.text,next.anchor)
      await reviewLink(source,target,{
        id: target.id, revision: target.revision, text: target.text.slice(0,next.anchor.from)+next.next+target.text.slice(next.anchor.to),
        actor: 'Local linked value', source: source.path ?? source.name, reason: `Refresh linked ${record.range.column} sum`,
        dependencies: [{ id: source.id, revision: source.revision }],
        onApplied: plan.apply,
      },plan.validRecords)
    } catch (error) { message = (error as Error).message }
  }

  async function relink(record: LinkRecord) {
    message = ''
    const target = doc
    const source = sources.find(tab => tab.id === replacementSource)
    if (!source?.path) { message = 'Choose an open data source.'; return }
    const existing = findLinkedValue(target.text, record)
    const selected = scope.trim()
    const index = selected ? target.text.indexOf(selected) : -1
    const anchor = index >= 0 && index === target.text.lastIndexOf(selected)
      ? { from: index, to: index + selected.length, value: selected } : existing
    if (!anchor) { message = 'Select the current value in the report before relinking.'; return }
    try {
      const range = pinSelectedRows(parseDelimited(source.text,source.kind),changeRange ? { column: replacementMeasure } : record.range)
      const result = linkedValue(source.text, source.kind, range, record.divisor)
      const updated = { ...record, sourceId: source.id, sourcePath: source.path, targetId: target.id,
        sourceIdentity:source.linkIdentity,targetIdentity:target.linkIdentity,
        targetPath: target.path, range, units: result.units, previous: result.formatted,
        before: target.text.slice(Math.max(0, anchor.from - 64), anchor.from),
        after: target.text.slice(anchor.to, anchor.to + 64) }
      const plan=planUpdate(record,updated,target.text,anchor,true)
      await reviewLink(source,target,{
        id: target.id, revision: target.revision, text: target.text.slice(0, anchor.from) + result.formatted + target.text.slice(anchor.to),
        actor: 'Local linked value', source: source.path, reason: `Relink ${record.range.column} sum`,
        dependencies: [{ id: source.id, revision: source.revision }],
        onApplied: () => {
          plan.apply()
          relinking = ''
        },
      },plan.validRecords)
    } catch (error) { message = (error as Error).message }
  }
</script>

{#if storageFailure}
  <p role="alert">{storageFailure}</p>
  <button type="button" onclick={() => void links.update()}>Retry linked values</button>
{/if}
{#if data}
  <details class="sum-panel" bind:open={sumExpanded}>
    <summary>Linked sum</summary>
    {#if sumExpanded}
    <label>Measure <select value={measure} onchange={(event) => column = event.currentTarget.value}>
      {#if !measures.length}<option value="">No eligible measure</option>{/if}
      {#each measures as option}<option value={option}>{option}</option>{/each}
    </select></label>
    <label class="choice"><input type="checkbox" bind:checked={custom} /> Set a custom range</label>
    {#if custom}
      <div class="range">
        <label>First row <input type="number" min="1" bind:value={first} placeholder="First" /></label>
        <label>Last row <input type="number" min="1" bind:value={last} placeholder="Last" /></label>
      </div>
      <label>Filter <input bind:value={filter} /></label>
    {:else if dataRange?.empty}
      <p>No visible rows</p>
    {:else if dataRange?.rows}
      <p>{dataRange.rows.length} selected {dataRange.rows.length === 1 ? 'row' : 'rows'}</p>
    {:else if dataRange}
      <p>{dataRange.filter ? 'Filtered rows · ' + dataRange.filter : 'All visible rows'}</p>
    {:else}
      <p>No visible rows</p>
    {/if}
    <label>Divisor <input type="number" min="0.0001" step="any" value={divisor} oninput={(event) => divisor = event.currentTarget.valueAsNumber} /></label>
    <button type="button" disabled={!measure} onclick={() => create(false)}>Copy value</button>
    <label>Markdown report <select bind:value={targetId}><option value="">Choose report</option>
      {#each targets as target}<option value={target.id}>{target.path ?? target.name}</option>{/each}
    </select></label>
    <button type="button" disabled={!storageReady || !targetId || !measure} onclick={() => create(true)}>Keep linked</button>
    {/if}
  </details>
{/if}
{#if current.length}
  <section aria-label="Linked values">
    <h3>Linked values</h3>
    {#each checks as {record,next} (record.id)}
      <div class="link-row">
        <strong>{record.range.column}</strong>
        <p>{next.message}</p>
        {#if next.evidence}<small>{next.evidence}</small>{/if}
        {#if next.anchor}<button type="button" onclick={() => refresh(record)}>Review update</button>{/if}
        <button type="button" onclick={() => { relinking = record.id; changeRange = false; replacementColumn = ''; replacementSource = sources.find(tab => tab.path === record.sourcePath)?.id ?? '' }}>Relink</button>
        {#if relinking === record.id}
          {#if record.range.rowKeys && !record.range.fields}
            <small>The original selected rows cannot be verified. Choose all rows below or create a new link from a fresh selection.</small>
          {/if}
          <label>Data source <select bind:value={replacementSource}><option value="">Choose an open data file</option>
            {#each sources as source}<option value={source.id}>{sourceLabel(source)}</option>{/each}
          </select></label>
          <label class="choice"><input type="checkbox" bind:checked={changeRange} /> Use all rows in chosen source</label>
          {#if changeRange}
            <label>Measure <select value={replacementMeasure} onchange={(event) => replacementColumn = event.currentTarget.value}>
              {#if !replacementMeasures.length}<option value="">No eligible measure</option>{/if}
              {#each replacementMeasures as option}<option value={option}>{option}</option>{/each}
            </select></label>
          {/if}
          <button type="button" disabled={!replacementSource || changeRange && !replacementMeasure} onclick={() => relink(record)}>Review relink</button>
          <button type="button" onclick={() => relinking = ''}>Cancel</button>
        {/if}
        <button type="button" onclick={() => void links.update(items => items.filter(entry => entry.id !== record.id))}>Unlink</button>
      </div>
    {/each}
  </section>
{/if}
{#if message}<p role="status">{message}</p>{/if}

<style>
  details, section { border-top: 1px solid var(--line, #d6d1c8); padding: .75rem 0 }
  summary { cursor:pointer; font-weight:600 }
  .sum-panel { border:1px solid var(--line); background:white; border-radius:var(--panel-radius); padding:5px 10px; margin:10px 0; box-shadow:var(--panel-shadow) }
  .sum-panel summary { padding:5px 0; color:var(--teal) }
  .sum-panel[open] summary { border-bottom:1px solid var(--line); padding-bottom:9px }
  .sum-panel label { font-size:12px; font-weight:550; color:var(--muted); margin:10px 0 }
  .sum-panel :is(select,input) { font-size:13px; color:var(--ink); font-weight:400 }
  .sum-panel .choice { gap:5px; font-weight:400 }
  .sum-panel .choice input { accent-color:var(--teal); margin:0 }
  .sum-panel p { background:var(--light-teal); color:#145449; font-size:12px; padding:6px 9px; border-radius:6px; overflow-wrap:anywhere }
  .sum-panel button { width:100%; min-height:32px; border:1px solid var(--line); color:var(--teal); font-weight:600; padding:6px 8px }
  .sum-panel button:last-child { margin-bottom:6px; background:var(--teal); color:white; border:0 }
  .range { display:grid; grid-template-columns:1fr 1fr; gap:.5rem }
  .choice { display:flex; align-items:center }
  input:not([type=checkbox]), select { width:100%; min-width:0; box-sizing:border-box }
  label { display:grid; gap:.3rem; margin:.5rem 0 }
  .link-row { padding:.5rem 0 }
  .link-row p { margin:.3rem 0 }
</style>
