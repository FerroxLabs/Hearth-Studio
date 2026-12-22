<script lang="ts">
  import {onMount} from 'svelte'
  import {native,leaf,type DataSourcePreview} from '../shell-types'
  let {file,remaining,onDone,onClose,server}:{server?:string;file:string;remaining:number;onDone:(name?:string,text?:string,origin?:string)=>void;onClose:()=>void}=$props()
  const sqlite=$derived(!/\.parquet$/i.test(file))
  let catalog=$state.raw<DataSourcePreview>()
  let tablePicker=$state<HTMLSelectElement>()
  let preview=$state.raw<DataSourcePreview>()
  let selected=$state<number[]>([])
  let start=$state(1)
  let limit=$state(1000)
  let filter=$state(-1)
  let value=$state('')
  let nullOnly=$state(false)
  let busy=$state(false)
  let error=$state('')
  let message=$state('')
  let find=$state('')
  let serial=0
  const ordered=$derived([...selected].sort((a,b)=>a-b))
  const enabled=$derived(catalog?.fields.flatMap((f,i)=>f.blocked?[]:[i])??[])
  const valid=$derived(catalog&&selected.length&&selected.length<=64&&Number.isInteger(start)&&start>=1&&start<=catalog.count&&
    Number.isInteger(limit)&&limit>0&&limit<=(server?10000:100000)&&limit*selected.length<=(server?100000:500000)&&(filter<0||selected.includes(filter)))
  function invalidate(){
    preview=undefined
    error=''
  }
  function stop(){
    serial++
    if(busy)void native.cancelSource().catch(()=>{})
    busy=false
  }
  function changeColumn(i:number,checked:boolean){
    invalidate()
    if(!checked&&filter===i)filter=-1
    selected=checked?[...selected,i]:selected.filter(n=>n!==i)
  }
  async function run(action:'catalog'|'preview'|'commit',table?:string){
    if(busy||action!=='catalog'&&!valid)return
    const before=catalog
    const n=++serial
    busy=true
    error=''
    if(action==='catalog'){preview=undefined;message='';find=''}
    const options=action==='catalog'?{table}:{
      table:catalog?.table,token:catalog?.token,columns:ordered,start,limit,
      filter:filter>=0?{column:filter,value,nullOnly}:undefined,
      commit:action==='commit',proof:action==='commit'?preview?.proof:undefined
    }
    try{
      const result=await native.sourcePreview(file,options)
      if(n!==serial)return
      if(action==='catalog'){
        catalog=result
        if(before && before.table===result.table){
          const remap=(i:number)=>result.fields.findIndex(f=>!f.blocked && f.name===before.fields[i]?.name && f.type===before.fields[i].type)
          const kept=selected.map(remap)
          const changed=kept.some(i=>i<0)
          selected=changed?[]:kept
          filter=changed||filter<0?-1:remap(filter)
          if(changed){value='';nullOnly=false}
          message=changed?'Columns changed. Choose fields and filters again.':'Source refreshed. Check the row range and preview again.'
        }else{
          selected=result.fields.flatMap((field,i)=>field.blocked?[]:[i]).slice(0,result.recommended??64)
          start=1;limit=Math.min(1000,result.count||1)
          filter=-1;value='';nullOnly=false
        }
      }else if(action==='preview')preview=result
      else if(result.text)onDone((server?result.table!.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,140):leaf(file).replace(/\.[^.]+$/,''))+'.csv',result.text,result.path)
      else throw Error('No matching rows. Review the preview again.')
    }catch(e){
      if(n!==serial)return
      preview=undefined
      if(action==='catalog'&&before&&tablePicker)tablePicker.value=before.table??''
      error=(e instanceof Error?e.message:'Unable to read this source.').replace(/^Error invoking remote method '[^']+': Error: /,'')
    }finally{if(n===serial)busy=false}
  }
  onMount(()=>{
    void run('catalog')
    const unlock=native.onSuspend?.(()=>{stop();catalog=undefined;invalidate();value='';error='Preview closed. Refresh the source to continue.'})
    return ()=>{unlock?.();stop()}
  })
</script>

<section aria-label="Read-only data import">
  <header><strong>{server||leaf(file)}</strong><span>{server?'Verified TLS':sqlite?'SQLite':'Parquet'} · Read only</span></header>
  <p>Choose columns and rows for a new CSV draft. The original stays unchanged.</p>
  {#if server}<small>Primary keys verify row identity during preview and import. Only checked columns appear in your draft.</small>{/if}
  {#if message}<p role="status">{message}</p>{/if}
  {#if catalog}
    <fieldset disabled={busy}>
      {#if sqlite}
        <label>Table<select bind:this={tablePicker} aria-label="Source table" value={catalog.table??''} onchange={e=>run('catalog',e.currentTarget.value)}>
          {#if server}<option value="" disabled>Choose a table</option>{/if}
          {#each catalog.tables as name}<option value={name}>{name}</option>{/each}
        </select></label>
      {/if}
      {#if server && !catalog.table}
        <p>Choose an ordinary table to inspect its columns and row count.</p>
      {:else}
      <div class="spread"><strong>{catalog.count.toLocaleString()} rows · {catalog.fields.length} columns</strong>
        <button onclick={()=>{selected=selected.length?[]:enabled.slice(0,64);filter=-1;invalidate()}}>{selected.length?'Clear columns':'Select available'}</button>
      </div>
      {#if catalog.fields.length>12}
        <label>Find a column<input type="search" bind:value={find}/></label>
      {/if}
      <div class="columns">
        {#each catalog.fields as field,i}
          {#if field.name.toLowerCase().includes(find.trim().toLowerCase())}
          <label class="field">
            <input type="checkbox" aria-label={'Include '+field.name} checked={selected.includes(i)}
              disabled={field.blocked||selected.length>=64&&!selected.includes(i)}
              onchange={e=>changeColumn(i,e.currentTarget.checked)}/>
            <span>{field.name.trim()||'Unnamed column'}</span><small>{field.type}{field.blocked?' · excluded':''}</small>
          </label>
          {/if}
        {/each}
      </div>
      <small>{selected.length} selected · Up to 64 columns and {server?'100,000':'500,000'} cells. {sqlite?'Ordered by '+catalog.order+'.':'File order.'}</small>
      <div class="range">
        <label>First row<input type="number" min="1" max={catalog.count} bind:value={start} oninput={invalidate}/></label>
        <label>Rows to scan<input type="number" min="1" max={server?10000:100000} bind:value={limit} oninput={invalidate}/></label>
        <label>Filter column<select aria-label="Filter column" bind:value={filter} onchange={invalidate}>
          <option value={-1}>All rows in range</option>
          {#each ordered as i}<option value={i}>{catalog.fields[i].name}</option>{/each}
        </select></label>
      </div>
      {#if filter>=0}
        <label class="field"><input type="checkbox" bind:checked={nullOnly} onchange={invalidate}/> Only NULL values</label>
        {#if !nullOnly}<label>Exact text in this range<input maxlength="1024" bind:value={value} oninput={invalidate}/></label>{/if}
      {/if}
      {#if catalog.problem}<p role="alert">{catalog.problem}</p>
      {:else if !catalog.count}<p>This table is empty. Choose another table.</p>
      {:else if !valid}<p>Choose columns and a valid range up to {server?'10,000 rows and 100,000 cells':'100,000 rows and 500,000 cells'}.</p>{/if}
      {/if}
    </fieldset>
  {/if}
  {#if busy}<p role="status">Reading the source…</p>{/if}
  {#if error}<p role="alert">{error}</p>{/if}
  {#if preview&&catalog}
    <p role="status"><strong>{preview.matched?.toLocaleString()} {preview.matched===1?'match':'matches'}</strong> · Scanned rows {start}–{start+(preview.scanned??0)-1} of {catalog.count.toLocaleString()}</p>
    {#each preview.warnings??[] as warning}<p class="warning">{warning}</p>{/each}
    {#if preview.matched}
      <div class="preview"><table aria-label="Selected source rows">
        <thead><tr>{#each preview.sample?.[0]??[] as h}<th>{h}</th>{/each}</tr></thead>
        <tbody>{#each preview.sample?.slice(1)??[] as row}
          <tr>{#each row as cell}<td>{cell}</td>{/each}</tr>
        {/each}</tbody>
      </table></div>
      <small>First eight matches · Up to 250 characters shown per cell. The draft uses full values.</small>
    {:else}<p>No matching rows. Change the filter or range.</p>{/if}
  {/if}
  <div class="dialog-actions">
    {#if remaining>1}<button onclick={()=>onDone()}>Skip ({remaining} left)</button>{/if}
    <button onclick={onClose}>Cancel</button>
    <button disabled={busy} onclick={()=>run('catalog',catalog?.table)}>Refresh source</button>
    {#if preview?.matched}
      <button class="primary" disabled={busy||!valid} onclick={()=>run('commit')}>Create CSV draft</button>
    {:else}
      <button class="primary" disabled={busy||!valid} onclick={()=>run('preview')}>Preview rows</button>
    {/if}
  </div>
</section>
<style>
  section{overflow-wrap:anywhere}
  header,.spread{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
  header span{background:var(--light-teal);color:var(--teal);border-radius:5px;padding:5px 8px}
  p{margin:9px 0}
  fieldset{padding:0;margin:0;border:0;min-width:0}
  label{display:grid;gap:4px;min-width:0}
  .columns{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(215px,100%),1fr));gap:3px 14px;max-height:165px;overflow:auto;border-block:1px solid var(--line);padding:5px 0}
  .field{display:flex;align-items:center;gap:7px;padding:4px 0}
  .field input{width:auto;flex:none}
  small{color:var(--muted)}
  .field small{margin-left:auto}
  .field:has(input:disabled:not(:checked)){opacity:.75}
  .range{display:grid;grid-template-columns:1fr 1fr 1.5fr;gap:8px;margin:10px 0}
  input,select{width:100%;min-width:0}
  .preview{max-height:170px;overflow:auto}
  table{border-collapse:collapse;min-width:100%}
  th,td{white-space:pre-wrap;border:1px solid var(--line);padding:5px 8px;max-width:240px}
  th{position:sticky;top:0;background:var(--light-teal);text-align:left}
  .warning{color:#704715}
  .dialog-actions{flex-wrap:wrap}
</style>
