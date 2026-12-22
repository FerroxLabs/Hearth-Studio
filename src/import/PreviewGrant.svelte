<script lang="ts">
  import {onMount} from 'svelte'
  import {bridge,type BridgeStatus} from '../agent-bridge'
  import type {Preview} from './rows'
  let {preview,format}:{preview:Preview;format:string}=$props()
  let snapshot=$state<BridgeStatus>({enabled:false,clients:[],grants:[],activity:[],pending:[]})
  let client=$state(''),token=$state(''),owner=$state(''),error=$state('')
  let busy=$state(false),revoking=$state(false),revocationUncertain=$state(false),online=$state(false),now=$state(Date.now())
  let closed=false,checking=false,sequence=0,version=0,timeout:ReturnType<typeof setTimeout>
  const summary=$derived([preview.scope,...preview.warnings].join('\n'))
  const excerpt=$derived(preview.text.slice(0,8192))
  const clients=$derived(snapshot.clients.filter(c=>c.waves?.includes('C')))
  const peer=$derived(clients.find(c=>c.id===client))
  const shareUntil=$derived(peer?.shareUntil)
  const compatible=$derived(!peer?.workspace||peer.kind==='custom')
  const waiting=$derived(compatible&&!!peer?.job&&!peer.jobStarted&&(shareUntil??0)>now)
  const grants=$derived(snapshot.grants.filter(g=>g.client===client&&g.expiresAt>now&&g.actions.includes('list')))
  const jobReady=$derived(waiting&&(grants.length>0||(peer?.previews??0)>0))

  async function refresh(){
    const request=++sequence
    checking=true
    try{
      const next=await bridge().status()
      if(closed||request!==sequence)return
      snapshot=next
      online=true
      now=Date.now()
      if(owner&&!next.clients.some(c=>c.id===owner&&(!c.workspace||c.previewIds?.includes(token)))){
        token=owner=''
        revocationUncertain=false
        clearTimeout(timeout)
      }
      if(client&&!next.clients.some(c=>c.id===client&&c.waves?.includes('C')))client=''
    }catch{
      if(!closed&&request===sequence)online=false
    }finally{
      if(request===sequence)checking=false
    }
  }
  async function revoke(){
    const id=token
    if(!id||revoking)return
    revoking=true
    error=''
    sequence++
    try{
      await bridge().revokeImport(id)
      if(token===id){token=owner='';revocationUncertain=false;clearTimeout(timeout)}
    }catch{revocationUncertain=true;error='Unable to confirm revocation. Stop agent access to end sharing.'}
    finally{
      if(!closed)await refresh()
      revoking=false
    }
  }
  async function approve(){
    if(!peer||!online||busy||revoking||token||closed)return
    if(peer.job&&!peer.connectionAccess&&(!waiting||!shareUntil||shareUntil<=Date.now()))return
    busy=true
    sequence++
    error=''
    const ticket=version
    const selected=client
    const expiresAt=Date.now()+300000
    try{
      const id=await bridge().approveImport({client:selected,format,summary,preview:excerpt,expiresAt,...(peer.job?{shareUntil,...(peer.workspace?{jobId:peer.jobId}:{})}:{})})
      token=id
      owner=selected
      if(closed||ticket!==version)await revoke()
      else timeout=setTimeout(()=>void revoke(),Math.max(0,expiresAt-Date.now()))
    }catch{error='Sharing failed. Check that the selected client is still paired and waiting.'}
    finally{
      if(!closed)await refresh()
      busy=false
    }
  }
  async function startJob(){
    if(!online||busy||revoking||revocationUncertain||!jobReady||!shareUntil||shareUntil<=Date.now())return
    busy=true
    error=''
    sequence++
    try{
      if(peer?.workspace&&peer.jobId)await bridge().approveWorkspace(client,peer.jobId,[],undefined,[token])
      else await bridge().finishSharing(client,shareUntil)
    }
    catch{error='Unable to start the job. Check the paired client and current access.'}
    finally{
      if(!closed)await refresh()
      busy=false
    }
  }
  $effect(()=>{
    void preview;void format
    return ()=>{version++;void revoke()}
  })
  onMount(()=>{
    void refresh()
    const timer=setInterval(()=>{
      now=Date.now()
      if(!busy&&!revoking&&!checking)void refresh()
    },450)
    return ()=>{closed=true;sequence++;clearInterval(timer);clearTimeout(timeout);void revoke()}
  })
</script>
{#if clients.length||token}
  <details>
    <summary>Share preview with an agent</summary>
    <p>Share this summary and excerpt for five minutes or until this preview closes.</p>
    <pre>{summary}{"\n"}{excerpt}</pre>
    <select aria-label="Paired client" disabled={!online||busy||revoking||!!token} bind:value={client}>
      <option value="">Choose a client</option>
      {#each clients as c}<option value={c.id}>{c.name} · {c.id.slice(0,8)}</option>{/each}
    </select>
    {#if token}<label>Preview ID<input readonly value={token}/></label><button disabled={busy||revoking} onclick={revoke}>Revoke access</button>
    {:else if !peer?.job||peer.connectionAccess||waiting}<button disabled={!peer||!online||busy||revoking} onclick={approve}>Share preview</button>{/if}
    {#if peer?.connectionAccess}
      <p>Only this preview is shared. Closing it or ending the task removes access.</p>
    {:else if peer?.job}
      {#if !compatible}
        <p role="status">Request a custom workspace job to share an import preview.</p>
      {:else if peer.jobStarted}
        <p role="status"><bdi>{peer.name}</bdi> job active. Keep this preview open until the app has read it.</p>
      {:else if waiting}
        <p><bdi>{peer.name}</bdi> · {peer.id.slice(0,8)} is waiting{#if !peer.workspace} ({Math.max(0,Math.ceil(((shareUntil??0)-now)/1000))}s){/if}.</p>
        <p>Review all current access before starting the job. {peer.previews??0} import previews · {grants.length} document or table grants.</p>
        {#if grants.length}
          <ul>{#each grants as grant (grant.id)}
            <li><bdi>{grant.name}</bdi> · {grant.actions.join(', ')} · {grant.duration==='manual'?'Until manually revoked or disconnected':'Until '+new Date(grant.expiresAt).toLocaleTimeString()}</li>
          {/each}</ul>
        {/if}
        <button disabled={!jobReady||!online||busy||revoking||revocationUncertain} onclick={startJob}>Start job</button>
        <p>Keep this preview open while the app reads it. To return to document selection, close this preview. Closing it revokes its access.</p>
      {:else}<p role="status">Wait for the app to request sharing before adding a preview to its job.</p>{/if}
    {/if}
    {#if !online}<p role="status">Local agent status unavailable. Sharing is paused.</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
  </details>
{/if}
<style>
  details{margin-top:12px;overflow-wrap:anywhere}summary{cursor:pointer;color:#17645c}
  pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:150px;overflow:auto}
</style>
