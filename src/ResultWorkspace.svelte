<script lang="ts">
  import AnswerText from './pilot/AnswerText.svelte'
  import UsageReceipt from './pilot/UsageReceipt.svelte'
  import { forecastSeries, formatSum } from './data/analysis';
  import { needsSpreadsheetEscape, resultText, resultCsv, resultMarkdown, resultTable, type CopilotResult, type Preset, type ResultTable } from './results';

  let { result, current, canInsert, onEvidence, onReturn, onDraft, onInsert, onRewrite }: {
    result: CopilotResult; current: boolean; canInsert: boolean;
    onEvidence: (quote: string) => void; onReturn: () => void;
    onDraft: (csv: string) => void; onInsert: (text: string) => void; onRewrite: (text: string) => void;
  } = $props();

  let preset = $state<Preset>('Tasks');
  let edits = $state<Record<string, string>>({});
  let excluded = $state<number[]>([]);
  let status = $state('');
  const isTable = $derived(result.request.fileKind === 'csv' || result.request.fileKind === 'tsv');
  const forecast = $derived.by(() => {
    if (!isTable || result.generated || result.request.kind !== 'Extrapolate') return null;
    const series = forecastSeries(result.request.text, result.request.fileKind);
    if (typeof series === 'string') return null;
    const points = [...series.observed, ...series.estimates];
    let low = 0, high = 0;
    for (const { value } of points) {
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
    if (high === low) high = 1;
    const coords = points.map(({ value }, i) => ({
      x: 600 * i / (points.length - 1),
      y: (high - value) / (high - low) * 160,
    }));
    const observed = coords.slice(0, series.observed.length);
    const estimates = coords.slice(series.observed.length - 1);
    const line = (part: typeof coords) => part.map(p => p.x + ',' + p.y).join(' ');
    return { series, low, high, observed: line(observed), estimates: line(estimates), markers: estimates.slice(1) };
  });
  const tableState = $derived.by(() => {
    try { return { table: resultTable(result, preset), error: '' }; }
    catch (error) { return { table: null, error: error instanceof Error ? error.message : String(error) }; }
  });
  const exported = $derived(tableState.table ? materialize(tableState.table) : null);
  const spreadsheetText = $derived(exported && [exported.headers, ...exported.rows.map(row => row.values)]
    .some(row => row.some(needsSpreadsheetEscape)));
  const editKey = (row: number, col: number) => preset + ':' + row + ':' + col;
  const displayed = (row: number, col: number, value: string) => edits[editKey(row, col)] ?? value;

  function materialize(table: ResultTable): ResultTable {
    return {
      headers: table.headers.filter((_value, col) => !excluded.includes(col)),
      rows: table.rows.map((item, row) => ({
        ...item,
        values: item.values.flatMap((value, col) => excluded.includes(col) ? [] : [displayed(row, col, value)]),
      })),
    };
  }

  let evidenceOpen=$state(false)
  async function copy() {
    try {
      await navigator.clipboard.writeText(exported ? resultCsv(exported) : resultText(result));
      status = 'Copied.';
    } catch {
      status = 'Could not copy the result.';
    }
  }
</script>

<section class="result-workspace" aria-label={result.request.kind + ' result'}>
  <header>
    <div>
      <h2>{result.request.kind} result</h2>
      <p>{result.request.name} · {result.request.label} · Revision {result.request.revision}</p>
      <p>{result.generated ? 'Generated interpretation' : 'Local calculation'}</p>
    </div>
    <button disabled={!current} onclick={onReturn}>Return to source</button>
  </header>
  {#if result.request.sources}
    <details><summary>Included documents</summary>
      <ul>{#each result.request.sources as source}<li>{source.name} · Revision {source.revision}</li>{/each}</ul>
    </details>
  {/if}
  {#if forecast}
    {@const series = forecast.series}
    <figure class="forecast-chart">
      <figcaption>Linear estimate if the trend continues · {series.field}</figcaption>
      <div class="forecast-key"><span>Observed</span><span>Estimate</span></div>
      <div class="forecast-plot">
        <div class="forecast-scale" aria-hidden="true">
          <span>{formatSum(forecast.high, series.units)}</span>
          <span>{formatSum((forecast.high + forecast.low) / 2, series.units)}</span>
          <span>{formatSum(forecast.low, series.units)}</span>
        </div>
        <svg viewBox="-6 -8 612 176" preserveAspectRatio="none" role="img" aria-label="Observed values and three estimates">
          <desc>{series.field} from {series.observed[0].period} to {series.observed.at(-1)?.period}, followed by three estimates.</desc>
          <path d="M0 0H600 M0 80H600 M0 160H600" stroke="var(--line)" />
          <polyline class="observed" points={forecast.observed} stroke="var(--teal)" />
          <polyline class="estimates" points={forecast.estimates} stroke-dasharray="6 5" stroke="var(--orange)" />
          {#each forecast.markers as point}
            <circle cx={point.x} cy={point.y} r="4" fill="white" stroke="var(--orange)" stroke-width="2" />
          {/each}
        </svg>
        <div class="forecast-periods" aria-hidden="true">
          <span>{series.observed[0].period}</span><span>{series.estimates.at(-1)?.period}</span>
        </div>
      </div>
      <ul class="forecast-values" aria-label="Next three estimates">
        {#each series.estimates as point}
          <li>{point.period} <strong>{formatSum(point.value, series.units)}</strong></li>
        {/each}
      </ul>
    </figure>
    <p>Held-out absolute error: {formatSum(series.error, series.units)}. Least-squares line with intercept and equally spaced periods. Values rounded to two decimal places.</p>
    <details><summary>Observed values and calculation</summary><pre>{result.answer}</pre></details>
  {:else if result.request.kind !== 'Extract' || result.generated}
    {#if result.request.kind==='Analyze' && !result.generated}
      <pre class="analysis-report">{#each result.answer.split('\n') as line,i}<span class:metric={i===0 || line.includes(' total: ')}>{line}</span>{/each}</pre>
    {:else if result.generated && !result.withheld}
      <AnswerText answer={result.answer} kind={result.request.kind} context={isTable?'table':result.request.styleOnly||result.rewrite?'writing':'document'}/>
    {:else}
      <pre>{result.answer}</pre>
    {/if}
    {#if result.rowEvidence?.length}
      <details bind:open={evidenceOpen}>
        <summary>Source row lists ({result.rowEvidence.length})</summary>
        {#if evidenceOpen}
          {#each result.rowEvidence as list,i}
            <details><summary>List {i+1} · {list.slice(0,100).split('\n')[0]}</summary><pre>{list}</pre></details>
          {/each}
        {/if}
      </details>
    {/if}
  {/if}
  {#if result.generated && result.quotes.length && !result.withheld}<small>Quote verified · Check interpretation</small>{/if}
  <UsageReceipt {result}/>
  {#if result.unsupported && !result.withheld}<p role="status">Some claims have no verified citation.</p>{/if}
  {#if !current}<p role="status">The captured revision is unavailable. Run the action again for updated results.</p>{/if}
  {#if tableState.error}<p role="alert">{tableState.error}</p>{/if}
  {#if tableState.table}
    {#if !isTable}
      <label>Extract <select bind:value={preset}>
        <option value="Tasks">Tasks</option><option value="People">People</option>
        <option value="Dates">Dates</option><option value="Amounts">Amounts</option>
      </select></label>
    {/if}
    {#if tableState.table.rows.length}
      {#if isTable}
        <details><summary>Result columns</summary><div class="result-actions">
          {#each tableState.table.headers as heading, col}
            <label><input type="checkbox" checked={!excluded.includes(col)}
              disabled={!excluded.includes(col) && excluded.length === tableState.table.headers.length - 1}
              onchange={event => excluded = event.currentTarget.checked ? excluded.filter(index => index !== col) : [...excluded, col]}/>
              {heading}
            </label>
          {/each}
        </div></details>
      {/if}
      <div class="result-grid">
        <table>
          <thead><tr>{#each tableState.table.headers as heading, col}{#if !excluded.includes(col)}<th scope="col">{heading}</th>{/if}{/each}{#if !isTable}<th scope="col">Evidence</th>{/if}</tr></thead>
          <tbody>
            {#each tableState.table.rows as item, row}
              <tr>
                {#each item.values as value, col}
                  {#if !excluded.includes(col)}<td>
                    <input aria-label={tableState.table.headers[col] + ' row ' + (row + 1)} value={displayed(row, col, value)}
                      oninput={event => edits[editKey(row, col)] = event.currentTarget.value}/>
                    {#if displayed(row, col, value) !== value}<small>Edited</small>{/if}
                  </td>{/if}
                {/each}
                {#if !isTable}<td>{#if item.quote}<button disabled={!current} onclick={() => onEvidence(item.quote!)}>Show source</button>{/if}</td>{/if}
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
      {#if spreadsheetText}<p>Spreadsheet formula-like values will be prefixed with an apostrophe in the CSV.</p>{/if}
    {:else}
      <p>No matches in the captured scope.</p>
    {/if}
  {/if}
  {#if !result.withheld}
  <div class="result-actions">
    <button disabled={!!tableState.table && !tableState.table.rows.length} onclick={copy}>Copy</button>
    {#if exported?.rows.length}
      <button onclick={() => onDraft(resultCsv(exported!))}>New CSV draft</button>
      <button disabled={!canInsert} onclick={() => onInsert(resultMarkdown(exported!))}>Review table insertion</button>
    {:else if !tableState.table && !tableState.error}
      {#if result.rewrite}<button disabled={!canInsert} onclick={() => onRewrite(result.rewrite!)}>Review edit</button>{/if}
      <button disabled={!canInsert} onclick={() => onInsert(resultText(result))}>Review insertion</button>
    {/if}
  </div>
  {/if}
  <p aria-live="polite">{status}</p>
  {#if result.quotes.length}
    <details><summary>Source passages</summary><ul>
      {#each result.quotes as quote}
        {@const cited = result.citations?.filter(entry => entry.quote === quote)}
        <li>
          {#if cited?.length}<strong>{cited.map(entry => entry.claim).join(' · ')}</strong>{/if}
          <button disabled={!current} onclick={() => onEvidence(quote)}>{quote}</button>
        </li>
      {/each}
    </ul></details>
  {/if}
</section>

<style>
  .result-workspace { display:grid; gap:1rem; max-width:72rem; padding:clamp(1rem,4vw,3rem); margin:auto; }
  header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:start; gap:.5rem; }
  h2, p, pre { margin:0; }
  pre { overflow-wrap:anywhere; white-space:pre-wrap; font:inherit; }
  .analysis-report { min-width:0; border:1px solid var(--line); border-radius:var(--panel-radius); overflow:hidden; font-variant-numeric:tabular-nums; }
  .analysis-report span { display:block; padding:8px 13px; line-height:1.5; border-bottom:1px solid #edf0f2 }
  .analysis-report .metric { padding:12px 13px; color:#134d47; background:var(--light-teal); font-weight:650 }
  .result-workspace { min-width:0; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere }
  header button { color:var(--teal); background:white; border:1px solid var(--line); padding:6px 10px; font-weight:600 }
  header button:hover { background:var(--light-teal) }
  header p { color:var(--muted);font-size:12px }
  .forecast-chart { margin:0; display:grid; gap:.75rem; font-variant-numeric:tabular-nums; }
  figcaption { font-weight:650; overflow-wrap:anywhere; }
  .forecast-key, .forecast-periods, .forecast-values, .forecast-scale { display:flex; justify-content:space-between; color:var(--muted); }
  .forecast-key { justify-content:start; gap:1.4rem; }
  .forecast-key span::before { content:''; display:inline-block; vertical-align:middle; margin-right:.45rem; width:1.8rem; border-top:3px solid var(--teal); }
  .forecast-key span + span::before { border-top:3px dashed var(--orange); }
  .forecast-plot { display:grid; grid-template-columns:auto minmax(0,1fr); gap:.25rem .5rem; }
  .forecast-scale { flex-direction:column; text-align:right; overflow-wrap:anywhere; max-width:9rem; }
  .forecast-periods { grid-column:2; flex-wrap:wrap; }
  .forecast-plot svg { width:100%; height:13rem; }
  polyline { fill:none; stroke-width:3; stroke-linejoin:round; vector-effect:non-scaling-stroke; }
  .forecast-values { list-style:none; margin:0; padding:.75rem; gap:.5rem; flex-wrap:wrap; background:var(--panel); border-radius:6px; }
  .forecast-values strong { color:var(--ink); padding-left:.25rem; }
  .result-grid { overflow:auto; }
  table { border-collapse:collapse; width:100%; }
  th, td { border:1px solid var(--line); padding:.45rem; text-align:left; vertical-align:top; }
  td input { width:100%; min-width:9rem; }
  small { display:block; }
  li button { white-space:normal; text-align:left; }
  .result-actions { display:flex; flex-wrap:wrap; gap:.5rem; }
</style>
