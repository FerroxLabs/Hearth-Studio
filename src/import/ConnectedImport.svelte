<script lang="ts">
  import {onMount,untrack} from 'svelte'
  import {native,type GoogleSnapshot} from '../shell-types'
  import SourceImport from './SourceImport.svelte'
  import Intake from './Intake.svelte'
  let {google,onDone,onClose}:{google:boolean;onDone:(name?:string,text?:string,origin?:string)=>void;onClose:()=>void}=$props()
  let kind=$state<'google'|'postgres'|'mysql'>(untrack(()=>google?'google':'postgres'))
  let host=$state(''),port=$state(5432),database=$state(''),schema=$state('public')
  let user=$state(''),password=$state(''),ca=$state('')
  let configured=$state<boolean>()
  let snapshot=$state.raw<GoogleSnapshot>()
  let connection=$state('')
  let pending=$state(false)
  let message=$state('')
  let googleStage=$state('')
  const googleSteps=new Map([
    ['signin','Waiting for sign-in in the Google popup…'],
    ['picker','Signed in. Select one file in the Google picker.'],
    ['doc','Doc selected. Waiting for the Markdown export…'],
    ['sheet','Sheet selected. Waiting for the Excel export…'],
    ['transfer','Receiving the exported copy…'],
    ['retry','The browser needs attention. Follow the instructions in the latest Hearth tab.']
  ])
  let serial=0
  let expiry:ReturnType<typeof setTimeout>|undefined
  const title=$derived(kind==='postgres'?'PostgreSQL':'MySQL')
  function clear(){
    serial++
    clearTimeout(expiry)
    password='';snapshot=undefined
    if(connection)void native.disconnectSource(connection).catch(()=>{})
    if(pending&&kind==='google')void native.cancelGoogle().catch(()=>{})
    connection='';pending=false
  }
  onMount(()=>{
    void native.googleReady().then(ok=>configured=ok).catch(()=>{})
    const stopProgress=native.onGoogleProgress?.(stage=>{
      if(pending&&kind==='google'&&googleSteps.has(stage))googleStage=stage
    })
    const stop=native.onSuspend?.(()=>{clear();onClose()})
    return ()=>{stopProgress?.();stop?.();clear()}
  })
  async function connect(){
    if(pending)return
    message=''
    googleStage=''
    const n=++serial
    pending=true
    try{
      if(kind==='google'){
        const result=await native.googleImport()
        if(n!==serial)return
        if(!result)message='Google import cancelled.'
        else snapshot=result
      }else{
        const id=await native.connectSource({engine:kind,host:host.trim(),port,database:database.trim(),schema:schema.trim(),user:user.trim(),password,ca:ca.trim()})
        if(n!==serial){await native.disconnectSource(id);return}
        connection=id
        expiry=setTimeout(()=>{clear();message='Connection expired. Reconnect to preview current data.'},300000)
      }
    }catch(error){
      if(n===serial)message=String(error).replace(/^.*Error: /,'')
    }finally{
      if(n===serial){pending=false;password=''}
    }
  }
  function back(){clear();message=''}
</script>
{#if snapshot}
  <Intake file={snapshot.name} remote={snapshot} remaining={1} {onDone} {onClose}/>
{:else if connection}
  <button class="back" onclick={back}>Disconnect and go back</button>
  <SourceImport file={connection} server={title} remaining={1} {onDone} {onClose}/>
{:else}
  <form aria-label="Connected import" onsubmit={e=>{e.preventDefault();void connect()}} autocomplete="off">
    {#if !google}
    <label>Source
      <select aria-label="Connection type" disabled={pending} bind:value={kind}
        onchange={e=>{port=e.currentTarget.value==='mysql'?3306:5432;password='';message=''}}>

        <option value="postgres">PostgreSQL</option>
        <option value="mysql">MySQL</option>
      </select>
    </label>
    {/if}
    {#if kind==='google'}
      <p>Use the Google account invited to test Hearth Studio. In your browser, sign in and choose one file. Review a Markdown copy of a Doc or an Excel snapshot of a Sheet before creating your draft.</p>
      {#if configured===false}
        <p role="alert">Google Drive is unavailable in this build. Download your file as DOCX or XLSX and open it in Hearth.</p>
      {/if}
      <small>Google’s export limit is 10 MB. Hearth does not save a Google login or write back to Drive.</small>
    {:else}
      <p>Use a read-only account with access to the tables you want. Connections require verified TLS. Credentials are kept in memory for this import only, up to five minutes.</p>
      <div class="pair">
        <label>Host name<input required bind:value={host} placeholder="db.example.com" autocapitalize="none" spellcheck={false}/></label>
        <label>Port<input required type="number" min="1" max="65535" bind:value={port}/></label>
      </div>
      <div class="pair">
        <label>Database<input required bind:value={database}/></label>
        {#if kind==='postgres'}<label>Schema<input required bind:value={schema}/></label>{/if}
      </div>
      <div class="pair">
        <label>User name<input required bind:value={user} autocomplete="off" spellcheck={false}/></label>
        <label>Password<input required type="password" bind:value={password} autocomplete="off"/></label>
      </div>
      <details>
        <summary>Private certificate authority</summary>
        <label>Public CA certificate (PEM)<textarea placeholder="-----BEGIN CERTIFICATE-----" rows="4" bind:value={ca}></textarea></label>
      </details>
      <small>Only ordinary tables with a primary key can be imported. No SQL input or server writes.</small>
    {/if}
    {#if pending}<p role="status" data-google-stage={googleStage}>{kind==='google'?googleSteps.get(googleStage)??'Use the latest Hearth browser tab. This window waits up to five minutes.':'Preparing connection…'}</p>{/if}
    {#if message}<p role="alert">{message}</p>{/if}
    <div class="dialog-actions">
      <button type="button" onclick={onClose}>Cancel</button>
      <button class="primary" disabled={pending||google&&!configured} type="submit">{kind==='google'?(pending?'Waiting for Google…':'Connect Google'):'Connect read only'}</button>
    </div>
  </form>
{/if}
<style>
  label{display:grid;gap:4px;min-width:0;margin:8px 0}
  form{overflow-wrap:anywhere}
  .pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(220px,100%),1fr));gap:10px}
  select,input,textarea{width:100%;min-width:0}
  details{margin:10px 0}
  small{display:block;color:var(--muted)}
  summary,.back{cursor:pointer;color:var(--teal)}
  p{margin-block:10px}
</style>
