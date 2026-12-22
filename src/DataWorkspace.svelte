<script module lang="ts">
  type ViewState = {
    revision: number; text: string; path?: string | null; kind: string;
    filter: string; sort: number; descending: boolean; selected: number[];
    group: number; measure: number; page: number; overrides?: import('./data/explore').TypeChoices; rule?: import('./data/explore').TypedFilter | null;
  }
  const tabViews = new WeakMap<object, ViewState>()
</script>

<script lang="ts">
  import PivotView from './PivotView.svelte'
  let pivotOpen=$state(false)
  import ScalarCheck from './pilot/ScalarCheck.svelte'
  import {native} from './shell-types'
  import DataExplore from "./DataExplore.svelte"
  import { inferColumn, filterByType, sortByType, typedValue, type ColumnType, type TypedFilter, type TypeChoices } from "./data/explore"
  import DataExport from "./DataExport.svelte"
  import type { CapturedTableSnapshot, DataInsertion, DataPublication, SnapshotInput } from "./data/export"
  import type { InverseCell } from './data/grid-patch'
  import { editTable, filterPacked, restoreTable, sourceOrder, unpackTable } from './data/table-transfer'
  import { untrack } from 'svelte'
  import type { VisibleRange } from './data/links'
  import type { Mode } from './shell-types'
  import { encodeField, gridScope, type DataTable } from './data/delimited'
  import type {PeriodReportRequest} from "./data/pivot-report"
  import { lineEnding, lineMap } from './editor/source-map'
  import { formatSum, linkedSum } from './data/analysis'

  let { text, mode, kind, path, revision, token, tabKey, exportRequest = 0, onPublish, onInsertSnapshot, onPeriodReport, onChange, onScope, onInvalid, onRange, onAnalyze }: {
    text: string; mode: Mode; kind: string; path?: string | null; revision: number
    onAnalyze?:()=>void
    token?:string; tabKey?: object
    exportRequest?: number
    onPublish?(args: DataPublication): Promise<boolean>
    onInsertSnapshot?(args: DataInsertion): void
    onPeriodReport?(args: PeriodReportRequest): void
    onChange(text: string): void; onScope(text: string): void; onInvalid?(reason: string): void; onRange?(range: VisibleRange | null): void
  } = $props()
  let result = $state.raw<{ inverse?: InverseCell; kind: string; source: string; path?: string | null; revision: number; table?: DataTable; error?: string }>()
  const initial = untrack(() => {
    const saved = tabKey && tabViews.get(tabKey)
    if (saved && saved.revision === revision && saved.text === text && saved.path === path && saved.kind === kind) return saved
  })
  let exploring = $state(false)
  let overrides = $state.raw<TypeChoices>(initial?.overrides ?? {})
  let rule = $state.raw<TypedFilter | null>(initial?.rule ?? null)
  let filter = $state(initial?.filter ?? '')
  let sort = $state(initial?.sort ?? -1)
  let descending = $state(initial?.descending ?? false)
  let rowSelection = $state(initial?.selected ?? [])
  let group = $state(initial?.group ?? 0)
  let measure = $state(initial?.measure ?? -1)
  let page = $state(initial?.page ?? 0)
  let selectionSource = $state.raw(untrack(() => ({ revision, text, path, kind })))
  const selected = $derived(selectionSource.revision === revision && selectionSource.text === text &&
    selectionSource.path === path && selectionSource.kind === kind ? rowSelection : [])
  let editingRows = $state<number[] | null>(null)
  let composingElement = $state.raw<EventTarget | null>(null)
  $effect(() => {
    if (mode !== 'Table') {
      editingRows = null
      if (untrack(() => composingElement instanceof HTMLElement && composingElement.closest('.data-grid'))) composingElement = null
    }
  })
  function finishComposition(event: Event) {
    if (composingElement === event.target) composingElement = null
  }
  let exportSnapshot = $state.raw<CapturedTableSnapshot>()
  let exportInput = $state.raw<SnapshotInput>()
  let handledExport = 0
  let exportGeneration = $state(0)
  let exportReview = $state<HTMLDivElement>()
  let drillExportReview = $state<HTMLDivElement>()
  let gridHost = $state<HTMLDivElement>()
  let gridTable = $state<HTMLTableElement>()
  let horizontalMax = $state(0)
  let horizontalOffset = $state(0)
  $effect(() => {
    const host = gridHost, content = gridTable
    if (!host || !content) return
    const update = () => {
      horizontalMax = Math.max(0, host.scrollWidth - host.clientWidth)
      horizontalOffset = Math.round(host.scrollLeft)
    }
    const observer = new ResizeObserver(update)
    observer.observe(host)
    observer.observe(content)
    update()
    return () => observer.disconnect()
  })
  function setHorizontal(value: number) {
    if (gridHost) gridHost.scrollLeft = Math.max(0, Math.min(horizontalMax, value))
  }
  function scrollColumns(direction: number) {
    if (gridHost) setHorizontal(gridHost.scrollLeft + direction * Math.max(160, gridHost.clientWidth * .7))
  }
  function fitFocusedCell(cell: HTMLTextAreaElement) {
    cell.style.height = 'auto'
    cell.style.height = Math.min(cell.scrollHeight + 2, 160) + 'px'
  }
  const pageSize = 100
  const current = $derived(result?.source === text && result?.kind === kind && result?.path === path && result?.revision === revision ? result : undefined)
  const table = $derived(current?.table)
  $effect(() => { if (!table) composingElement = null })
  const originalOrder = $derived(!rule && !filter.trim() && sort<0)
  const packedFilter = $derived(table && !rule && sort<0 && !selected.length && filter.trim()
    ? filterPacked(table,filter.trim().toLowerCase()) : undefined)
  const visible = $derived.by(() => {
    if (!table) return []
    if (originalOrder) return sourceOrder(table)
    if (packedFilter) return packedFilter.visible
    const term = filter.trim().toLowerCase()
    let rows = []
    for (let index=0; index<table.rows.length; index++) {
      const row=table.rows[index]
      if (!term || row.some(field=>field.value.toLowerCase().includes(term))) rows.push({row,index})
    }
    if (rule && table.header[rule.column]) rows = filterByType(rows, rule, overrides[rule.column] ?? inferColumn(table, rule.column))
    if (sort >= 0 && sort < table.header.length) {
      rows = sortByType(rows, sort, overrides[sort] ?? inferColumn(table, sort), descending)
    }
    return rows
  })
  const displayed = $derived(table && editingRows
    ? editingRows.map(index => ({ row: table.rows[index], index })).filter(entry => !!entry.row)
    : visible.slice(page * pageSize, (page + 1) * pageSize))
  const measureIndex = $derived.by(() => {
    if (mode !== 'Chart' || !table) return -1
    if (measure >= 0) return measure
    return table.header.findIndex(field => {
      try { linkedSum(table, { column: field.value }); return true }
      catch { return false }
    })
  })
  const chart = $derived.by(() => {
    if (mode !== 'Chart' || !table || !visible.length) return { bars: [], error: '' }
    if (!table.header[measureIndex]) return { bars: [], error: 'Choose a complete numeric measure with consistent units.' }
    const groupType = overrides[group] ?? inferColumn(table, group)
    const groups = new Map<string, DataTable['rows']>()
    for (const { row } of visible) {
      const raw = row[group]?.value ?? ""
      const typed = typedValue(raw, groupType)
      const key = typed !== undefined ? String(typed) : raw.trim() ? raw : "(blank)"
      const members = groups.get(key)
      if (members) members.push(row)
      else groups.set(key, [row])
    }
    if (groups.size > 100) return { bars: [], error: 'Filter the data to 100 groups or fewer.' }
    try {
      const column = table.header[measureIndex].value
      linkedSum({ ...table, rows: visible.map(entry => entry.row) }, { column })
      return { bars: [...groups].map(([key, rows]) => ({ key, ...linkedSum({ ...table, rows }, { column }) })), error: '' }
    } catch (error) { return { bars: [], error: (error as Error).message } }
  })
  const snapshotInput: SnapshotInput = $derived({
    table, text, revision, path, kind,
    view: JSON.stringify([filter, rule, overrides, sort, descending, mode, group, measure, measureIndex, selected]),
  })
  const chartScale = $derived(Math.max(0, ...chart.bars.map(bar => Math.abs(bar.value))) || 1)

  $effect(() => {
    const source = { revision, text, path, kind }
    const previous = untrack(() => selectionSource)
    if (previous.revision === source.revision && previous.text === source.text &&
        previous.path === source.path && previous.kind === source.kind) return
    rowSelection = []
    // Restore only an exact editor-history step on this mounted source.
    // Unexpected text, encoding path changes or structural edits reparse.
    const prior=untrack(()=>result)
    if (prior?.table && prior.path===path && prior.kind===kind && revision===prior.revision+1) {
      const restored=restoreTable(prior.table,prior.source,text,prior.inverse)
      if(restored) result={...restored,source:text,path,kind,revision}
    }
    // Grid edits update cell spans without changing row order or count.
    const patchedInGrid = untrack(() => result?.source === source.text &&
      result.path === source.path && result.revision === source.revision)
    if (!patchedInGrid) {
      page = 0
      editingRows = null
      rule = null
      overrides = {}
      sort = -1
      group = 0
      measure = -1
    }
    selectionSource = source
  })

  $effect(() => {
    if (tabKey) tabViews.set(tabKey, {
      revision, text, path, kind, filter, sort, descending, selected: [...selected], group, measure, page, overrides, rule,
    })
  })

  $effect(() => {
    const input = { text, kind, revision }
    const currentPath = path
    // Grid input publishes its exact source and already updates the field spans.
    if (untrack(() => result?.source === input.text && result.kind === input.kind && result.path === currentPath && result.revision === input.revision)) return
    const worker = new Worker(new URL('./data/parse.worker.ts', import.meta.url))
    let cancelled=false
    const stale=()=>cancelled || input.revision!==revision || input.kind!==kind || input.text!==text || currentPath!==path
    worker.onmessage = async ({ data }) => {
      worker.terminate()
      if(stale())return
      const table=data.error ? undefined : await unpackTable(input.text,data.packed,stale)
      if(stale())return
      result = { source: input.text, path: currentPath, kind, revision,
        ...(data.error ? {error:data.error} : {table}) }
      if (data.error) onInvalid?.(data.error)
    }
    worker.onerror = () => { worker.terminate(); result = { source: input.text, path: currentPath, kind: input.kind, revision: input.revision, error: 'The data parser stopped. Reopen the table or use Source.' } }
    worker.postMessage(input)
    return () => { cancelled=true; worker.terminate() }
  })
  const scopedRows = $derived.by(() => {
    const selectedIndexes = selected.length ? new Set(selected) : null
    return !selectedIndexes ? visible : originalOrder
      ? [...selectedIndexes].filter(i=>i>=0 && i<visible.length).sort((a,b)=>a-b).map(i=>visible[i])
      : visible.filter(entry => selectedIndexes.has(entry.index))
  })
  const pivotScope = $derived.by(() => {
    if (!table || !(filter.trim() || rule || selected.length)) return
    const labels:string[]=[]
    let typed
    if (filter.trim()) labels.push('Contains “'+filter.trim()+'”')
    if (rule) {
      const op={eq:'=',lt:'<',gt:'>',blank:'is blank'}[rule.op]
      const column=table.header[rule.column].value
      labels.push(column+' '+op+(rule.op==='blank'?'':' '+rule.value))
      typed={column,type:overrides[rule.column]??inferColumn(table,rule.column),op:rule.op,value:rule.op==='blank'?'':rule.value}
    }
    if (selected.length) labels.push(selected.length+' selected · '+(selected.length-scopedRows.length)+' hidden')
    const ids=packedFilter?.sourceRows
    const rows=scopedRows
    const repeat={kind:'filter' as const,term:filter.trim(),...(typed?{rule:typed}:{})}
    return {repeat,count:rows.length,selection:!!selected.length,label:labels.join(' · '),
      indexes:()=>ids?ids.map(id=>id-1):rows.map(entry=>entry.index)}
  })
  const visibleRange = $derived.by(() => {
    const rows=scopedRows
    const whole = !selected.length && originalOrder
    const sourceRows = packedFilter?.sourceRows ?? (whole ? Array.from({length:rows.length},(_,i)=>i+1) : rows.map(entry => entry.index + 1))
    return table ? { table, revision, sourceRows, empty: rows.length === 0,
      ...(selected.length || rule ? { rows: sourceRows } : { filter: filter.trim() || undefined }) }
      : null
  })
  const scopeText = $derived(packedFilter?.scope ?? (table
    ? gridScope(table,text,scopedRows,!selected.length && originalOrder) : ''))
  $effect(() => {
    onScope(scopeText)
    onRange?.(visibleRange ? {...visibleRange, editing: composingElement !== null || (mode === 'Table' && editingRows !== null)} : null)
    return () => onRange?.(null)
  })

  function changeType(column: number, type: ColumnType | "auto") {
    const next = { ...overrides }
    if (type === "auto") delete next[column]
    else next[column] = type
    overrides = next
    page = 0
  }

  function captureExport() {
    if (!table) return
    const name = path?.split(/[\\/]/).at(-1) || "Dataset"
    const ordering = sort >= 0 ? table.header[sort].value + (descending ? " descending" : " ascending") : "Source order"
    const capturedAt = Date.now()
    const snapshot: CapturedTableSnapshot = {
      table, visible, selected: [...selected], revision, name, ordering, columnTypes: { ...overrides },
      capturedAt, eol: lineEnding(text),
      chart: chart.bars.length ? {
        title: table.header[measureIndex].value + " by " + table.header[group].value,
        scope: name + " · Revision " + revision + " · Captured view · " + visible.length + " of " + table.rows.length + " rows",
        capturedAt, series: chart.bars,
      } : undefined,
    }
    exportInput = snapshotInput
    exportSnapshot = snapshot
    return snapshot
  }

  function openExport() {
    if (drillExportReview?.isConnected) {
      drillExportReview.focus({ preventScroll: true })
      drillExportReview.scrollIntoView({ block: 'start' })
      return
    }
    if (exportSnapshot) {
      exportReview?.scrollIntoView({ block: 'start' })
      return
    }
    if (captureExport()) exportGeneration++
  }

  $effect(() => {
    const request = exportRequest
    if (request <= handledExport || (!table && !exportSnapshot)) return
    handledExport = request
    untrack(openExport)
  })

  function editCell(row: number, column: number, value: string) {
    if (!table) return
    const field = table.rows[row]?.[column]
    if (!field) return
    const { normalized, rawOffset } = lineMap(field.value)
    if (normalized === value) return

    let from = 0
    let suffix = 0
    while (from < normalized.length && from < value.length && normalized[from] === value[from]) from++
    while (suffix < normalized.length - from && suffix < value.length - from
      && normalized[normalized.length - suffix - 1] === value[value.length - suffix - 1]) suffix++
    const eol = /[\r\n]/.test(field.value) ? lineEnding(field.value) : lineEnding(text)
    const rawValue = field.value.slice(0, rawOffset(from))
      + value.slice(from, value.length - suffix).replaceAll('\n', eol)
      + field.value.slice(rawOffset(normalized.length - suffix))
    const encoded = encodeField(rawValue, table.delimiter, field.quoted)
    const patched = text.slice(0, field.from) + encoded + text.slice(field.to)
    const changed=editTable(table,text,patched,row,column,{
      from:field.from,to:field.from+encoded.length,quoted:encoded.startsWith('"'),value:rawValue,
    })
    result = {source:patched,path,kind,revision:revision+1,...changed}
    onChange(patched)
  }

  function selectRow(index: number, checked: boolean) {
    rowSelection = checked ? [...selected, index] : selected.filter(row => row !== index)
  }

  function order(index: number) {
    descending = index === sort ? !descending : false
    sort = index
    page = 0
  }
</script>

<div style="display:contents" oncompositionstart={event => composingElement = event.target}
  oncompositionend={finishComposition} onfocusout={finishComposition}
  onfocusin={event => { if (composingElement !== event.target) composingElement = null }}>
{#if current?.error}
  <p role="status">{current.error} Use Source to repair the file.</p>
{:else if !table}
  <p role="status">Reading data…</p>
{:else}
  <div class="data-tools">
    <label>Filter rows <input type="search" bind:value={filter} oninput={() => page = 0} /></label>
    <span>{visible.length} of {table.rows.length} rows</span>
    <button type="button" aria-expanded={pivotOpen} onclick={()=>{pivotOpen=!pivotOpen;if(pivotOpen)exploring=false}}>Pivot analysis</button>
    <button type="button" aria-expanded={exploring} onclick={() => {exploring = !exploring;if(exploring)pivotOpen=false}}>Explore</button>
    {#if rule && !exploring}<button type="button" onclick={() => { rule = null; page = 0; }}>Clear active typed filter</button>{/if}
    {#if onPublish || onInsertSnapshot}<button type="button" onclick={openExport}>Export data…</button>{/if}
  </div>
  {#if pivotOpen && mode==='Table'}
    {#key table}
      {#key JSON.stringify([path,revision,token,overrides,pivotScope ? [filter,rule,sort,descending,selected] : null])}
        <PivotView {table} {overrides} {revision} {path} {token} length={text.length}
          scope={pivotScope} onClose={()=>pivotOpen=false} exportInput={snapshotInput} eol={lineEnding(text)}
          {onPublish} {onInsertSnapshot} {onPeriodReport} allowDrillExport={!exportSnapshot} bind:drillExportReview/>
      {/key}
    {/key}
  {:else if native?.keptWork && tabKey && mode==='Table'}
    <ScalarCheck {token} {text} {kind} {revision} {tabKey} {path} {table} {overrides}
      restricted={!!(filter.trim() || rule || selected.length)}/>
  {/if}
  {#if exploring}
    <DataExplore {text} {kind} {onAnalyze} count={selected.length?visible.filter(row=>selected.includes(row.index)).length:visible.length} {table} {overrides} {rule} {revision} onType={changeType}
      onFilter={next => { rule = next; page = 0; }} onClose={() => exploring = false} />
  {/if}
{/if}
{#if exportSnapshot && exportInput}
  <div bind:this={exportReview}>
    {#key exportGeneration}
      <DataExport snapshot={exportSnapshot} capturedInput={exportInput} currentInput={snapshotInput} currentCount={visible.length}
        currentSelectedCount={selected.length ? scopedRows.length : 0} {onPublish} {onInsertSnapshot} onRebuild={captureExport} onClose={() => { exportSnapshot = undefined; exportInput = undefined }} />
    {/key}
  </div>
{/if}
{#if table}
  {#if mode === 'Chart'}
    <div class="data-tools">
      <label>Group by <select bind:value={group}>{#each table.header as field, index}<option value={index}>{field.value}</option>{/each}</select></label>
      <label>Sum <select value={measureIndex} onchange={(event) => measure = Number(event.currentTarget.value)}>{#each table.header as field, index}<option value={index}>{field.value}</option>{/each}</select></label>
    </div>
    {#if chart.error}
      <p role="status">{chart.error}</p>
    {:else}
      <div class="data-chart" aria-label="Grouped bar chart">
        {#each chart.bars as bar}
          <div class="data-bar">
            <span>{bar.key}</span>
            <div class="data-bar-track" aria-hidden="true">
              <div class="data-bar-value" style:left={bar.value < 0 ? (50 - Math.abs(bar.value) / chartScale * 50) + '%' : '50%'}
                style:width={(Math.abs(bar.value) / chartScale * 50) + '%'}></div>
            </div>
            <output>{formatSum(bar.value, bar.units)}</output>
          </div>
        {/each}
      </div>
    {/if}
  {:else}
    <div class="table-view">
      <div class="grid-controls">
        {#if horizontalMax > 0}
          <div class="column-scroll" aria-label="Column navigation">
            <button type="button" aria-label="Scroll columns left" title="Scroll columns left" disabled={horizontalOffset <= 0} onclick={() => scrollColumns(-1)}>‹</button>
            <label class="column-slider"><span>Columns</span><input type="range" aria-label="Scroll columns" min="0" max={horizontalMax} step="1"
              value={horizontalOffset} aria-valuetext={`${Math.round(horizontalOffset / horizontalMax * 100)}% across`}
              oninput={event => setHorizontal(event.currentTarget.valueAsNumber)} /></label>
            <button type="button" aria-label="Scroll columns right" title="Scroll columns right" disabled={horizontalOffset >= horizontalMax-1} onclick={() => scrollColumns(1)}>›</button>
          </div>
        {/if}
        {#if sort >= 0 && table.header[sort]}
          <div class="active-sort"><span title={table.header[sort].value}>{table.header[sort].value} {descending ? '↓' : '↑'}</span>
            <button type="button" onclick={() => { sort = -1; descending = false; page = 0 }}>Clear sort</button></div>
        {/if}
        {#if visible.length > pageSize}
          <div class="grid-pages">
            <button type="button" disabled={page === 0} onclick={() => { page--; if(gridHost) gridHost.scrollTop = 0 }}>Previous page</button>
            <span>Page {page + 1} of {Math.ceil(visible.length / pageSize)}</span>
            <button type="button" disabled={(page + 1) * pageSize >= visible.length} onclick={() => { page++; if(gridHost) gridHost.scrollTop = 0 }}>Next page</button>
          </div>
        {/if}
      </div>
      <div class="data-grid" bind:this={gridHost} onscroll={() => { if(gridHost) horizontalOffset = Math.round(gridHost.scrollLeft) }}>
      <table bind:this={gridTable}>
        <thead><tr>
          <th scope="col">Row</th>
          {#each table.header as field, index}
            <th scope="col" aria-sort={sort === index ? (descending ? 'descending' : 'ascending') : 'none'}>
              <button type="button" onclick={() => order(index)}>{field.value}{#if sort === index}<span aria-hidden="true"> {descending ? '↓' : '↑'}</span>{/if}</button>
            </th>
          {/each}
        </tr></thead>
        <tbody>
          {#each displayed as entry (entry.index)}
            <tr>
              <th scope="row"><label><input type="checkbox" checked={selected.includes(entry.index)}
                aria-label={'Select row ' + (entry.index + 2)}
                onchange={(event) => selectRow(entry.index, event.currentTarget.checked)} /> {entry.index + 2}</label></th>
              {#each entry.row as field, index}
                <td><textarea aria-label={table.header[index].value + ', row ' + (entry.index + 2)}
                  rows={Math.min(4, lineMap(field.value).normalized.split('\n').length)}
                  value={lineMap(field.value).normalized}
                  onfocus={event => { editingRows = displayed.map(entry => entry.index); fitFocusedCell(event.currentTarget) }}
                  onblur={event => { event.currentTarget.style.height = ''; editingRows = null }}
                  title="Enter to finish editing, Shift+Enter for a new line"
                  onkeydown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                      event.preventDefault()
                      event.currentTarget.blur()
                    }
                  }}
                  oninput={(event) => { fitFocusedCell(event.currentTarget); editCell(entry.index, index, event.currentTarget.value) }}></textarea></td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
      </div>
    </div>
  {/if}
{/if}

</div>

<style>
  .data-tools { display:flex; align-items:center; gap:.8rem; flex-wrap:wrap; margin:.75rem 0; padding-inline:1rem }
  .data-tools input[type=search] { margin-left:5px; max-width:100%; border-radius:var(--control-radius) }
  .data-tools label { font-weight:550; max-width:100% }
  .data-tools > span { font-size:12px; color:var(--muted); font-variant-numeric:tabular-nums; margin-right:auto }
  .data-tools > button { border:1px solid var(--line); border-radius:var(--control-radius); padding:6px 10px; color:#145449; font-weight:600 }
  .data-tools > button:hover,.data-tools > button[aria-expanded=true] { background:var(--light-teal); border-color:#b6d6cd }
  .table-view { min-width:0; margin:0 .75rem .8rem; border:1px solid var(--line); border-radius:8px; background:white }
  .grid-controls { display:flex; flex-wrap:wrap; align-items:center; gap:.35rem .8rem; position:sticky; top:0; z-index:5; padding:.4rem .6rem; border-bottom:1px solid var(--line); border-radius:8px 8px 0 0; background:var(--panel,#f4f6f7) }
  .grid-controls:empty { display:none }
  .column-scroll, .grid-pages, .active-sort { display:flex; gap:.25rem; align-items:center; min-width:0; font-size:12px }
  .column-scroll { flex:1 1 10rem }
  .column-scroll button { min-width:1.6rem; height:1.6rem; padding:0 .35rem; border:1px solid #c9dadb; background:white; color:var(--teal); font-size:1.2rem; line-height:1 }
  .column-slider { display:flex; align-items:center; flex:1; min-width:0; gap:.45rem; color:var(--muted) }
  .column-slider input { flex:1; min-width:2.5rem; width:100%; height:1.1rem; margin:0; padding:0; accent-color:var(--teal); border:0; cursor:ew-resize }
  .column-slider input[type=range] { appearance:none; background:transparent; border-radius:8px }
  .column-slider input::-webkit-slider-runnable-track { height:9px; border-radius:8px; background:#d9e4e7 }
  .column-slider input::-webkit-slider-thumb { appearance:none; height:11px; width:clamp(34px,15%,120px); margin-top:-1px; border-radius:8px; background:#53757b }
  .column-slider input:hover::-webkit-slider-thumb { background:var(--teal) }
  .grid-pages { margin-left:auto; flex-wrap:wrap; color:var(--muted) }
  .grid-pages button, .active-sort button { padding:.3rem .45rem; color:var(--teal); font-weight:600; white-space:nowrap }
  .active-sort { border:1px solid #cce0db; padding:0 .2rem 0 .45rem; border-radius:6px; background:var(--light-teal); color:var(--teal) }
  .active-sort span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:10rem }
  .data-grid { overflow:auto; max-height:max(13rem, calc(100dvh - 260px)); scrollbar-color:#9eb6b5 #eaf0ef }
  table { border-collapse:separate; border-spacing:0; width:max-content; min-width:100%; font-variant-numeric:tabular-nums }
  th, td { border-right:1px solid var(--line); border-bottom:1px solid var(--line); padding:.15rem .35rem; text-align:left; vertical-align:top }
  thead th { position:sticky; top:0; z-index:2; background:#f1f5f5; padding:.36rem .45rem; white-space:nowrap; box-shadow:0 1px 0 var(--line) }
  thead th[aria-sort="ascending"], thead th[aria-sort="descending"] { background:var(--light-teal); color:var(--teal) }
  thead th button { font-weight:650; padding:.2rem .3rem; text-align:left }
  tbody th { position:sticky; left:0; z-index:1; background:#f4f7f7; color:var(--muted); font-weight:500; white-space:nowrap; padding:.35rem .5rem; box-shadow:1px 0 0 var(--line) }
  tbody th label { display:flex; align-items:center; gap:.25rem }
  tbody th input { margin:0; accent-color:var(--teal) }
  thead th:first-child { left:0; z-index:3 }
  tbody tr:nth-child(even) td { background:#fafcfc }
  tbody tr:has(th input:checked) :is(th,td) { background:#e7f3ef }
  td:focus-within { background:#fff !important; box-shadow:inset 0 0 0 2px var(--teal) }
  td textarea { display:block; resize:none; border:0; border-radius:0; padding:.3rem .35rem; width:12rem; min-width:9rem; max-width:22rem; min-height:1.8rem; background:transparent; color:inherit; font:inherit; line-height:1.4; overflow:hidden; overflow-wrap:anywhere }
  td textarea:focus { outline:none; overflow:auto; max-height:160px }
  .data-chart { display:grid; gap:.6rem; padding: 0 1rem 1rem }
  .data-bar { display:grid; grid-template-columns:minmax(5rem, 1fr) 3fr minmax(4rem, auto); gap:.5rem; align-items:center }
  .data-bar-track { position:relative; height:1.4rem; background:#86808028 }
  .data-bar-value { position:absolute; height:100%; background:var(--accent, #8e5d43) }
</style>
