<script lang="ts">
  import {onMount} from 'svelte'
  import {Cloud,Monitor,RefreshCw,Search} from '@lucide/svelte'
  import {recommendedInput,recommendedOutput,providerName,type Settings,type SettingsAPI,type Provider,type Model} from './ai-settings'

  let {saved,cancel,saving=$bindable(false)}:{saved:(value:Settings)=>void;cancel:()=>void;saving:boolean}=$props()
  const api=(window as unknown as {hearth:{ai:SettingsAPI}}).hearth.ai
  let initial=$state<Settings>()
  let provider=$state<Provider>('flux')
  let model=$state('flux-auto')
  let key=$state('')
  let maxChars=$state(16000)
  let maxOutputTokens=$state(512)
  let models=$state.raw<Model[]>([])
  let query=$state('')
  let problem=$state('')
  let loading=$state(false)
  let loaded=$state(false)
  let serial=0
  const changing=$derived(!!initial?.provider && initial.provider!==provider)
  const reuse=$derived(initial?.provider===provider && initial.hasKey)
  const ready=$derived(!!initial && (provider==='ollama'||reuse||!!key.trim()))
  const matches=$derived(models.filter(m=>(m.label+' '+m.id).toLowerCase().includes(query.trim().toLowerCase())))
  const canSave=$derived(ready && !loading && !saving && !!model &&
    (!loaded||models.some(m=>m.id===model)) && Number.isInteger(maxChars) && maxChars>=1 && maxChars<=200000 &&
    Number.isInteger(maxOutputTokens) && maxOutputTokens>=1 && maxOutputTokens<=2048)
  function resetChoices(){
    ++serial; models=[]; loaded=false; loading=false; query=''; problem=''
    model=initial?.provider===provider?initial.model:provider==='flux'?'flux-auto':''
  }
  onMount(()=>{
    let alive=true
    void api.settings().then(value=>{
      if(!alive)return
      initial=value;provider=value.provider??'flux';maxChars=value.provider?value.maxChars:recommendedInput;maxOutputTokens=value.provider?value.maxOutputTokens:recommendedOutput
      resetChoices()
    }).catch(()=>{if(alive)problem='Settings are unavailable. Close this dialog and try again.'})
    return ()=>{alive=false;serial++;key=''}
  })
  async function refresh(){
    if(!ready||loading||saving)return
    const ticket=++serial
    loading=true;problem=''
    try{
      const list=await api.models({provider,key:key.trim()||undefined})
      if(ticket!==serial)return
      models=list;loaded=true;query=''
      if(!list.some(m=>m.id===model))model=''
      if(!list.length)problem='No eligible text models were found. The active connection has not changed.'
    }catch(e){if(ticket===serial)problem=e instanceof Error?e.message:'Could not load models.'}
    finally{if(ticket===serial)loading=false}
  }
  async function save(){
    if(!canSave)return
    saving=true;problem=''
    try{
      const current=await api.settings()
      if(current.generation!==initial?.generation)throw Error('The connection changed. Reopen AI Settings before saving.')
      const next=await api.configure({provider,model,expectedGeneration:current.generation,key:key.trim()||undefined,maxChars,maxOutputTokens})
      key=''
      saved(next)
    }catch(e){problem=e instanceof Error?e.message:'Could not save these settings.'}
    finally{saving=false}
  }
</script>

<div class="ai-preferences">
  <p class="intro">Choose where questions go and how much text each request may include.</p>
  <fieldset disabled={!initial || saving}>
    <div class="provider-row">
      <label>Provider
        <select value={provider} onchange={event=>{provider=event.currentTarget.value as Provider;key='';resetChoices()}}>
          <option value="flux">Flux Router</option>
          <option value="anthropic">Anthropic</option>
          <option value="ollama">Ollama</option>
        </select>
      </label>
      <span class="destination">{#if provider==='ollama'}<Monitor size={15}/> Local only{:else}<Cloud size={16}/> Cloud{/if}</span>
    </div>
    {#if changing}<p class="caution">Saving replaces {providerName(initial?.provider??null)}. {initial?.hasKey?'Its key will be removed. You’ll need it again to switch back.':''}</p>{/if}
    {#if provider!=='ollama'}
      <label>{providerName(provider)} key
        <input type="password" autocomplete="off" placeholder={reuse?'Keep saved key':'Enter provider key'} value={key}
          oninput={event=>{key=event.currentTarget.value;resetChoices()}}/>
      </label>
    {/if}
    <div class="catalog-head">
      <strong>Model</strong>
      <button type="button" disabled={loading||!ready} onclick={refresh}><RefreshCw size={14}/>{loading?'Loading…':loaded?'Refresh models':'Load models'}</button>
    </div>
    {#if loaded}
      <label class="search"><Search size={15}/><input type="search" aria-label="Search models" placeholder="Find a model by name or ID" bind:value={query}/></label>
      <div class="choices" role="group" aria-label="Available models">
        {#each matches as option (option.id)}
          <button aria-pressed={option.id===model} onclick={()=>model=option.id}>
            <span>{option.label || option.id}</span>{#if option.label!==option.id}<small>{option.id}</small>{/if}
          </button>
        {:else}<small>No matching text models.</small>{/each}
      </div>
    {/if}
    <div class="selected">{model==='flux-auto'?'Automatic · flux-auto':model||'Load models and select one'}</div>
    <small>{provider==='flux' && model==='flux-auto'?'Flux Router chooses a model for each request.':'Hearth will request this model without switching to another.'} Loading models sends no document text. Availability and cost can change.</small>
    <div class="limit-title"><strong>Request limits</strong>
      <button type="button" onclick={()=>{maxChars=recommendedInput;maxOutputTokens=recommendedOutput}}>Use recommended limits</button>
    </div>
    <div class="limits">
      <label>Input per request (bytes)<input type="number" min="1" max="200000" step="1" bind:value={maxChars}/></label>
      <label>Maximum output (tokens)<input type="number" min="1" max="2048" step="1" bind:value={maxOutputTokens}/></label>
    </div>
    {#if maxOutputTokens<=512}<small class="caution">Short replies only. Summaries and task lists may be cut off. Try 2,048 tokens.</small>{/if}
    <small>{maxChars>0?(maxChars/1024).toLocaleString(undefined,{maximumFractionDigits:1}):0} KiB of UTF-8 text, including your question. Bytes measure text size. Token counts vary by language and model. Up to 200,000 bytes for transport including framing and output reserve. The effective limit can be lower. This is not a price cap.</small>
    {#if provider!=='ollama'}<small>Cloud requests may incur charges. Saving checks the connection without sending a prompt.</small>{/if}
  </fieldset>
  {#if problem}<p role="alert">{problem}</p>{/if}
  <footer><button disabled={saving} onclick={cancel}>Cancel</button><button class="primary" disabled={!canSave} onclick={save}>{saving?'Checking…':changing?'Replace connection':'Save settings'}</button></footer>
</div>

<style>
  .limit-title {display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
  .ai-preferences { display:grid;gap:12px;min-width:0;overflow-wrap:anywhere }
  .intro,small { display:block;color:var(--muted);font-size:12px;margin:0 }
  fieldset { border:none;padding:0;min-width:0;display:grid;grid-template-columns:minmax(0,1fr);gap:10px;margin:0 }
  label { display:grid;gap:4px;font-weight:600;min-width:0 }
  input,select { background:white;min-width:0;width:100%;font-weight:400 }
  .provider-row,.catalog-head,.destination,button,footer { display:flex;align-items:center;gap:7px }
  .provider-row label {flex:1}
  .destination {background:var(--light-teal);color:#125e55;padding:7px 12px;border-radius:16px;align-self:end}
  .catalog-head { justify-content:space-between }
  .catalog-head button,footer button { padding:7px 12px;border:1px solid var(--line) }
  .catalog-head button {color:var(--teal)}
  .search { display:flex;align-items:center;position:relative }
  .search :global(svg) { position:absolute;left:9px;color:var(--muted) }
  .search input { padding-left:32px }
  .choices { display:grid;max-height:155px;overflow:auto;border:1px solid var(--line);border-radius:8px;padding:5px }
  .choices button { display:flex;justify-content:space-between;text-align:left;padding:8px;flex-wrap:wrap }
  .choices button[aria-pressed=true],.selected { color:#11584e;background:var(--light-teal);font-weight:600 }
  .selected { padding:9px 12px;border-radius:8px }
  .limits { display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,190px),1fr));gap:10px;border-top:1px solid var(--line);padding-top:12px }
  .caution,[role=alert] { padding:10px;margin:0;border-radius:6px;background:#fff4e2;color:#82451b }
  footer { justify-content:flex-end;position:sticky;bottom:0;background:white;padding:10px 0;border-top:1px solid var(--line) }
</style>
