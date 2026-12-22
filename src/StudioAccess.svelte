<script lang="ts">
  import {tick} from 'svelte'
  import {bridge, type StudioClient, type StudioMode, type StudioRoot} from './agent-bridge'
  let {client, name, studio, rememberedMode, available, refresh}:{
    client:string; name:string; studio:StudioClient; rememberedMode?:StudioMode; available:boolean; refresh:()=>Promise<void>
  }=$props()
  const modes:Record<StudioMode,string>={full:'Full access',supervised:'Supervised','read-only':'Read-only'}
  const details:Record<StudioMode,string>={
    full:'Read, analyze, create, overwrite and delete supported files without asking again.',
    supervised:'Read and analyze automatically. Review each set of changes before writing.',
    'read-only':'Read and analyze files. No changes or saved outputs.'
  }
  let folders=$state<StudioRoot[]>([])
  let chosen=$state<string[]>([])
  let mode=$state<StudioMode>('supervised')
  let remember=$state(false)
  let reconnect=$state(false)
  let editing=$state(false)
  let busy=$state(false)
  let error=$state('')
  const active=$derived(studio.mode)
  // Parent keys this component by connection and identity. Never reuse choices
  // for another client or discard edits on the periodic status refresh.
  function reset(){
    folders=studio.roots.map(({id,path})=>({id,path}))
    chosen=folders.map(f=>f.id)
    mode=studio.mode??(studio.remember?rememberedMode:undefined)??'supervised'
    remember=studio.remember
    reconnect=remember&&studio.reconnect
    error=''
  }
  let initialized=false
  $effect(()=>{
    if(!initialized){reset();initialized=true}
  })
  async function run(fn:()=>Promise<void>,failure:string){
    if(busy)return
    busy=true
    error=''
    try{await fn()}
    catch{error=failure}
    finally{busy=false;await refresh()}
  }
  async function revealDecision(event:Event){
    const control=event.currentTarget as HTMLInputElement
    await tick()
    control.closest('label')?.scrollIntoView({block:'center',inline:'nearest'})
  }
  function add(){
    void run(async()=>{
      const folder=await bridge().pickStudioFolder()
      if(!folder)return
      const existing=folders.find(f=>f.path===folder.path)
      if(!existing)folders.push(folder)
      const id=existing?.id??folder.id
      if(!chosen.includes(id))chosen.push(id)
    },'Folder unavailable. Choose a different local folder.')
  }
  function authorize(){
    if(!chosen.length||!available)return
    void run(async()=>{
      await bridge().authorizeStudio(client,{mode,folderIds:[...chosen],remember,reconnect:remember&&reconnect})
      editing=false
    },'Access was not updated. Check the selected folders and saved settings.')
  }
</script>

<article class="studio-access" aria-label={'Studio access for '+name+' '+client.slice(0,8)}>
  <header>
    <div><strong><bdi>{name}</bdi></strong><small>Connection {client.slice(0,8)}</small></div>
    <button class="stop" disabled={busy} onclick={()=>void run(async()=>{await bridge().stopStudio(client)},'Could not confirm the stop. Turn off local access.')}>Stop agent</button>
  </header>
  <small>Stop agent ends all sessions using this key and forgets saved access.</small>
  <small>Bridge key <bdi>{studio.fingerprint.slice(0,16)}</bdi> · App label supplied by client</small>
  {#if active && !editing}
    <strong class="badge">{modes[active]}</strong>
    <p>{details[active]}</p>
    <ul>{#each studio.roots as root (root.id)}<li><bdi>{root.path}</bdi></li>{/each}</ul>
    <p>{studio.remember?(studio.reconnect?'Remembered · Automatic reconnection':'Remembered · Pair on reconnect'):'This connection only'}</p>
    <button disabled={busy||!available} onclick={()=>{reset();editing=true}}>Change access</button>
  {:else}
    <p>{active?'Changes stop other sessions using this bridge. Existing permissions remain until confirmed.':'Paired. No folders shared yet.'}</p>
    <fieldset disabled={!available||busy}>
      <legend>Folders and subfolders</legend>
      {#each folders as root (root.id)}
        <label><input type="checkbox" value={root.id} bind:group={chosen}/><bdi>{root.path}</bdi></label>
      {/each}
      <button onclick={add}>{folders.length?'Add another folder':'Choose folder'}</button>
    </fieldset>
    <fieldset disabled={!chosen.length||!available||busy}>
      <legend>Access level</legend>
      {#each Object.entries(modes) as [value,title]}
        <label><input type="radio" {value} bind:group={mode}/>{title}</label>
      {/each}
      <p class:warning={mode==='full'}>{details[mode]}</p>
    </fieldset>
    <label><input type="checkbox" bind:checked={remember} disabled={busy||!available} onchange={e=>{if(!e.currentTarget.checked)reconnect=false}}/>Remember access</label>
    {#if remember}
      <label><input type="checkbox" bind:checked={reconnect} onchange={revealDecision} disabled={busy||!available}/>Reconnect automatically</label>
      {#if mode==='full'&&reconnect}<small>Submitted batches continue if the app disconnects. Stop agent cancels work.</small>{/if}
      <small>Access follows the bridge key. Other software under your local account may use the same key.</small>
    {/if}
    <div class="decision" class:ready={chosen.length>0}>
      <button class="allow" disabled={!available||busy||!chosen.length} onclick={authorize}>{active?'Update access':'Allow '+modes[mode].toLowerCase()}</button>
    </div>
    {#if active}<button disabled={busy} onclick={()=>{reset();editing=false}}>Cancel</button>{/if}
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
</article>

<style>
  article,fieldset,ul {display:grid;grid-template-columns:minmax(0,1fr);gap:7px;min-width:0;margin:0;padding:0}
  article {padding:11px 12px 5px;border-radius:12px;background:white;border:1px solid #d6e1e5;border-top:3px solid #317268;font-size:13px;overflow-wrap:anywhere}
  header {display:flex;justify-content:space-between;gap:6px;align-items:center}
  header strong {font-size:15px}
  header div {min-width:0}
  small,p {display:block;font-size:12px;color:#506276;margin:0;line-height:1.45}
  fieldset {border:0;border-top:1px solid #e4ebed;padding-top:5px}
  legend {font-weight:650;padding:0 6px 0 0}
  label {display:flex;align-items:flex-start;gap:7px;cursor:pointer}
  input {flex:none;accent-color:#086c61;margin:3px 0 0}
  ul {list-style:none}
  li,.badge,fieldset p {background:#eef6f4;padding:7px;border-radius:6px}
  .badge {color:#155f55;justify-self:start}
  button {font:inherit;font-weight:600;min-height:34px;border-radius:7px;white-space:normal;padding:6px 8px;background:#fff;color:#18675f;border:1px solid #bcd1cd}
  .decision {background:white;padding:7px 0;border-top:1px solid #d6e1e5}
  .decision.ready {position:sticky;bottom:0;z-index:1}
  .allow {width:100%;background:#086c61;border-color:#086c61;color:#fff}
  .stop {color:#984623;border-color:#ebd8cd;font-size:12px;flex:none}
  .warning,[role=alert] {background:#fff1e6;color:#8a401c}
  button:focus-visible {outline:2px solid #18675f;outline-offset:2px}
</style>
