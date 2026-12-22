<script lang="ts">
  import type { AggregatePreview } from '../data/analysis-brief'
  import { localConcentration, localFollowUps, localInsights } from '../data/local-insights'

  let { preview, columnNames = [] }: { preview: AggregatePreview; columnNames?: readonly string[] } = $props()
  const concentration = $derived(localConcentration(preview))
  const insights = $derived(localInsights(preview))
  const followUps = $derived(localFollowUps(preview, columnNames))
</script>

{#if insights.length}
  <section class="local-insights" aria-label="Local observations">
    <h4>What stands out</h4>
    {#each insights as insight}
      {#if preview.fields.length > 1}<small>{insight.field}</small>{/if}
      {#each concentration.filter(item=>item.field===insight.field) as item}
        <p class="contribution"><strong>{item.text}</strong></p>
      {/each}
      <ul>
        {#each insight.observations as observation}
          <li>{observation}</li>
        {/each}
      </ul>
    {/each}
  </section>
{/if}

{#if followUps.length}
  <section class="follow-ups" aria-label="Suggested next questions">
    <h4>What to check next</h4>
    <ol>
      {#each followUps as question}
        <li>{question}</li>
      {/each}
    </ol>
    <small>Ideas based on available columns. Further analysis is needed.</small>
  </section>
{/if}

<style>
  .local-insights { margin: 12px 0; overflow-wrap: anywhere; }
  small { display: block; font-weight: 600; color: var(--muted); margin-top: 6px; }
  h4 { margin: 0; font-size: 14px; }
  .contribution {margin:8px 0; color:#17574f;line-height:1.5;font-variant-numeric:tabular-nums}
  .follow-ups { margin: 12px 0; border-top: 1px solid var(--line); padding-top:12px; overflow-wrap:anywhere; }
  ul, ol { padding-left: 18px; margin: 6px 0 10px; }
  li + li { margin-top: 4px; }
</style>
