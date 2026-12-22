<script lang="ts">
  import { baseline, blocked, check, forget, retain, saveMethod, replayMethod, reviewRenames, type CheckInput } from './scalar-check'
  import type { ScalarPlan } from '../data/scalar-plan'

  import {native,type KeptState} from '../shell-types'
  import {formatSum} from '../data/analysis'
  import {historyMessage} from './history-message'
  import {validateReplay} from './validate-replay'
  import {onMount,untrack} from 'svelte'
  let props: CheckInput = $props()
  let calculation = $state('count')
  let column = $state('')
  let group = $state('')
  let divisor = $state<number | undefined>(1)
  let error = $state('')
  let preview = $state.raw<ReturnType<typeof check>>()
  let changes = $state(0)
  const saved = $derived.by(()=>{ void changes; return baseline(props) })
  const reason = $derived(blocked(props))
  const name = $derived(props.path?.split(/[\\/]/).at(-1))
  const shown = $derived(preview?.result)
  let stored=$state.raw<KeptState>({state:'checking'})
  let confirmation=$state<'keep'|'replace'|'forget'|null>(null)
  let message=$state('')
  let methodName=$state('')
  let busy=$state(false)
  let serial=0
  let mapping=$state.raw<ReturnType<typeof reviewRenames>>()
  let choices=$state<string[]>([])
  let repeated=$state(false)
  let expanded=$state(false)
  function clearPrivate(){
    serial++
    message=''
    busy=false
    stored={state:'unavailable'}
    methodName=''
    reset()
  }
  onMount(()=>native.onSuspend?.(clearPrivate))
  onMount(()=>native.onHistoryChanged?.(clearPrivate))
  $effect(()=>{
    void props.tabKey;void props.token;void props.path;void props.revision
    const inspect=expanded && !!props.token && !!props.path
    untrack(()=>{
      clearPrivate()
      if(inspect){stored={state:'checking'};void storage('check')}
    })
    return ()=>{serial++}
  })
  async function storage(action:'check'|'resume'|'forget'|'keep'|'replace'){
    if(busy||!native.keptWork||!props.token)return
    const current=++serial
    busy=true
    try{
      const method=action==='keep'||action==='replace'?saveMethod(props,preview!,methodName):undefined
      const next=await native.keptWork(action,{path:props.path,token:props.token,id:stored.id,generation:stored.generation,method})
      if(current!==serial)return
      stored=next
      methodName=''
      reset()
      message=action==='replace'?'Baseline updated':action==='keep'?'Method saved':action==='forget'?'Method forgotten':''
    }catch(e){
      if(current===serial){clearPrivate();message=historyMessage(e)}
    }finally{if(current===serial)busy=false}
  }
  // Filter changes and local form edits invalidate pending reruns without
  // interrupting an unrelated native history transaction.
  let viewVersion=0
  async function replay(mapped=false){
    if(busy||reason||!stored.method||!expanded)return
    const fields=mapped?mapping:undefined
    if(mapped&&!fields)return
    if(!mapped)reset()
    const current=++serial,view=viewVersion,method=stored.method
    busy=true
    try{
      const valid=await validateReplay(stored,props.path,props.token)
      if(current!==serial)return
      if(!valid){
        clearPrivate()
        message='The file or saved method is no longer current. Reopen the file and review it again.'
        return
      }
      if(view!==viewVersion||reason||!expanded)return
      if(fields){
        preview=fields.run(props,choices)
        mapping=undefined
      }else{
        mapping=reviewRenames(props,method)
        if(mapping){
          choices=mapping.missing.map(()=>'')
          return
        }
        preview=replayMethod(props,method)
      }
      repeated=true
      error=''
    }catch(e){error=e instanceof Error?e.message:'Review the current dataset.'}
    finally{if(current===serial)busy=false}
  }
  function describe(plan: ScalarPlan) {
    const method = plan.op === 'sum' ? 'Sum of ' + plan.column + ' ÷ ' + plan.divisor : 'Count rows'
    return method + (plan.groupBy ? ' by ' + plan.groupBy : '')
  }
  function reset() { viewVersion++;mapping=undefined;choices=[];preview=undefined; error=''; confirmation=null; repeated=false }
  $effect(()=>{
    void props.tabKey; void props.revision; void props.path; void props.kind
    void props.overrides; void props.restricted
    reset()
  })
  function run(repeat=false) {
    reset()
    try {
      if (repeat) preview=check(props)
      else {
        if (calculation==='sum' && (!column || !divisor)) throw Error('Choose an amount column and positive integer divisor.')
        const groupBy=group || undefined
        preview=check(props,calculation==='sum' ? {op:'sum',column,divisor,groupBy} : {op:'count',groupBy})
      }
    } catch(e) { error=e instanceof Error ? e.message : 'Unable to run this check.' }
  }
  function keep() {
    if(!preview)return
    try { retain(props,preview); changes++; reset() }
    catch(e) { error=e instanceof Error ? e.message : 'Run this check again.' }
  }
</script>

<details class="scalar" bind:open={expanded}>
  <summary>Check totals</summary>
  <p><strong>{name}</strong> · All {props.table.rows.length} rows · Revision {props.revision} · Local only</p>
  {#if message}<p role="status">{message}</p>{/if}
  {#if props.token}
    {#if stored.state==='unavailable'}
      {#if !message}<p>Private history unavailable. Unlock your credential store or use a tab-only check.</p>{/if}
      <button onclick={()=>storage('check')}>Retry</button>
    {:else if stored.state==='none'}
      <small>No saved method</small>
    {:else if stored.id}
      {#if stored.state==='detached'}
        <p>This file was replaced. Its previous method cannot run here.</p>
      {:else if stored.pivot}
        <p>Open Pivot analysis to run this saved method.</p>
      {:else if stored.method}
        <p><strong>{stored.method.name}</strong> · {describe(stored.method.plan)}</p>
        <p>Saved baseline · {formatSum(stored.method.value,stored.method.units)} · {stored.method.count} rows</p>
        {#if mapping}
          <fieldset disabled={busy||!!reason}>
            <legend>Match renamed columns</legend>
            <small>Confirm the same meaning and units. This run leaves the saved method unchanged.</small>
            {#each mapping.missing as [old,type],i}
              <label>Replace {old} ({type})
                <select bind:value={choices[i]}>
                  <option value="">Choose column</option>
                  {#each mapping.added as [field,view]}
                    <option value={field} disabled={type!==view}>{field} ({view})</option>
                  {/each}
                </select>
              </label>
            {/each}
            <button class="primary" disabled={choices.includes('') || new Set(choices).size!==choices.length}
              onclick={()=>replay(true)}>Run with these columns</button>
            <button onclick={reset}>Cancel mapping</button>
          </fieldset>
        {:else}
          <button disabled={busy||!!reason} onclick={()=>replay()}>Run saved method</button>
        {/if}
      {:else}
        <small>{stored.state==='changed'?'Source changed · ':''}{new Date(stored.when!).toLocaleString()}</small>
        <button disabled={busy} onclick={()=>storage('resume')}>Resume saved method</button>
      {/if}
      {#if confirmation==='forget'}
        <p>Remove the saved method and baseline from this profile?</p>
        <button disabled={busy} onclick={()=>storage('forget')}>Confirm forget</button>
        <button disabled={busy} onclick={()=>confirmation=null}>Cancel</button>
      {:else}
        <button disabled={busy} onclick={()=>{reset();confirmation='forget'}}>Forget saved method</button>
      {/if}
    {/if}
  {/if}
  {#if saved}
    <p>Baseline · Revision {saved.revision} · {describe(saved.plan)} · {saved.formatted} ({saved.count} rows)</p>
    {#if saved.revision!==props.revision}
      <strong>Source changed</strong>
      <button disabled={!!reason} onclick={()=>run(true)}>Repeat check</button>
    {/if}
    <button onclick={()=>{forget(props.tabKey);changes++;reset()}}>Forget check</button>
  {/if}
  {#if reason}
    <p role="status">{reason}</p>
  {:else}
    <form oninput={reset} onsubmit={event=>{event.preventDefault();run()}}>
      <label>Calculation
        <select bind:value={calculation}><option value="count">Count rows</option><option value="sum">Sum</option></select>
      </label>
      {#if calculation==='sum'}
        <label>Amount column
          <select required bind:value={column}>
            <option value="">Choose column</option>
            {#each props.table.header as field}<option value={field.value}>{field.value}</option>{/each}
          </select>
        </label>
        <label>Divide by <input type="number" min="1" step="1" required bind:value={divisor}/></label>
      {/if}
      <label>Group totals by
        <select bind:value={group}>
          <option value="">None</option>
          {#each props.table.header as field}<option value={field.value}>{field.value}</option>{/each}
        </select>
      </label>
      <button type="submit" class="primary">Run check</button>
    </form>
  {/if}
  {#if shown && !reason}
    <p role="status">{describe(shown.plan)} · <strong>{shown.formatted}</strong> · {shown.count} rows
      {#if shown.delta} · Change {shown.delta.value>0?'+':''}{shown.delta.formatted} from {shown.delta.baseline}{/if}
    </p>
    {#if shown.groups.length}
      <ul>{#each shown.groups as entry}<li>{entry.label} · {entry.formatted} ({entry.count} rows)</li>{/each}</ul>
    {/if}
    <button onclick={keep}>{saved?'Use as new baseline':'Keep check for this tab'}</button>
    <small>Tab checks end when this tab closes. The file stays unchanged.</small>
    {#if props.token && (stored.state==='none'||(repeated&&stored.method))}
      {#if confirmation==='keep'||confirmation==='replace'}
        <label>Method name<input maxlength="80" bind:value={methodName}/></label>
        <p>Keep the method, field names and types, file fingerprints, row count and total encrypted in this profile until replaced or forgotten. Group labels and rows are excluded.</p>
        <button disabled={busy||!methodName.trim()} onclick={()=>storage(stored.id?'replace':'keep')}>{stored.id?'Confirm replacement':'Save privately'}</button>
        <button disabled={busy} onclick={()=>confirmation=null}>Cancel</button>
      {:else}
        <button disabled={busy} onclick={()=>{methodName=stored.method?.name??'';confirmation=stored.id?'replace':'keep'}}>{stored.id?'Review new baseline':'Save method…'}</button>
      {/if}
    {/if}
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
</details>
<style>
 .scalar{max-height:45vh;overflow:auto;flex-shrink:0;margin:.5rem 1rem;padding:.65rem;border:1px solid var(--line);border-radius:.5rem;overflow-wrap:anywhere}
 summary{cursor:pointer;color:var(--teal);font-weight:600}
 form{display:flex;gap:.75rem;flex-wrap:wrap;align-items:end;margin-block:.5rem}
 fieldset{min-width:0;margin-block:.5rem;border:1px solid var(--line)}
 label{display:grid;gap:.2rem;min-width:0}
 input{width:7rem}
 input[maxlength]{width:min(100%,24rem);min-width:0}
 select{max-width:100%}
 button{padding:6px 10px;border:1px solid var(--line)}
 small{display:block;color:var(--muted)}
 ul{max-height:10rem;overflow:auto}
</style>
