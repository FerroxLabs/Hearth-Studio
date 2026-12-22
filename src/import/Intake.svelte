<script lang="ts">
  import PreviewGrant from './PreviewGrant.svelte'
  import {onMount} from 'svelte'
  import {native,leaf,type GoogleSnapshot} from '../shell-types'
  import type {Options,Preview} from './rows'
  let {file,remaining,onDone,onClose,remote}:{remote?:GoogleSnapshot;file:string;remaining:number;onDone:(name?:string,text?:string,origin?:string)=>void;onClose:()=>void}=$props()
  let preview=$state.raw<Preview>(), error=$state(''),exclude=$state(false)
  let options=$state<Options>({}), pending=$state(false)
  let origin='', worker:Worker|undefined, timer:ReturnType<typeof setTimeout>, seq=0
  const data=$derived(/\.(xlsx|ods|json|jsonl|ndjson)$/i.test(file))
  const name=$derived(leaf(file).replace(/\.[^.]+$/,'')+(data?'.csv':'.md'))
  const changed=$derived(!!preview?.range && JSON.stringify(options)!==JSON.stringify(preview.range))
  function stop(){
    seq++
    clearTimeout(timer)
    worker?.terminate()
    worker=undefined
  }
  async function load(){
    stop()
    const ticket=seq
    pending=true
    error=''
    exclude=false
    function finish(message:string,result?:Preview){
      if(ticket!==seq)return
      stop()
      error=message
      pending=false
      if(result){preview=result;options=result.range??{}}
    }
    timer=setTimeout(()=>finish('Preview timed out. Try a smaller file.'),20000)
    try{
      if(remote?.extension==='md'){
        origin='Google Docs'
        const text=new TextDecoder('utf-8',{fatal:true}).decode(remote.bytes)
        finish('',{text,scope:'Google Docs · Markdown snapshot',warnings:['Check document formatting and references after conversion.']})
        return
      }
      const source=remote?{bytes:remote.bytes.slice(),path:'Google Sheets',extension:remote.extension}:await native.readImport(file)
      if(ticket!==seq)return
      origin=source.path
      worker=new Worker(new URL('./intake.worker.ts',import.meta.url),{type:'module'})
      worker.onerror=e=>finish(e.message||'Preview stopped. Retry with a smaller document.')
      worker.onmessage=({data})=>finish(data.error||'',data.result)
      worker.postMessage({...source,options:$state.snapshot(options)},[source.bytes.buffer as ArrayBuffer])
    }catch(e){finish(e instanceof Error?e.message:'Unable to preview. Check file access.')}
  }
  onMount(()=>{void load();return stop})
</script>
<p class="source" title={file}><strong>{leaf(file)}</strong> → {name}</p>
<p>A new unsaved draft will open. The original stays unchanged.</p>
{#if preview?.sheets}
  <label>Worksheet
    <select value={options.sheet} onchange={e=>{options={sheet:Number(e.currentTarget.value)};void load()}}>
      {#each preview.sheets as sheet,i}<option value={i} disabled={sheet.hidden}>{sheet.name}{sheet.hidden?' (hidden)':''}</option>{/each}
    </select>
  </label> {preview.dimensions}
  <div class="range">
    <label>Header row<input type="number" min="1" bind:value={options.header}/></label>
    <label>Last row<input type="number" min="2" bind:value={options.end}/></label>
    <label>First column<input type="number" min="1" bind:value={options.first}/></label>
    <label>Last column<input type="number" min="1" bind:value={options.last}/></label>
  </div>
  <label><input type="checkbox" bind:checked={options.raw}/> Keep raw cell values as text</label>
  {#if changed}<button class="primary" disabled={pending} onclick={load}>Update preview</button>{/if}
{/if}
{#if pending}<p role="status">Preparing preview…</p>
{:else if error}<p role="alert">{error}</p><button onclick={load}>Retry</button>
{:else if preview && !changed}
  <p><strong>{preview.scope}</strong></p>
  {#if preview.problem}<p role="alert">{preview.problem}</p>{/if}
  {#if preview.sample?.length}
    <div class="preview"><table aria-label="First rows of the draft">
      <thead><tr>{#each preview.sample[0] as cell}<th>{cell}</th>{/each}</tr></thead>
      <tbody>{#each preview.sample.slice(1) as row}<tr>{#each row as cell}<td>{cell.slice(0,250)}{cell.length>250?'…':''}</td>{/each}</tr>{/each}</tbody>
    </table></div>
    <details><summary>CSV preview</summary><pre>{preview.text.slice(0,5000)}</pre></details>
  {:else}
  <pre>{preview.text.slice(0,5000)}{preview.text.length>5000?'…':''}</pre>
  {/if}
  {#each preview.warnings as warning}<p class="warning">{warning}</p>{/each}
  {#if preview.errors?.length}
    <label><input type="checkbox" bind:checked={exclude}/> Exclude invalid {file.toLowerCase().endsWith('.json')?'items':'lines'} · {preview.errors.length} total ({preview.errors.slice(0,20).join(', ')}{preview.errors.length>20?'…':''})</label>
  {/if}
  {#if !remote && preview.text && (!preview.errors?.length || exclude)}
    <PreviewGrant {preview} format={file.split('.').at(-1)??''}/>
  {/if}
{/if}
<div class="dialog-actions">
  {#if remaining>1}<button onclick={()=>onDone()}>Skip ({remaining} left)</button>{/if}
  <button onclick={onClose}>Cancel</button>
  <button class="primary" disabled={pending||!!error||!preview?.text||changed||!!preview.errors?.length&&!exclude}
    onclick={()=>onDone(name,preview?.text,origin)}>{remote?'Import':data?'Create CSV draft':'Create Markdown draft'}</button>
</div>
<style>
  .source,.warning{overflow-wrap:anywhere}
  .preview{overflow:auto;max-height:24vh;margin-bottom:8px}
  table{border-collapse:collapse;width:100%;font-size:13px}
  th,td{border:1px solid var(--line);padding:5px 8px;text-align:left;min-width:75px;max-width:300px;overflow-wrap:anywhere}
  th{background:#eef5f4;position:sticky;top:0}
  summary{cursor:pointer;color:#17645c}
  pre{max-height:26vh;overflow:auto;background:#f2f6f7;padding:12px;white-space:pre-wrap;overflow-wrap:anywhere}
  .range{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin:12px 0}
  label{display:inline-block;margin-bottom:10px}
  input[type=checkbox]{width:auto}
  .warning{font-size:13px;color:#67501b;margin:.5em 0}
</style>
