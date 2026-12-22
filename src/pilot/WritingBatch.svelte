<script lang="ts">
  import type { Doc,Proposal } from '../shell-types'
  import type { Suggestion } from '../suggestions'
  import {captureWritingTarget} from '../editor/writing-review'
  let {doc,docs,items,onReview,composing}:{
    doc:Doc;docs:Doc[];items:Suggestion[];onReview:(proposal:Proposal)=>void;composing:boolean
  }=$props()
  let selected=$state<string[]>([])
  let error=$state('')
  const edits=$derived(items.flatMap(item=>!item.replacement?[]:[{
    id:String(item.offset),from:item.offset,to:item.offset+item.quote.length,
    expected:item.quote,insert:item.replacement,
  }]))
  const included=$derived(selected.filter(id=>edits.some(edit=>edit.id===id)))
  function review(){
    try{
      const prepare=captureWritingTarget(doc)
      const proposal=prepare(edits,included,()=>({docs,composing}),'style')
      onReview({...proposal,actor:'Local check'})
      error=''
    }catch(e){error=e instanceof Error?e.message:'Review the current passage again.'}
  }
</script>
{#if edits.length>1 && doc.mode!=='Read'}
  <details>
    <summary>Review local suggestions together</summary>
    {#each edits as edit,i (edit.id)}
      <label>
        <input type="checkbox" bind:group={selected} value={edit.id} aria-label={'Include change '+(i+1)}/>
        <span><del>{edit.expected}</del><br/><ins>{edit.insert}</ins></span>
      </label>
    {/each}
    {#if error}<p role="alert">{error}</p>{/if}
    <button class="primary" disabled={!included.length||composing} onclick={review}>Review selected changes</button>
  </details>
{/if}
<style>
  button.primary{color:white}
  summary{color:var(--teal);cursor:pointer}
  label{display:flex;gap:8px;align-items:flex-start;padding:8px 0;overflow-wrap:anywhere}
  ins{color:var(--teal)}
</style>
