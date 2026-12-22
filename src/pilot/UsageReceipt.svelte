<script lang="ts">
  import type {CopilotResult} from '../results'
  let {result}:{result:CopilotResult}=$props()
</script>
{#if result.generated && result.provider}
  <details class="receipt">
    <summary>Model and usage</summary>
    <dl>
      <div><dt>Requested</dt><dd>{result.model}</dd></div>
      <div><dt>Reported model</dt><dd>{result.reportedModel??'Not reported'}</dd></div>
      <div><dt>Input tokens</dt><dd>{result.usage?.input?.toLocaleString()??'Not reported'}</dd></div>
      <div><dt>Output tokens</dt><dd>{result.usage?.output?.toLocaleString()??'Not reported'}</dd></div>
    </dl>
    <small>Provider-reported values. No billing estimate.</small>
  </details>
{/if}
<style>
  .receipt { font-size:12px;margin:8px 0;color:var(--muted);overflow-wrap:anywhere }
  summary { color:var(--teal);font-weight:600;cursor:pointer;padding:3px 0 }
  dl { margin:5px 0 }
  dl div { display:flex;flex-wrap:wrap;justify-content:space-between;gap:5px;padding:3px 0 }
  dd { margin:0; color:var(--ink); font-variant-numeric:tabular-nums }
</style>
