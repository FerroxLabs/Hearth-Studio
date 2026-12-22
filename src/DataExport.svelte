<script lang="ts">
  import { onDestroy } from "svelte";
  import {
    chartCaptureDetails, chartPng, exportRows, groupedChartSvg, markdownTable, rebuildOmissions,
    serializeTable, snapshotCaption, snapshotChange, worksheetValues,
    type CapturedTableSnapshot, type DataExportKind, type DataInsertion, type DataPublication, type DataScope, type SnapshotInput,
  } from "./data/export";

  let { snapshot, capturedInput, currentInput, currentCount, currentSelectedCount, onRebuild, onClose, onPublish, onInsertSnapshot }: {
    snapshot: CapturedTableSnapshot;
    capturedInput: SnapshotInput;
    currentInput: SnapshotInput;
    currentCount: number;
    currentSelectedCount: number;
    onRebuild?(): CapturedTableSnapshot | undefined;
    onClose(): void;
    onPublish?: (args: DataPublication) => Promise<boolean>;
    onInsertSnapshot?: (args: DataInsertion) => void;
  } = $props();

  let scope = $state<DataScope>("view");
  let omitted = $state<number[]>([]);
  let format = $state<DataExportKind>("csv");
  let safe = $state(false);
  let busy = $state(false);
  let error = $state("");
  let keptInput = $state.raw<SnapshotInput>();
  let now = $state(Date.now());
  let alive = true;
  onDestroy(() => { alive = false; });
  $effect(() => {
    const timer = setInterval(() => now = Date.now(), 1000);
    return () => clearInterval(timer);
  });
  const rows = $derived(exportRows(snapshot, scope));
  const columns = $derived(snapshot.table.header.map((_, i) => i).filter(i => !omitted.includes(i)));
  const chartOutput = $derived(format === "svg" || format === "png");
  const caption = $derived(snapshotCaption(snapshot, scope, rows.length));
  const chartDetails = $derived(snapshot.chart ? chartCaptureDetails(snapshot.chart) : "");
  const svg = $derived(snapshot.chart ? groupedChartSvg(snapshot.chart) : "");
  const chartPreview = $derived(svg ? "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg) : undefined);
  const age = $derived(Math.max(0, Math.floor((now - snapshot.capturedAt) / 1000)));
  const change = $derived(snapshotChange(capturedInput, currentInput));
  const kept = $derived(change !== "none" && keptInput === currentInput);
  const needsChoice = $derived(change !== "none" && (!!snapshot.drill || !kept));
  const emptySelection = $derived(scope === "selected" && !rows.length);
  const unavailable = $derived(chartOutput ? !snapshot.chart : !columns.length || emptySelection);
  const canPublish = $derived(!needsChoice && !unavailable);
  const canInsert = $derived(change !== "source" && canPublish);

  function includeColumn(i: number, included: boolean) {
    if (i < (snapshot.drill?.required ?? 0)) return;
    omitted = included ? omitted.filter(j => j !== i) : [...omitted, i];
  }

  function rebuild() {
    const previous = snapshot;
    const next = onRebuild?.();
    if (!next) return;
    omitted = rebuildOmissions(previous, next, omitted);
    keptInput = undefined;
    now = Date.now();
    error = "";
  }

  function keepSnapshot() {
    if (change === "none") return;
    keptInput = currentInput;
    error = "";
  }

  function stillCurrent(started: CapturedTableSnapshot, input: SnapshotInput, allowed: boolean) {
    if (!alive || snapshot !== started || currentInput !== input || !allowed)
      throw new Error("The data or view changed during preparation. Review the snapshot again.");
  }

  async function publish() {
    if (!onPublish || busy || !canPublish) return;
    busy = true;
    error = "";
    const started = snapshot;
    const input = currentInput;
    try {
      const chosen = format;
      const name = started.name.replace(/\.[^.]+$/, "") + (chartOutput ? "-chart" : "") + "." + chosen;
      const content = chosen === "csv" || chosen === "tsv" ? serializeTable(started, rows, columns, chosen, safe)
        : chosen === "xlsx" ? worksheetValues(started, rows, columns) : chosen === "svg" ? svg : await chartPng(svg);
      stillCurrent(started, input, canPublish);
      if (await onPublish({ kind: chosen, name, content }) && alive && snapshot === started) onClose();
    } catch (failure) {
      error = failure instanceof Error ? failure.message : "Could not export this snapshot.";
    } finally { busy = false; }
  }

  async function insert(chart: boolean) {
    if (!onInsertSnapshot || busy || !canInsert) return;
    busy = true;
    error = "";
    const started = snapshot;
    const input = currentInput;
    try {
      const next = chart && started.chart
        ? { caption: started.chart.title + " · " + started.chart.scope + " · " + chartDetails, png: await chartPng(svg) }
        : { markdown: markdownTable(started, rows, columns), caption };
      stillCurrent(started, input, canInsert);
      onInsertSnapshot({ ...next, revision:started.revision });
      onClose();
    } catch (failure) {
      error = failure instanceof Error ? failure.message : "Could not prepare this snapshot.";
    } finally { busy = false; }
  }
</script>

<section class="export-options" aria-label="Data export">
  <header>
    <div class="export-title">
      <h2>Data export</h2>
      <p class="snapshot-age">{#if !chartOutput}{rows.length.toLocaleString()} rows · {columns.length} columns · {/if}Snapshot age: {age}s</p>
    </div>
    <button class="close-export" type="button" onclick={onClose} disabled={busy}>Close export</button>
  </header>
  {#if change !== "none"}
    <div class="snapshot-warning" class:kept>
      {#if snapshot.drill}
        <p role="status">The source or view changed. Return to the current pivot records to review them again.</p>
      {:else if change === "source"}
        <p role="status">The source changed. Rebuild to insert or export the current revision. {kept ? "Keeping the captured snapshot." : "Keep the snapshot to export captured revision " + snapshot.revision + "."}
          Current revision: {currentInput.revision}{#if currentInput.table} · Current view: {currentCount} {currentCount === 1 ? "row" : "rows"}{/if}.</p>
        <button type="button" onclick={rebuild} disabled={busy || !currentInput.table}>Rebuild</button>
        {#if !kept}<button type="button" onclick={keepSnapshot} disabled={busy}>Keep snapshot</button>{/if}
      {:else if change === "view"}
        <p role="status">{kept ? "Keeping the captured snapshot." : "The view changed. Rebuild or keep the captured snapshot before continuing."}
          Current view: {currentCount} {currentCount === 1 ? "row" : "rows"} · {currentSelectedCount} selected in view.</p>
        <button type="button" onclick={rebuild} disabled={busy}>Rebuild</button>
        {#if !kept}<button type="button" onclick={keepSnapshot} disabled={busy}>Keep snapshot</button>{/if}
      {/if}
    </div>
  {/if}
  <fieldset disabled={busy}>
    <div class="export-fields">
      <label class="export-field">Format
        <select aria-label="Format" bind:value={format}>
          <option value="csv">CSV</option><option value="tsv">TSV</option><option value="xlsx">Excel worksheet (XLSX)</option>
          {#if snapshot.chart || chartOutput}
            <option value="svg" disabled={!snapshot.chart}>Chart SVG</option><option value="png" disabled={!snapshot.chart}>Chart PNG</option>
          {/if}
        </select>
      </label>
      {#if !chartOutput && !snapshot.drill}
        <label class="export-field">Rows to export
          <select aria-label="Rows to export" bind:value={scope}>
            <option value="full">Full dataset</option>
            <option value="view">Current view (filters and sort)</option>
            <option value="selected" disabled={scope !== "selected" && !exportRows(snapshot, "selected").length}>Selected rows in this view</option>
          </select>
        </label>
      {/if}
    </div>
    {#if chartOutput && snapshot.chart}
      <p class="snapshot-caption">{snapshot.chart.title} · {snapshot.chart.scope} · {chartDetails}</p>
      <img src={chartPreview} alt={snapshot.chart.title + ". " + snapshot.chart.scope + ". " + chartDetails} />
    {:else if chartOutput}
      <p class="snapshot-caption">{snapshotCaption(snapshot, "view", snapshot.visible.length)}</p>
      <p class="field-warning" role="status">This snapshot has no chart. Choose a table format to continue.</p>
    {:else}
      {#if snapshot.drill}
        <p>All {rows.length} contributing records across every page.</p>
      {/if}
      <p class="snapshot-caption" aria-live="polite">{caption}</p>
      <div class="export-inspection">
        <details><summary>Columns · {columns.length} selected</summary>
          {#if snapshot.drill}<p>Record evidence is required. Uncheck source columns to omit them.</p>{/if}
          <div class="column-list">
          {#each snapshot.table.header as field, i}
            <label><input type="checkbox" checked={!omitted.includes(i)} disabled={i < (snapshot.drill?.required ?? 0)} onchange={event => includeColumn(i, event.currentTarget.checked)} /> {field.value}</label>
          {/each}
          </div>
        </details>
        {#if columns.length}
          <details>
            <summary>Preview {Math.min(rows.length, 5)} rows</summary>
            <div class="preview">
              <table>
                <thead><tr>{#each columns as index}<th scope="col">{snapshot.table.header[index].value}</th>{/each}</tr></thead>
                <tbody>
                  {#each rows.slice(0, 5) as entry (entry.index)}
                    <tr>{#each columns as index}<td>{entry.row[index].value}</td>{/each}</tr>
                  {/each}
                </tbody>
              </table>
            </div>
            {#if onInsertSnapshot}<p>Markdown tables display line breaks in cells as spaces.</p>{/if}
          </details>
        {/if}
      </div>
      {#if emptySelection}<p class="field-warning" role="status">No selected rows in this snapshot. Choose a row scope or select rows and rebuild.</p>{/if}
      <div class="spreadsheet-options" class:field-warning={format!=="xlsx"&&!safe}>
        {#if format === "xlsx"}
          <p>Values only. Formula-like cells, identifiers, leading zeroes and ISO dates are exported as text. Numeric cells may display in Excel’s default formatting.</p>
        {:else}
        <label><input type="checkbox" bind:checked={safe} /> Prefix formula-like text for spreadsheets</label>
        {#if safe}<p>Formula-like text receives an apostrophe. Valid signed numbers keep their original value.</p>
        {:else}<p>Opening untrusted values in a spreadsheet can activate formulas. Use spreadsheet protection if needed.</p>{/if}
        {/if}
      </div>
    {/if}
  </fieldset>
  <footer>
    {#if onPublish}
      <button class="publish-action" type="button" onclick={publish} disabled={busy || !canPublish}>{change === "source" ? "Export captured revision…" : "Export…"} </button>
    {/if}
    {#if onInsertSnapshot}
      {#if chartOutput}<button type="button" onclick={() => insert(true)} disabled={busy || !canInsert}>Insert chart in document</button>
      {:else}<button type="button" onclick={() => insert(false)} disabled={busy || !canInsert}>Insert table in document</button>{/if}
    {/if}
  </footer>
  {#if error}<p class="field-warning" role="alert">{error}</p>{/if}
</section>

<style>
  .export-options {
    box-sizing:border-box; width:calc(100% - 2rem); max-width:52rem; margin:1rem auto;
    background:white; color:var(--ink); border:1px solid var(--line); border-radius:10px; overflow-wrap:anywhere;
  }
  header, footer { display:flex; flex-wrap:wrap; gap:.65rem; align-items:center; padding:.85rem 1rem }
  header { justify-content:space-between; border-bottom:1px solid var(--line); background:#f8fafb; border-radius:10px 10px 0 0 }
  h2 { font-size:1.15rem; line-height:1.2; margin:0; font-weight:650 }
  .snapshot-age { color:var(--muted); font-size:.8rem; margin:.25rem 0 0 }
  button { min-height:34px; padding:.4rem .8rem; border:1px solid var(--line); color:var(--teal); background:white; font-weight:600; text-align:center }
  button:hover:enabled { background:var(--light-teal); border-color:var(--teal) }
  .close-export { font-size:.85rem; color:var(--muted); border-color:transparent; background:transparent }
  fieldset { margin:0; border:0; padding:1rem; min-width:0; display:grid; gap:.75rem }
  .export-fields, .export-inspection { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%, 15rem),1fr)); gap:.65rem; align-items:start; min-width:0 }
  .export-field { display:grid; gap:.35rem; font-weight:600; min-width:0 }
  select { width:100%; min-width:0; border:1px solid var(--line); border-radius:6px; padding:.55rem .6rem; background:white; font-weight:400 }
  .snapshot-caption { padding:.65rem .75rem; background:var(--panel); border-radius:6px; font-size:.85rem; color:var(--muted); line-height:1.45 }
  details { min-width:0; border:1px solid var(--line); border-radius:6px; overflow:hidden }
  summary { cursor:pointer; padding:.65rem .75rem; font-weight:600; color:var(--teal) }
  summary:focus-visible { outline:2px solid var(--teal); outline-offset:-3px }
  details[open] summary { border-bottom:1px solid var(--line); background:#f8fafb }
  details p { padding:.45rem .75rem; font-size:.85rem; color:var(--muted) }
  .column-list { max-height:12rem; overflow:auto; padding:.45rem .75rem; display:grid; gap:.35rem }
  .column-list label, .spreadsheet-options label { display:flex; align-items:baseline; gap:.4rem; min-width:0 }
  input[type="checkbox"] { accent-color:var(--teal); flex-shrink:0 }
  .spreadsheet-options { border:1px solid var(--line); border-radius:6px; padding:.65rem .75rem; font-size:.85rem; line-height:1.45 }
  .spreadsheet-options label { font-weight:600; margin-bottom:.3rem }
  .field-warning, .snapshot-warning { background:#fff5e8; border:1px solid #e7caa6; color:#713b0f; border-radius:6px; padding:.65rem .75rem; line-height:1.45 }
  .snapshot-warning { margin:.75rem 1rem 0; font-size:.85rem }
  .snapshot-warning.kept { background:var(--light-teal); border-color:#b9d6ce; color:#145449 }
  .snapshot-warning button { margin:.5rem .35rem 0 0 }
  p { margin:0 }
  .preview { overflow:auto; max-height:12rem }
  table { border-collapse:collapse; font-size:.85rem }
  th, td { padding:.35rem .6rem; border:1px solid var(--line); white-space:pre-wrap; text-align:left }
  th { background:var(--panel); font-weight:600 }
  img { max-width:100%; max-height:20rem; object-fit:contain; object-position:left top }
  footer { border-top:1px solid var(--line); justify-content:flex-end; background:#f8fafb; border-radius:0 0 10px 10px }
  footer button { flex:0 1 auto; max-width:100% }
  .publish-action { background:var(--teal); border-color:var(--teal); color:white; min-width:min(8rem,100%) }
  .publish-action:hover:enabled { background:#066259; color:white }
  .export-options > .field-warning { margin:.75rem 1rem }
</style>
