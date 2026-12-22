<script lang="ts">
  import {untrack,onMount} from 'svelte'
  import {native,type Doc,type FileLocale,type FileTone,type WritingChoice,type WritingDefaults} from './shell-types'
  import type {CopilotSession} from './copilot-session'
  import {fileInstructions,writingReview} from './editor/style-guidance'
  let {root,doc,session,fileChoice,binding,onSaved,prepare}:{
    root?:string;doc?:Doc;session:CopilotSession;fileChoice?:WritingChoice
    binding:object;onSaved:(binding:object,saved?:WritingDefaults)=>void
    prepare:(text:string,origin?:string,generation?:number)=>void
  }=$props()
  const current=$derived(root?session.vaultChoices.get(root):doc?session.fileChoices.get(doc):undefined)
  let tone=$state<FileTone>(untrack(()=>current?.tone??'default'))
  let locale=$state<FileLocale>(untrack(()=>current?.locale??'default'))
  let open=$state(false)
  let saved=$state.raw<WritingDefaults>()
  let scope=$state<'profile'|'vault'>(untrack(()=>root?'vault':'profile'))
  let draft=$state<WritingChoice>()
  let confirm=$state<'save'|'forget'>()
  let busy=$state(false),failed=$state(false)
  let serial=0
  let savedBinding:object|undefined
  let exposedBinding:object|undefined
  const target=$derived(scope==='profile'?'this profile':'this vault')
  const review=$derived(writingReview(saved??{generation:0},!!root,current,fileChoice,root?undefined:current))
  function useSession(){
    if(root)session.vaultChoices.set(root,{locale,tone})
    else if(doc)session.fileChoices.set(doc,{locale,tone})
  }
  function clear(){
    if(root)session.vaultChoices.delete(root)
    else if(doc)session.fileChoices.delete(doc)
    locale='default';tone='default'
  }
  function exposeReveal(){
    if(open && saved && savedBinding===binding){
      exposedBinding=binding
      onSaved(binding,saved)
    }
  }
  function cancel(){
    draft=undefined;confirm=undefined
    if(!busy)exposeReveal()
  }
  function editDefaults(choice?:WritingChoice){
    revokeReveal()
    draft=choice?{...choice}:{locale:'default',tone:'default'}
  }
  function forgetDefaults(){
    revokeReveal()
    confirm='forget'
  }
  function revokeReveal(){
    if(exposedBinding)onSaved(exposedBinding)
    exposedBinding=undefined
  }
  function hide(){
    serial++
    revokeReveal()
    busy=false;failed=false;saved=undefined;savedBinding=undefined;cancel();scope=root?'vault':'profile'
  }
  $effect(()=>{
    void binding
    untrack(hide)
  })
  onMount(()=>{
    const reset=()=>{hide();clear();open=false}
    const stop=native?.onSuspend?.(reset)
    const changed=native?.onHistoryChanged?.(hide)
    return ()=>{hide();stop?.();changed?.()}
  })
  async function request(action:'reveal'|'save'|'forget'){
    if(!native?.writingDefaults||busy)return
    const n=++serial
    const captured=binding
    revokeReveal()
    busy=true;failed=false
    try{
      const next=await native.writingDefaults(action,action==='reveal'?{root}:{
        root,scope,generation:saved?.generation,confirm:true,
        ...(action==='save'&&draft?{choice:$state.snapshot(draft)}:{})
      })
      if(n!==serial||!open||captured!==binding)return
      saved=next;savedBinding=captured;draft=undefined;confirm=undefined
      exposeReveal()
    }catch{
      if(n===serial){hide();failed=true}
    }finally{if(n===serial)busy=false}
  }
</script>
<details bind:open ontoggle={()=>{if(!open)hide()}}>
  <summary>{root?'Vault writing preferences':'Writing preferences'}</summary>
  {#if open}
    {#if busy}
      <small role="status">Checking private preferences…</small>
    {:else if saved && confirm}
        {@const choice=confirm==='save'?draft:saved[scope]}
        <strong>{confirm==='save'?'Save':'Forget'} defaults for {target}?</strong>
        {#if choice}
          <p>Spelling · {choice.locale==='en-GB'?'British':choice.locale==='en-US'?'American':'No preference'}</p>
          <p>Tone · {choice.tone==='default'?'No preference':choice.tone}</p>
          {#if choice.locale==='default'||choice.tone==='default'}
            <small>Fields with no preference inherit another available setting.</small>
          {/if}
        {/if}
        {#if confirm==='save'}
          <small>This replaces any defaults for {target}. Only these choices stay encrypted in this profile until replaced or forgotten.</small>
          <button onclick={()=>request('save')}>Save defaults</button>
        {:else}
          <small>This removes the saved choices for {target}. Files, session choices and backups stay unchanged.</small>
          <button onclick={()=>request('forget')}>Forget defaults</button>
        {/if}
        <button onclick={cancel}>Cancel</button>
    {:else if saved && draft}
        <strong>Defaults for {target}</strong>
        <label>Spelling<select bind:value={draft.locale}><option value="default">No preference</option>
          <option value="en-GB">British</option><option value="en-US">American</option></select></label>
        <label>Tone<select bind:value={draft.tone}><option value="default">No preference</option>
          <option value="plain">Plain</option><option value="formal">Formal</option><option value="friendly">Friendly</option></select></label>
        <button disabled={!fileInstructions(draft.locale,draft.tone)} onclick={()=>confirm='save'}>Review defaults</button>
        <button onclick={cancel}>Cancel</button>
    {:else}
      {#if root || doc}
        <small>{root?root.split(/[\\/]/).at(-1):'This tab'} · This session only. Closing, locking or quitting clears these choices.</small>
        <label>{root?'Vault':'Tab'} spelling<select bind:value={locale}><option value="default">No preference</option>
          <option value="en-GB">British</option><option value="en-US">American</option></select></label>
        <label>{root?'Vault':'Tab'} tone<select bind:value={tone}><option value="default">No preference</option>
          <option value="plain">Plain</option><option value="formal">Formal</option><option value="friendly">Friendly</option></select></label>
        <button disabled={!fileInstructions(locale,tone)} onclick={useSession}>{root?'Confirm for this vault':'Confirm for this tab'}</button>
        {#if current}
          <button onclick={clear}>{root?'Clear vault preferences':'Clear tab preferences'}</button>
        {/if}
      {/if}
      {#if review.text}
        <strong>For this review</strong>
        <p>{root && current && !saved?'From this vault · ':''}{review.text}</p>
        <small>{review.origin}</small>
        <button onclick={()=>prepare(review.text,review.origin,saved?.generation)}>Prepare writing review</button>
      {:else if saved}
        <p>No writing preferences applied.</p>
      {/if}
      {#if saved}
        {#if root}
          <label>Manage defaults for<select bind:value={scope}>
            <option value="profile">This profile</option><option value="vault">This vault</option>
          </select></label>
        {/if}
        {@const choice=saved[scope]}
        <small>{choice?fileInstructions(choice.locale,choice.tone):'No saved defaults for '+target+'.'}</small>
        <button onclick={()=>editDefaults(choice)}>Edit defaults</button>
        {#if choice}<button onclick={forgetDefaults}>Forget defaults…</button>{/if}
        <button onclick={hide}>Hide preferences</button>
      {:else}
        {#if failed}<small role="alert">Preferences unavailable. Unlock this profile or refresh the vault and try again.</small>{/if}
        {#if native?.writingDefaults}<button onclick={()=>request('reveal')}>Review saved preferences</button>{/if}
      {/if}
    {/if}
  {/if}
</details>
<style>
  details{margin:10px 0;overflow-wrap:anywhere}
  summary,button{cursor:pointer;color:var(--teal)}
  label{display:grid;gap:4px;margin-top:6px}
  small,strong{display:block;margin-top:8px}
  select{width:100%;min-width:0;padding:6px}
  button{padding:7px 5px;text-align:left}
</style>
