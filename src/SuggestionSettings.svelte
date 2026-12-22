<script lang="ts">
  import {onMount} from 'svelte'
  import {native,type SuggestionFlags} from './shell-types'
  let {root,onBlocked}:{root?:string;onBlocked:(blocked:boolean)=>void}=$props()
  let flags=$state.raw<SuggestionFlags>()
  let preview=$state<'profile'|'vault'>()
  let failed=$state(false), busy=$state(false),open=$state(false)
  let serial=0
  function reset(){
    serial++
    flags=undefined;preview=undefined;open=false;busy=false
    onBlocked(true)
  }
  async function check(scope?:'profile'|'vault'){
    const current=++serial
    const before=flags
    busy=true;failed=false;preview=undefined
    onBlocked(true)
    try{
      const result=scope && before
        ? await native.suggestionMutes(before[scope]?'resume':'mute',{root,scope,generation:before.generation,confirm:true})
        : await native.suggestionMutes('check',{root})
      if(current!==serial)return
      flags=result
      onBlocked(result.profile||result.vault)
    }catch{
      if(current===serial){flags=undefined;failed=true}
    }finally{if(current===serial)busy=false}
  }
  onMount(()=>{
    void check()
    const stop=native.onSuspend?.(()=>{reset();failed=true})
    const restore=native.onHistoryChanged?.(()=>{reset();void check()})
    return ()=>{reset();stop?.();restore?.()}
  })
</script>
{#if failed}
  <small>Suggestions paused. Unlock your profile or refresh the vault.</small>
  <button onclick={()=>check()}>Retry suggestions</button>
{:else if flags}
  {#if flags.profile || flags.vault}
    <small>Suggestions muted for {flags.profile && flags.vault?'this profile and this vault':flags.profile?'this profile':'this vault'}.</small>
  {/if}
  <details bind:open ontoggle={e=>{if(!e.currentTarget.open)preview=undefined}}>
    <summary>Suggestion settings</summary>
    {#if busy}<small>Saving…</small>
    {:else if preview}
      {@const target=preview}
      <strong>{flags[target]?'Resume':'Mute'} for this {target}?</strong>
      <small>{target==='vault'?'Only this vault in this profile.':'All notes, tables and vaults in this profile.'}
        {flags[target]?'Other mute choices will still apply.':'Stays muted across restarts until you resume or clear saved work.'}
        Linked report warnings and manual commands stay available.</small>
      <button onclick={()=>check(target)}>{flags[target]?'Confirm resume':'Confirm mute'}</button>
      <button onclick={()=>preview=undefined}>Cancel</button>
    {:else}
      {#if root}<button onclick={()=>preview='vault'}>{flags.vault?'Resume':'Mute'} for this vault…</button>{/if}
      <button onclick={()=>preview='profile'}>{flags.profile?'Resume':'Mute'} for this profile…</button>
    {/if}
  </details>
{/if}
<style>
  summary,button{color:var(--teal);cursor:pointer}
  details,small,strong{display:block;margin:.4rem 0}
  button{padding:.35rem;text-align:left}
</style>
