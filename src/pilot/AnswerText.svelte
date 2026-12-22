<script lang="ts">
  import {answerBlocks, answerInline, answerSubtitle, type AnswerContext} from './answer-blocks'
  let {answer, kind, context}: {answer:string; kind:string; context:AnswerContext} = $props()
  const blocks = $derived(answerBlocks(answer))
  const structured = $derived(blocks.some(block => block.kind !== 'plain'))
  const lineText = (text: string) => text.replace(/[\r\n]+$/, '')
</script>

{#snippet inline(text: string)}{#each answerInline(text) as span}{#if span.kind === 'bold'}<span class="marker" aria-hidden="true">**</span><strong>{span.text.slice(2,-2)}</strong><span class="marker" aria-hidden="true">**</span>{:else}{span.text}{/if}{/each}{/snippet}

<small class="answer-context">{answerSubtitle(kind, context)}</small>
{#if !structured}
  <pre class="answer-prose">{@render inline(answer)}</pre>
{:else}
  <div class="answer-blocks">
    {#each blocks as block}
      {#if block.kind === 'heading'}
        {@const prefix=block.text.match(/^ {0,3}#{1,6}[ \t]+/)?.[0]??''}
        <h4><span class="marker" aria-hidden="true">{prefix}</span>{@render inline(lineText(block.text).slice(prefix.length))}</h4>
      {:else if block.kind === 'list'}
        <ul>{#each block.items as item}
          {@const prefix=item.match(/^ {0,3}[-+*][ \t]+/)?.[0]??''}
          <li class:bullet={!!prefix}><span class="marker" aria-hidden="true">{prefix}</span>{@render inline(lineText(item).slice(prefix.length))}</li>
        {/each}</ul>
      {:else if block.kind === 'code'}
        <pre class="answer-code">{block.text}</pre>
      {:else}
        <pre class="answer-prose">{@render inline(block.text)}</pre>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .answer-context { display:block; color:var(--muted); font-size:12px; font-weight:600; }
  .answer-blocks { display:grid; grid-template-columns:minmax(0,1fr); gap:.65rem; min-width:0; }
  .answer-prose, h4, li { white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.55; margin:0; }
  .answer-prose { font:inherit; line-height:1.55; }
  .answer-blocks .answer-prose { max-height:none; overflow:visible; }
  .marker { display:none }
  h4 { font-size:1.1em; font-weight:650; margin-top:.4rem; letter-spacing:-.015em }
  li.bullet { list-style:disc; text-indent:0; padding-left:2px; margin-left:1.2em }
  li.bullet::marker { color:var(--teal) }
  ul { display:grid; gap:.45rem; list-style:none; margin:0; padding:0; }
  li { padding-left:1.05em; text-indent:-1.05em; }
  .answer-code { max-width:100%; min-width:0; max-height:24rem; box-sizing:border-box; overflow:auto; white-space:pre; font:12px/1.5 ui-monospace,monospace; overflow-wrap:normal; background:var(--panel); border:1px solid var(--line); border-radius:6px; padding:9px; margin:0; }
</style>
