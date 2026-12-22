<script lang="ts">
  import {onMount,tick} from 'svelte'
  import {native,type Doc} from './shell-types'
  import type {VaultFile} from './vault-resolve'
  import ProjectAnchors from './ProjectAnchors.svelte'
  import type {EvidenceLine} from './pilot/vault-insights'
  import type {Status} from './pilot/curated-evidence'

  type Pick={file:VaultFile;status:Status|''}
  let {root,notes,docs,picks,read,restore,term,report,expiresAt,onOpen,lookup,onInvalid,locked=$bindable(false)}:{
    root:string;notes:VaultFile[];docs:Doc[];picks:Pick[]
    term:string;report?: (EvidenceLine & {from:number})[];expiresAt:number
    onInvalid:()=>void;onOpen:(file:VaultFile,line:number,text:string)=>Promise<void>;lookup:(term:string)=>void
    read:(file:VaultFile)=>Promise<string>;restore:(items:Pick[])=>void;locked?:boolean
  }=$props()
  let availability=$state<'none'|'saved'|'changed'|'unavailable'>()
  let generation=$state<number>()
  let confirmed=$state('')
  const signature=$derived(JSON.stringify(picks.map(({file,status})=>[file.path,file.digest,status])))
  let preview=$state<'keep'|'forget'>()
  let message=$state('')
  let serial=0
  const saved=$derived(availability==='saved'||availability==='changed')
  const dirty=(file:VaultFile)=>docs.some(d=>d.path===file.path && d.text!==d.saved)
  const unsaved=$derived(picks.some(p=>dirty(p.file)))
  const ready=$derived(picks.length>0 && picks.length<=12 && !unsaved && picks.every(p=>p.status && p.file.digest))
  $effect(()=>{
    // A confirmation applies to the displayed selection only.
    void unsaved
    for(const pick of picks){void pick.status;void pick.file.path}
    preview=undefined
    message=''
  })
  onMount(()=>{
    void run('check')
    return ()=>{serial++;locked=false}
  })

  async function run(action:'check'|'resume'|'keep'|'forget'){
    const request=native.projectSources
    if(!request||locked)return
    confirmed=''
    const n=++serial
    locked=true;message='';preview=undefined
    try{
      const selected=[]
      if(action==='keep'){
        if(!ready)return
        for(const {file,status} of picks){
          if(!status||!file.digest||dirty(file))throw Error()
          await read(file)
          if(n!==serial)return
          selected.push({path:file.path,status,digest:file.digest})
        }
        if(picks.some(p=>dirty(p.file)))throw Error()
      }
      const result=await request(action,{root,generation,
        ...(action==='keep'?{picks:selected,confirm:true,cascade:true}:action==='forget'?{confirm:true,cascade:true}:{})})
      if(n!==serial)return
      generation=result.generation
      availability=result.state
      if(action==='resume' && result.state==='saved'){
        if(!result.picks?.length)throw Error()
        const verified=result.picks.map(item=>{
          const file=notes.find(f=>f.path===item.path && f.digest===item.digest)
          if(!file||dirty(file))throw Error()
          return {file,status:item.status}
        })
        for(const {file} of verified){
          await read(file)
          if(n!==serial)return
        }
        if(verified.some(p=>dirty(p.file)))throw Error()
        restore(verified)
        // Keep the inventory warning visible until the next selection change.
        await tick()
        if(n===serial && !result.inventoryChanged)confirmed=signature
        if(n===serial)message=result.inventoryChanged?'Vault contents changed. Review the selection for missing sources.':'Selection restored. Compare again for fresh passages.'
      }else if(action==='forget'){
        restore([])
        await tick()
        if(n===serial)message='Saved selection forgotten.'
      }else if(action==='keep'){
        confirmed=signature
        message='Selection saved privately.'
      }
    }catch{
      if(n===serial)availability='unavailable'
    }finally{
      if(n===serial)locked=false
    }
  }
</script>

<div class="project">
  {#if locked}
    <small role="status">Checking private sources…</small>
  {:else if availability==='unavailable'}
    <small role="alert">Project history unavailable. Unlock your profile, save changed notes and refresh the vault.</small>
    <button onclick={()=>run('check')}>Retry</button>
    <button onclick={()=>availability=undefined}>Continue without history</button>
  {:else if !availability}
    <button onclick={()=>run('check')}>Retry project history</button>
  {:else if preview==='keep'}
    <strong>Keep with this project?</strong>
    {#each picks as pick}
      <small>{pick.file.relative} · {pick.status}</small>
    {/each}
    <small>File identities, fingerprints and roles stay encrypted in this profile until replaced or forgotten. No text or permissions are saved.</small>
    {#if saved}<small>This replaces the selection and removes its saved terms and decisions.</small>{/if}
    <button onclick={()=>run('keep')}>Keep privately</button>
    <button onclick={()=>preview=undefined}>Cancel</button>
  {:else if preview==='forget'}
    <small>Remove the saved selection, its terms and decisions, and clear the current selection? Files and backups stay unchanged.</small>
    <button onclick={()=>run('forget')}>Forget selection</button>
    <button onclick={()=>preview=undefined}>Cancel</button>
  {:else if availability}
    {#if availability==='changed'}
      <small role="alert">Saved sources changed or became unavailable. Refresh the vault or choose a new set.</small>
    {:else if availability==='saved' && !picks.length}
      <button onclick={()=>run('resume')}>Resume saved sources</button>
    {/if}
    {#if unsaved}<small>Save the selected notes and refresh the vault before keeping them.</small>{/if}
    {#if ready && signature!==confirmed}<button onclick={()=>preview='keep'}>Keep with this project…</button>{/if}
    {#if saved}<button onclick={()=>preview='forget'}>Forget saved sources…</button>{/if}
    {#if message}<small role="status">{message}</small>{/if}
    {#if ready && signature===confirmed && generation!==undefined}
      <ProjectAnchors {onInvalid} {root} {picks} {read} {report} {term} {expiresAt} {onOpen} {lookup}
        {generation} onGeneration={value=>generation=value}/>
    {/if}
  {/if}
</div>

<style>
  .project:not(:empty){margin:8px 0;padding:6px;background:var(--light-teal)}
  small{display:block}
  button{color:var(--teal);cursor:pointer;padding:6px 4px;text-align:left;white-space:normal}
</style>
