<script lang="ts">
  import {fileInstructions} from '../editor/style-guidance'
  import {historyMessage} from './history-message'
  import {onMount} from 'svelte'
  import {native,type Doc,type KeptState,type FileTone,type FileLocale,type SavedTurn} from '../shell-types'
  import type {CopilotResult} from '../results'

  let {doc,result,running,onPause,onForget,onLine,onFollowUp,onFileChoice,canReference,onReference,onHistoryMutation}:{onFileChoice?:(saved?:KeptState)=>void;onLine:(line:number)=>void;onFollowUp:(guidance:string)=>void;doc:Doc;result:CopilotResult|null;running:boolean;onPause:()=>void;onForget:(owner:Doc,removed?:SavedTurn)=>void;canReference:boolean;onReference:(saved:KeptState,turn:SavedTurn)=>void;onHistoryMutation:()=>void}=$props()
  let saved=$state.raw<KeptState>({state:'checking'})
  type Change='keep'|'forget'|'append'|'configure'|'removeTurn'
  let confirmation=$state<Change|null>(null)
  let title=$state('')
  let locale=$state<FileLocale>('default')
  let tone=$state<FileTone>('default')
  let turnId=$state('')
  const guidance=$derived(fileInstructions(saved.locale,saved.tone))
  $effect(()=>{
    // Only the revealed thread supplies local guidance. Never pass prior answers.
    onFileChoice?.(saved.state==='current' && saved.turns && guidance ? {
      state:saved.state,id:saved.id,generation:saved.generation,locale:saved.locale,tone:saved.tone,
    }:undefined)
    return ()=>onFileChoice?.()
  })
  const adding=$derived(confirmation==='keep'||confirmation==='append')
  const duplicated=$derived(saved.turns?.some(t=>t.answer===result?.answer && (t.question??'')===(result?.request.question??'')))
  function cancel(){
    confirmation=null;chosen=null;title='';tone='default';locale='default';turnId=''
  }
  let chosen=$state.raw<CopilotResult|null>(null)
  $effect(()=>{
    if(adding&&(chosen!==result||running))cancel()
  })
  let problem=$state('')
  let busy=$state(false)
  let serial=0
  const eligible=$derived(result?.generated && !result.request.usesReference && ['Summarize','Ask','Analyze'].includes(result.request.kind) &&
    !result.request.sources && !result.rewrite && result.quotes.length>0 && result.request.question.length<=2048 &&
    !result.unsupported && result.request.scopeId==='document' && result.request.text===doc.text)
  async function run(action:'check'|'resume'|Change){
    if(busy||!native.keptWork)return
    if((action==='keep'||action==='append')&&(!eligible||!result||running||chosen!==result))return
    if(action!=='check'&&action!=='resume')onHistoryMutation()
    const owner=doc
    const current=++serial
    const removed=action==='removeTurn'?saved.turns?.find(t=>t.turnId===turnId):undefined
    const input={path:doc.path,token:doc.token,id:saved.id,generation:saved.generation,
      ...(action==='removeTurn'?{turnId}:{}),
      ...(action==='configure'?{title,locale,tone}:{}),
      ...((action==='append'||action==='configure')&&saved.upgradeRequired&&confirmation===action?{upgrade:true}:{})}
    problem=''
    busy=true
    try{
      const next=await native.keptWork(action==='keep'&&saved.id?'replace':action,(action==='keep'||action==='append')&&eligible&&result?
        {...input,text:doc.text,question:result.request.question,answer:result.answer,quotes:[...result.quotes],model:result.model,provider:result.provider}:input)
      if(action==='forget'||removed)onForget(owner,removed)
      if(serial!==current)return
      saved=next

    }catch(error){
      if(serial===current){
        problem=historyMessage(error)
        if(!/\[(space|full|capacity|ineligible)\]/.test(String(error)))saved={state:'unavailable'}
      }
    }finally{
      if(serial===current){cancel();busy=false}
    }
  }
  onMount(()=>{
    void run('check')
    const clear=native.onSuspend?.(()=>{
      serial++
      problem=''
      cancel()
      saved={state:'unavailable'}
      confirmation=null
      busy=false
    })
    return ()=>{serial++;clear?.()}
  })
</script>

<section data-saved-state={saved.state} aria-label="Private file history">
  {#if saved.state==='checking'}
    <small>Checking saved work…</small>
  {:else if saved.state==='unavailable'}
    <p>{problem||'History unavailable. Unlock your system credential store and retry, or continue without history.'}</p>
    <button onclick={()=>run('check')}>Retry</button>
    <button onclick={onPause}>Continue without history</button>
  {:else if saved.id}
    {#if saved.state==='detached'}
      <p>File replaced. The previous answer cannot be reopened here. Forget it before keeping a new answer.</p>
    {:else}
    <strong>{saved.state==='current'?'Current':'Changed'} · Saved answer</strong>
    {#if saved.when}<p>{new Date(saved.when).toLocaleString()}</p>{/if}
    {#if saved.state==='changed'}
      <p>The file changed since this answer. Review the source before generating a new one.</p>
      {#if saved.changed?.length}
        <p>{saved.changed.length} {saved.changed.length===1?'section differs':'sections differ'} by position. Open the current text in Source.</p>
        {#each saved.locations??[] as entry}
          <button onclick={()=>onLine(entry.line)}>{entry.title} · Line {entry.line}</button>
        {/each}
        {#if saved.changed.length>12}<small>First 12 differences shown.</small>{/if}
      {:else}<p>Exact section comparison unavailable.</p>{/if}
    {:else if saved.turns}
      <h3>{saved.title??'Saved conversation'}</h3>
      <small>{saved.turns.length} of 8 turns · Excluded from new requests unless chosen as a reference</small>
      {#each [...saved.turns].reverse() as turn,index (turn.turnId)}
        <details open={index===0}>
          <summary>{turn.question||'Document answer'} · {new Date(turn.when).toLocaleString()}</summary>
          <small>{turn.provider} · {turn.model}</small>
          <p>{turn.answer}</p>
          {#each turn.quotes as quote}<blockquote>{quote}</blockquote>{/each}
          {#if canReference && !running && !confirmation}
            <button disabled={busy} onclick={()=>onReference(saved,turn)}>Use as reference</button>
          {/if}
          {#if saved.turns.length>1 && !confirmation}
            <button disabled={busy} onclick={()=>{turnId=turn.turnId;confirmation='removeTurn'}}>Remove this turn</button>
          {:else if confirmation==='removeTurn' && turnId===turn.turnId}
            <p>Remove this question, answer and its quotes?</p>
            <button disabled={busy} onclick={()=>run('removeTurn')}>Confirm removal</button>
          {/if}
        </details>
      {/each}
      {#if guidance}<p>For this file · {guidance}</p>{/if}
      {#if !running && !confirmation}
        <button onclick={()=>onFollowUp(guidance)}>Ask about this file</button>
        <button onclick={()=>{
          title=saved.title??'Saved conversation';locale=saved.locale??'default';tone=saved.tone??'default';confirmation='configure'
        }}>Name and writing preferences</button>
      {:else if confirmation==='configure'}
        <label>Conversation name<input maxlength="80" bind:value={title}/></label>
        <label>Spelling<select bind:value={locale}>
          <option value="default">No preference</option><option value="en-GB">British</option><option value="en-US">American</option>
        </select></label>
        <label>Tone<select bind:value={tone}>
          <option value="default">No preference</option><option value="plain">Plain</option><option value="formal">Formal</option><option value="friendly">Friendly</option>
        </select></label>
        <small>Saved with this file. Ask about this file adds these choices to an empty draft for review.</small>
        <button disabled={busy||!title.trim()} onclick={()=>run('configure')}>Save preferences</button>
      {/if}
    {:else}
      <button disabled={busy} onclick={()=>run('resume')}>Resume saved answer</button>
    {/if}
    {/if}
    {#if confirmation==='forget'}
      <p>Remove this whole conversation, its evidence and writing preferences from this profile? The source file will stay unchanged.</p>
      <button disabled={busy} onclick={()=>run('forget')}>Confirm forget</button>
    {:else if !confirmation}
      <button disabled={busy} onclick={()=>confirmation='forget'}>Forget saved answer</button>
    {/if}
  {/if}
  {#if saved.upgradeRequired && (confirmation==='configure'||confirmation==='append')}
    <p>Confirming upgrades private history for this profile. Earlier versions cannot read or update it. Your files stay unchanged.</p>
  {/if}
  {#if problem && saved.state!=='unavailable'}<p role="alert">{problem}</p>{/if}
  {#if eligible && result && (saved.state==='none'||saved.state==='changed'||(saved.turns && !duplicated)) && (!confirmation||adding)}
    {#if adding}
      <strong>{confirmation==='append'?'Add this answer to the conversation?':saved.id?'Replace the whole previous conversation?':'Keep a private copy?'}</strong>
      <p>The answer below, its question, quoted evidence, file fingerprints, provider, model and date stay encrypted in this profile until replaced or forgotten. This grants no future access.</p>
      {#if result.request.question}<blockquote>{result.request.question}</blockquote>{/if}
      <p>{result.provider} · {result.model}</p>
      <button disabled={busy} onclick={()=>run(confirmation==='append'?'append':'keep')}>{confirmation==='append'?'Confirm addition':saved.id?'Confirm replacement':'Keep privately'}</button>
    {:else if saved.turns}
      {#if saved.turns.length<8}
        <button disabled={busy||running} onclick={()=>{chosen=result;confirmation='append'}}>Add to conversation</button>
      {:else}
        <p>Remove a turn before adding another.</p>
      {/if}
    {:else}
      <button disabled={busy||running} onclick={()=>{chosen=result;confirmation='keep'}}>{saved.id?'Replace conversation…':'Keep with this file'}</button>
    {/if}
  {/if}
  {#if confirmation}<button disabled={busy} onclick={cancel}>Cancel</button>{/if}
</section>

<style>
  section {margin:10px 0;overflow-wrap:anywhere}
  button {color:var(--teal);background:var(--light-teal);padding:6px 9px;margin:3px}
  summary{cursor:pointer;color:var(--teal);padding:6px 0}
  details{border-bottom:1px solid var(--line);padding:4px 0}
  label{display:grid;gap:4px;margin-block:8px}
  input,select{min-width:0;width:100%;padding:6px}
  blockquote {border-left:2px solid var(--line);padding-left:8px;margin:6px 0}
</style>
