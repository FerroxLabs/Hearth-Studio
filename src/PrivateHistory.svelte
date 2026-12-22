<script lang="ts">
  import {onMount,tick} from 'svelte'
  import {native,type Doc,type HistoryEntry} from './shell-types'
  import {historyMessage} from './pilot/history-message'
  let {doc,vaultNote}:{doc:Doc;vaultNote?:boolean}=$props()
  let entries=$state.raw<HistoryEntry[]>()
  let lease=''
  let section=$state<HTMLElement>()
  let busy=$state(false)
  let status=$state('')
  let blurred=$state(false)
  let serial=0
  let timer:ReturnType<typeof setTimeout>|undefined
  const target=$derived(doc.path && doc.token && doc.saved===doc.text && !vaultNote && !doc.importOrigin)
  function expire(){
    close()
    status='Private view closed. Check saved items again before continuing.'
  }
  function close(){
    serial++
    clearTimeout(timer)
    if(lease)void native.manageHistory?.('close',{lease}).catch(()=>{})
    lease=''
    entries=undefined
    status=''
    busy=false
  }
  onMount(()=>{
    const stop=native.onSuspend?.(close)
    return ()=>{stop?.();close()}
  })
  async function run(action:'list'|'remove'|'reconnect',entry?:HistoryEntry){
    if(!native.manageHistory||busy)return
    blurred=false
    const n=++serial
    busy=true
    status=''
    try{
      const result=await native.manageHistory(action,{handle:entry?.handle,...(target?{path:doc.path,token:doc.token}:{})})
      if(n!==serial||blurred){
        if(result&&'lease' in result)void native.manageHistory('close',{lease:result.lease}).catch(()=>{})
        if(n===serial)expire()
        return
      }
      if(!result)return
      if('entries' in result){
        entries=result.entries
        lease=result.lease
        timer=setTimeout(expire,120000)
        await tick()
        if(n===serial)section?.scrollIntoView({block:'start'})
      }else if(action==='remove'){
        entries=entries?.filter(row=>row.handle!==entry?.handle)
        status='Saved item removed.'
      }else{
        close()
        status='Reconnected. Return to the file to resume.'
      }
    }catch(error){
      if(n===serial){
        close()
        status=historyMessage(error)
      }
    }finally{if(n===serial)busy=false}
  }
</script>
<svelte:window onblur={()=>{blurred=true;if(entries&&!busy)expire()}} onfocus={()=>{blurred=false}}/>
{#if entries}
  <section hidden={blurred} bind:this={section} aria-label="Saved items">
    <button type="button" onclick={close}>Hide saved items</button>
    {#if !entries.length}<p>No saved items.</p>{/if}
    {#if entries.length && target}<p>Reconnect only an unchanged file renamed on the same disk. Close any vault first.</p>{/if}
    {#each entries as item (item.handle)}
      <article>
        <strong>{item.title || item.kind}</strong>
        <small>{item.kind} · {new Date(item.when).toLocaleString()} · {item.code}</small>
        {#if item.canReconnect && target && (item.kind==='Method'?/^(csv|tsv)$/:/^(md|markdown)$/).test(doc.kind)}
          <button type="button" disabled={busy} onclick={()=>run('reconnect',item)}>Reconnect to {doc.name}…</button>
        {/if}
        <button type="button" disabled={busy} onclick={()=>run('remove',item)}>Forget this item…</button>
      </article>
    {/each}
  </section>
{:else}
  <button type="button" disabled={busy} onclick={()=>run('list')}>Manage saved items…</button>
{/if}
{#if status}<p role="status">{status}</p>{/if}
<style>
  article{border-top:1px solid var(--line);padding:10px 0;overflow-wrap:anywhere}
  article small{display:block;margin:5px 0}
  button{white-space:normal;text-align:left;overflow-wrap:anywhere;color:var(--teal);padding:6px 4px}
</style>
