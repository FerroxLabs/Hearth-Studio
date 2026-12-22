<script lang="ts">
  import AnswerText from './AnswerText.svelte'
  import LocalInsights from './LocalInsights.svelte'
  import UsageReceipt from './UsageReceipt.svelte'
  import {onMount} from 'svelte'
  import {CheckCircle2} from '@lucide/svelte'
  import type {CopilotResult} from '../results'
  import {amount} from '../data/format-aggregate'
  let {result,edit,columnNames=[]}:{result:CopilotResult;edit:(compare:boolean)=>void;columnNames?:readonly string[]}=$props()
  const totals=$derived(result.request.totals!)
  const preview=$derived(totals.preview)
  const state=$derived(result.unavailable?'outage':!result.generated?'offline':result.withheld?'withheld':result.unsupported?'unsupported':'accepted')
  let heading:HTMLHeadingElement
  onMount(()=>{
    const panel=heading.closest('.copilot')
    if(panel)panel.scrollTop=0
  })
</script>

<section class="aggregate-result copilot-card" aria-label="Column results">
  <div class="source"><CheckCircle2 size={14}/> Calculated locally</div>
  <h3 bind:this={heading}>{preview.count.toLocaleString()} of {totals.sourceCount.toLocaleString()} rows</h3>
  <small>{result.request.name}{totals.filter?' · Filter: '+totals.filter:''}</small>
  {#each preview.fields as field}
    {@const unit=field.unit || (field.unitHint==='USD from column name'?'USD':undefined)}
    <div class="measure">
      <strong>{field.name}</strong>
      {#if field.total!==undefined}
        <small class="total-label">Total</small>
        <div class="total">{amount(field.total,unit)}</div>
        {#if field.unitHint}<small>{field.unitHint}</small>{/if}
        <dl>
          {#if field.mean!==undefined}<div><dt>Mean per row</dt><dd>{amount(field.mean,unit)}</dd></div>{/if}
          {#if field.median!==undefined}<div><dt>Median</dt><dd>{amount(field.median,unit)}</dd></div>{/if}
          {#if field.min!==undefined}<div><dt>Minimum</dt><dd>{amount(field.min,unit)}</dd></div>{/if}
          {#if field.max!==undefined}<div><dt>Maximum</dt><dd>{amount(field.max,unit)}</dd></div>{/if}
        </dl>
      {:else}
        <p>{field.reason}</p>
      {/if}
      <small>{field.populated.toLocaleString()} filled · {(preview.count-field.populated).toLocaleString()} missing</small>
    </div>
  {/each}
  <LocalInsights {preview} {columnNames}/>
  {#if result.request.question && (result.generated || !totals.comparison || result.request.question !== 'What stands out?')}<p class="question">{result.request.question}</p>{/if}
  <div data-answer-state={state}>
    {#if state==='accepted'}
      <strong>AI interpretation</strong>
      <div class="interpretation"><AnswerText answer={result.answer} kind={result.request.kind} context="table"/></div>
    {:else if state==='withheld' || state==='unsupported'}
      <strong>What the figures support</strong>
      <p>Hearth could not verify the explanation against the reviewed totals. Use the local results above to assess this selection. Trends and causes need additional evidence.</p>
    {:else if state==='outage'}
      <strong>Local results are still available</strong>
      <p>The provider did not return a usable answer. Local totals remain available above for complete, compatible measures. You can edit columns or review the summary again.</p>
    {:else}
      <p>No data was sent. {totals.comparison?'The spread was calculated on this device.':'A total alone cannot show whether a few large values dominate.'}</p>
    {/if}
  </div>
  <div class="actions">
    {#if !totals.comparison && preview.fields.some(f=>f.total!==undefined)}
      <button class="primary" onclick={()=>edit(true)}>Check spread locally</button>
    {/if}
    <button onclick={()=>edit(false)}>Edit columns</button>
  </div>
  <UsageReceipt {result}/>
  <details>
    <summary>Calculation details</summary>
    <p>All rows in this scope were checked. For complete measures, the mean divides the total by the number of records and is rounded for display. Median and range stay on this device.</p>
    <small>{preview.excluded} columns excluded · Revision {result.request.revision}</small>
    {#if result.provider}<p>{result.provider} · {result.model}</p>{/if}
    <pre>{result.request.text}</pre>
    {#if state==='accepted' && result.quotes.length}
      <strong>Quote verified · Check interpretation</strong>
      {#each result.quotes as quote}<blockquote>{quote}</blockquote>{/each}
    {/if}
  </details>
</section>

<style>
  .aggregate-result { font-size:13px; font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
  .source { display:flex;gap:5px;align-items:center;color:var(--teal);font-weight:600;font-size:12px;margin-bottom:8px }
  .aggregate-result h3 { font-size:16px;letter-spacing:-.02em;margin:0 }
  small {color:var(--muted);font-size:12px}
  .measure {padding:11px 12px;background:#edf6f4;border-radius:9px;margin:12px 0}
  .measure strong {font-size:12px;color:#315955}
  .total-label {display:block;margin-top:5px}
  .total {font-size:clamp(18px,1.6vw,25px);color:#11584e;font-weight:700;letter-spacing:-.04em}
  dl {margin:8px 0}
  dl div {display:flex;flex-wrap:wrap;justify-content:space-between;gap:5px;padding:3px 0}
  dd {margin:0;font-weight:600}
  .aggregate-result .question {border-left:3px solid #90bab4;padding-left:9px;font-weight:600;margin:12px 0}
  .interpretation {margin-top:6px}
  .actions {display:flex;gap:6px;flex-wrap:wrap;margin:12px 0}
  .actions button {border:1px solid var(--line);font-weight:600;flex:auto}
  details {border-top:1px solid var(--line);padding-top:9px}
  summary {cursor:pointer;color:var(--teal);font-weight:600}
  .aggregate-result pre,blockquote {font-size:12px;color:var(--muted);margin:7px 0}
</style>
