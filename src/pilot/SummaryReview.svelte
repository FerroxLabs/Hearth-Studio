<script lang="ts">
  import {amount} from '../data/format-aggregate'
  import {onMount} from 'svelte'
  import {ArrowUpRight, ShieldCheck} from '@lucide/svelte'
  import type {AggregatePreview} from '../data/analysis-brief'
  import type {ResultRequest} from '../results'

  let {preview,request,sourceCount,filter,destination,model,bytes,limit,outputLimit,local,allow,cancel}:{
    preview:AggregatePreview;request:ResultRequest;sourceCount:number;filter?:string
    destination:string;model:string;bytes:number;limit:number;outputLimit:number;local:boolean
    allow:()=>void;cancel:()=>void
  }=$props()
  let title:HTMLHeadingElement
  onMount(()=>{
    title.focus({preventScroll:true})
    const panel=title.closest('.copilot')
    if(panel)panel.scrollTop=0
  })

</script>

<section class="summary-review" aria-labelledby="review-summary-heading">
  <h3 id="review-summary-heading" tabindex="-1" bind:this={title}>Review summary</h3>
  <div class="filename">{request.name}</div>
  <div class="sheet">
    <div class="scope">
      <strong>{preview.count.toLocaleString()} of {sourceCount.toLocaleString()} rows</strong>
      {#if filter}<span>Filter · {filter}</span>{/if}
    </div>
    <div class="metrics" class:many={preview.fields.length>1}>
      {#each preview.fields as field}
        <div class="metric">
          <strong>{field.name}</strong>
          {#if field.total!==undefined}
            <div class="amount">{amount(field.total,field.unit || (field.unitHint ? 'USD' : undefined))}</div>
            {#if field.unitHint}<small>{field.unitHint}</small>{/if}
          {:else}
            <div class="unavailable">{field.reason || 'No total available'}</div>
          {/if}
          {#if field.populated!==preview.count}<small>{(preview.count-field.populated).toLocaleString()} missing values</small>{/if}
        </div>
      {/each}
    </div>
    <div class="question">
      <strong>Your question</strong>
      <p>{request.question}</p>
    </div>
  </div>
  <div class="privacy">
    <ShieldCheck size={16}/>
    <div>No raw rows · {preview.excluded} {preview.excluded===1?'column':'columns'} excluded<br/>
      <small>{preview.scattered?'Row numbers omitted':'Includes source row numbers'}</small>
    </div>
  </div>
  <div class="route">
    <strong>{destination}</strong>
    <span>{model} · One request</span>
    <span>{bytes.toLocaleString()} of {limit.toLocaleString()} input bytes · Up to {outputLimit.toLocaleString()} output tokens</span>
    {#if !local}<span class="cost">Cost unknown. Your provider may charge.</span>{/if}
  </div>
  <details>
    <summary>Show exact text</summary>
    <pre>{request.text}</pre>
    <strong>Question</strong>
    <pre>{request.question}</pre>
  </details>
  <footer>
    <button class="cancel" onclick={cancel}>Cancel</button>
    <button class="primary" aria-label="Allow and run" onclick={allow}>Allow and run <ArrowUpRight size={15}/></button>
  </footer>
</section>

<style>
  .summary-review { overflow-wrap:anywhere; min-width:0; color:var(--ink) }
  .summary-review h3 { font-size:16px; letter-spacing:-.025em; margin:0 0 3px; outline:none }
  .filename, small, .route span { color:var(--muted); font-size:12px }
  .sheet { background:white; border:1px solid var(--line); border-radius:var(--panel-radius); box-shadow:var(--panel-shadow); overflow:hidden; margin-top:12px }
  .scope { padding:10px 13px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:4px; color:#16554e; background:var(--light-teal); font-size:12px }
  .scope span { font-weight:500 }
  .metrics { max-height:28vh; overflow:auto; scrollbar-gutter:stable }
  .metric,.question { padding:11px 13px }
  .metric + .metric,.question { border-top:1px solid #e5ebee }
  .metric strong,.question strong { color:var(--muted); font-size:12px; font-weight:600 }
  .amount { font-size:clamp(20px,1.72vw,26px); letter-spacing:-.035em; font-weight:700; font-variant-numeric:tabular-nums; color:#125e55; line-height:1.3; margin:3px 0 }
  .many .amount { font-size:19px }
  .unavailable { font-size:12px; margin-top:3px }
  .question p { white-space:pre-wrap; font-size:14px; margin:3px 0 0 }
  .privacy { display:flex; align-items:flex-start; gap:7px; margin:12px 0; color:#155c52; font-size:12px; font-weight:550 }
  .privacy small { font-weight:400 }
  .route { display:grid; gap:3px; padding:11px 0 8px; border-top:1px solid var(--line) }
  .route .cost { color:#80511c; margin-top:3px }
  summary { color:var(--teal); cursor:pointer; font-weight:600; padding:6px 0 }
  .summary-review pre { font:12px/1.55 ui-monospace,monospace; border:1px solid var(--line); border-radius:7px; padding:10px; background:white; white-space:pre-wrap; overflow-wrap:anywhere }
  footer { display:flex; align-items:center; justify-content:flex-end; gap:8px; position:sticky; bottom:0; background:#f5f8f9; padding:10px 0; margin-top:6px; border-top:1px solid var(--line); flex-wrap:wrap }
  footer button { padding:8px 12px; min-height:35px }
  button.primary { display:flex; align-items:center; justify-content:center; gap:4px; flex:1 }
  .cancel { background:white; border:1px solid var(--line) }
  .cancel:hover { background:#edf1f3 }
</style>
