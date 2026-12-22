<script lang="ts">
  import ProjectSources from './ProjectSources.svelte'
  import {onMount,tick,untrack} from 'svelte'
  import {native,type Doc} from './shell-types'
  import {resolveVaultLink,vaultBacklinks,type VaultIndex,type VaultFile} from './vault-resolve'
  import {suggestSources,compareWording,type EvidenceLine} from './pilot/vault-insights'
  import {curateEvidence,type EvidenceScope,type Status} from './pilot/curated-evidence'
  let {index,docs,doc,onOpen,suggest,onDismiss,historyEnabled=false}:{
    index:VaultIndex;docs:Doc[];doc:Doc;onOpen:(file:VaultFile,line:number,text:string)=>Promise<void>
    suggest:boolean;onDismiss:()=>void;historyEnabled?:boolean
  }=$props()
  const notes=$derived(index.files.filter(f=>f.kind==='note'))
  const active=$derived(notes.find(f=>f.path===doc.path))
  const related=$derived.by(()=>{
    const links=new Set<string>()
    if(active){
      for(const item of active.links){
        const target=resolveVaultLink(index,active.path,item.target)
        if(target.kind==='found'&&target.file.kind==='note')links.add(target.file.path)
      }
      for(const item of vaultBacklinks(index,active.path))links.add(item.file.path)
      links.delete(active.path)
    }
    return links
  })
  let locked=$state(false)
  let open=$state(false)
  let term=$state('')
  let search=$state('')
  type Discovery={hits:{path:string;reason:'Property'|'Text'}[];more:boolean;skipped:number}
  let discovery=$state.raw<Discovery>()
  let discovering=$state(false)
  let discoveryIssue=$state('')
  let discoverySerial=0
  const discoveryReasons=$derived(new Map(discovery?.hits.map(hit=>[hit.path,hit.reason])))
  let picks=$state<{file:VaultFile;status:Status|''}[]>([])
  let issues=$state('')
  let stale=$state('')
  let resultHeading=$state<HTMLHeadingElement>()
  let busy=$state(false)
  let serial=0
  let offset=$state(0)
  let report=$state.raw<(EvidenceLine & {from:number})[]>()
  let expiry:ReturnType<typeof setTimeout>|undefined
  let expiresAt=$state(0)
  let hints=$state.raw<ReturnType<typeof suggestSources>>()
  const signals=$derived(compareWording(report??[]))
  const matched=$derived(new Set(report?.map(item=>item.id)))
  const roles:Status[]=['canon','hypothesis','open question','discarded']
  const roleCoverage=$derived(roles.map(role=>{
    const selected=picks.filter(pick=>pick.status===role)
    return {role,selected:selected.length,matched:selected.filter(pick=>matched.has(pick.file.path)).length}
  }).filter(item=>item.selected>0))
  function propose(){
    clearDiscovery()
    search='';offset=0
    hints=suggestSources(notes,term,related)
  }
  function expire(){
    clear()
    issues='Comparison expired. Compare again to refresh the passages.'
  }
  const options=$derived.by(()=>{
    const term=search.trim().toLowerCase()
    if(hints)return hints.map(hit=>hit.file)
    if(discovering)return []
    if(discovery)return notes.filter(file=>discoveryReasons.has(file.path))
    const matches=notes.filter(f=>!term||[f.relative,...f.aliases].some(s=>s.toLowerCase().includes(term)))
    return matches.sort((a,b)=>Number(related.has(b.path))-Number(related.has(a.path)))
  })
  const chosen=$derived(picks.map(p=>p.file.path))
  const valid=$derived(picks.length>0&&picks.every(p=>p.status))
  function clearDiscovery(){
    discoverySerial++
    if(discovering)void native?.vault?.cancelDiscovery?.().catch(()=>{})
    if(discovering||discovery||discoveryIssue)offset=0
    discovering=false;discovery=undefined;discoveryIssue=''
  }
  async function discover(){
    const vault=native?.vault,query=search.trim()
    if(!vault?.discover||!query||locked)return
    clearDiscovery()
    const n=discoverySerial
    discovering=true;offset=0
    try{
      const response=await vault.discover(index.root,query)
      if(n===discoverySerial&&open&&!locked&&query===search.trim())discovery=response
    }catch{
      if(n===discoverySerial)discoveryIssue='Search interrupted. Check the search format or refresh the vault and try again.'
    }finally{if(n===discoverySerial)discovering=false}
  }
  function clear(){
    clearTimeout(expiry);expiresAt=0
    serial++;busy=false;issues='';stale='';report=undefined
  }
  function invalidate(message:string){
    const hadComparison=report!==undefined||busy
    const previous=stale
    clear()
    stale=hadComparison?message:previous
  }
  function reset(){
    clearDiscovery();hints=undefined;clear();open=false;term='';search='';offset=0;picks=[]
  }
  onMount(()=>{
    const stop=native?.onSuspend?.(reset)
    const history=native?.onHistoryChanged?.(reset)
    return ()=>{clearDiscovery();serial++;clearTimeout(expiry);stop?.();history?.()}
  })
  $effect(()=>{
    // Parent already keys by index and document ID. A rename in place
    // changes the active link context without replacing either.
    if(!historyEnabled)untrack(reset)
    void doc.path
    hints=undefined
    offset=0
  })
  $effect(()=>{
    void doc.path
    void locked
    for(const d of docs){void d.path;void d.revision;void d.savedRevision}
    untrack(clearDiscovery)
  })
  $effect(()=>{
    for(const path of chosen)void docs.find(d=>d.path===path)?.revision
    untrack(()=>invalidate('Selected notes changed. Compare again to refresh the passages.'))
  })
  async function read(file:VaultFile){
    if(!native?.vault?.evidence||!file.digest)throw Error('Refresh the vault to verify this note.')
    const text=await native.vault.evidence(index.root,file.path,file.digest)
    const tab=docs.find(d=>d.path===file.path)
    if(tab && tab.text!==text)throw Error('A selected note differs from disk. Save or reload it, then refresh the vault.')
    return text
  }
  async function compare(){
    if(discovering)clearDiscovery()
    clear()
    if(!valid||!term.trim())return
    const n=serial,query=term.trim().toLowerCase()
    busy=true
    try{
      const scope:EvidenceScope={project:index.root,collection:'selection',session:String(n),open:true,now:Date.now(),notes:[]}
      const inputs:EvidenceScope['notes'][number][]=[]
      const locations=new Map<string,number>()
      for(const pick of picks){
        const file=pick.file
        const text=await read(file)
        if(n!==serial)return
        const passages:{from:number;to:number;status:Status}[]=[]
        let line=0
        for(const match of text.matchAll(/([^\r\n]*)(?:\r\n|\n|\r|$)/g)){
          line++
          if(!match[1].toLowerCase().includes(query))continue
          if(passages.length>=10||match[1].length>1500)throw Error('Too many or oversized matches. Narrow the phrase or select shorter notes.')
          passages.push({from:match.index,to:match.index+match[1].length,status:pick.status as Status})
          locations.set(file.path+'\0'+match.index,line)
        }
        inputs.push({id:file.path,revision:file.digest!,purpose:'evidence',text,passages,matched:passages.length>0,
          project:index.root,collection:scope.collection,grant:String(n),indexed:true,expiresAt:scope.now+60000})
      }
      const initial={...scope,notes:inputs}
      const verify=curateEvidence(initial,inputs.map(note=>({id:note.id,purpose:'evidence'})))
      for(const pick of picks){
        await read(pick.file)
        if(n!==serial)return
      }
      const result=verify({...initial,now:Date.now()})
      if(result.state!=='ready')throw Error('Could not verify every passage. Narrow the phrase or refresh the vault.')
      expiresAt=scope.now+60000
      expiry=setTimeout(()=>{if(n===serial)expire()},Math.max(0,expiresAt-Date.now()))
      report=result.passages.map(item=>({...item,line:locations.get(item.id+'\0'+item.from)!}))
      await tick()
      if(n===serial && resultHeading){
        resultHeading.focus({preventScroll:true})
        resultHeading.scrollIntoView({block:'start'})
      }
    }catch(e){if(n===serial)issues=(e as Error).message}
    finally{if(n===serial)busy=false}
  }
  async function jump(file:VaultFile,line:number,quote:string){
    const n=serial
    try{
      if(!report)return
      if(Date.now()>=expiresAt)return expire()
      // Each read verifies the entire note against its indexed digest
      // in the main process and rejects any differing open editor draft.
      let text=''
      for(const pick of picks){
        const fresh=await read(pick.file)
        if(n!==serial)return
        if(Date.now()>=expiresAt)return expire()
        if(pick.file.path===file.path)text=fresh
      }
      if(text.split(/\r\n?|\n/)[line-1]!==quote)throw Error('The source changed. Compare again.')
      await onOpen(file,line,text)
    }catch(e){if(n===serial){clear();issues=(e as Error).message}}
  }
</script>
<details bind:open ontoggle={()=>{if(!open)reset()}}>
  <summary>Compare vault sources</summary>
  {#if open}
    <section aria-label="Vault evidence">
      <small>Local only · {notes.length} indexed notes · {index.failures.length} indexing issues. Compare reads only notes you choose.</small>
      {#if historyEnabled && native?.projectSources}
        <ProjectSources onInvalid={()=>{clearDiscovery();invalidate('Source access changed. Compare again to refresh the passages.')}} root={index.root} {term} {report} {expiresAt} {onOpen}
          lookup={value=>{clearDiscovery();invalidate('The comparison phrase changed. Compare again to refresh the passages.');term=value;offset=0;hints=undefined}}
          {notes} {docs} {picks} {read} bind:locked
          restore={items=>{clearDiscovery();invalidate('Source selection changed. Compare again to refresh the passages.');picks=items;search='';offset=0;hints=undefined}}/>
      {/if}
      <div inert={locked}>
      {#if issues}<p role="alert" class="comparison-notice">{issues}</p>{/if}
      {#if stale}<p role="status" class="comparison-notice">{stale}</p>{/if}
      {#if report}
        <section class="comparison-result" aria-label="Comparison result">
          <h3 tabindex="-1" bind:this={resultHeading}>Selected source comparison</h3>
          <p role="status">{picks.length} {picks.length===1?'note':'notes'} checked · {report.length} matching {report.length===1?'line':'lines'}. Roles are yours. Compare the wording before deciding.</p>
          <div class="coverage">
            <small>{matched.size} of {picks.length} chosen notes matched · {notes.length-picks.length} indexed notes outside this comparison. Snapshot expires in one minute.</small>
            <ul aria-label="Coverage by role">
              {#each roleCoverage as item}
                <li><strong>{item.role}</strong><span>{item.matched} of {item.selected} matched</span></li>
              {/each}
            </ul>
            {#each picks.filter(p=>!matched.has(p.file.path)) as pick}
              <small>No matches · {pick.file.relative}</small>
            {/each}
          </div>
          {#if signals.length}
            <div class="signals">
              <strong>Wording to review</strong>
              {#each signals.slice(0,4) as signal}
                <div class="signal-pair">
                  <p>{signal.reason==='Same wording'?'Possible agreement':'Possible conflict'} · {signal.reason} · Passages {signal.left+1} and {signal.right+1}</p>
                  {#if signal.reason!=='Same wording'}
                    <small class:life-event-source={signal.reason==='Conflicting life events'}>Passage {signal.left+1} · {report[signal.left].quote}</small>
                    <small class:life-event-source={signal.reason==='Conflicting life events'}>Passage {signal.right+1} · {report[signal.right].quote}</small>
                  {/if}
                </div>
              {/each}
              {#if signals.length>4}<small>Showing 4 of {signals.length} pairs.</small>{/if}
            </div>
          {:else}
            <p class="guidance">No wording hints in the matching passages. Read the sources before deciding.</p>
          {/if}
          <small>Hints compare similar lines for dates, amounts and “not”, and explicit named life events with conflicting years. Questions and discarded ideas are excluded from hints. Check the source before deciding.</small>
          {#if report.length}
            <h4>Original passages</h4>
            <small>Open a passage to review it in the source note.</small>
            <div class="passage-list">
              {#each report as item,i}
                {@const source=picks.find(p=>p.file.path===item.id)?.file}
                {#if source}
                  <button class="passage" onclick={()=>jump(source,item.line,item.quote)}>
                    <small>{i+1} · {item.status} · {source.relative} · Line {item.line}</small>
                    <span>{item.quote}</span>
                    <em class="passage-action" aria-hidden="true">Open passage →</em>
                  </button>
                {/if}
              {/each}
            </div>
          {:else}
            <p class="guidance">Try another phrase or choose other notes to compare.</p>
          {/if}
        </section>
        <h4>Adjust the comparison</h4>
      {/if}
      <label>Phrase to compare<input bind:value={term} maxlength="128" oninput={()=>{clearDiscovery();hints=undefined;offset=0;invalidate('The comparison phrase changed. Compare again to refresh the passages.')}}/></label>
      <button disabled={!term.trim()} onclick={propose}>Suggest sources</button>
      {#if hints}
        <button onclick={()=>{hints=undefined;offset=0}}>Show all notes</button>
        <small>{hints.length} suggestions from titles, aliases, link text and links to this note. Nothing selected automatically.</small>
      {:else}
        <label>Find by title or alias<input type="search" bind:value={search} oninput={()=>{clearDiscovery();offset=0}}/></label>
        {#if native?.vault?.discover}
          <small>Search eligible indexed note contents locally using plain text or property:key=value. Up to 60 paths and match types are shown. Choose sources manually.</small>
          {#if discovering}
            <button onclick={clearDiscovery}>Cancel search</button>
            <small role="status">Searching indexed notes locally…</small>
          {:else}
            <button disabled={!search.trim()} onclick={discover}>Search note contents</button>
          {/if}
        {/if}
        {#if discovery}
          <button onclick={clearDiscovery}>Show title matches</button>
          <small role="status">{options.length} matching indexed {options.length===1?'note':'notes'} · local search{discovery.more?' · More matches. Showing up to 60.':''}{discovery.skipped?` · Partial results · ${discovery.skipped} indexing or search issues`:''}</small>
        {:else if !discovering}
          <small>Linked notes first · {options.length} available</small>
        {/if}
        {#if discoveryIssue}<small role="alert">{discoveryIssue}</small>{/if}
      {/if}
      <div class="choices">
        {#each options.slice(offset,offset+20) as file,i (file.path)}
          <label class="check"><input type="checkbox" checked={chosen.includes(file.path)} disabled={!chosen.includes(file.path)&&picks.length>=12}
            onchange={e=>{invalidate('Source selection changed. Compare again to refresh the passages.');picks=e.currentTarget.checked?[...picks,{file,status:''}]:picks.filter(p=>p.file.path!==file.path)}}/><span>{file.relative}{#if hints}<small>{hints[offset+i]?.reason}</small>{:else if discovery}<small>{discoveryReasons.get(file.path)}</small>{/if}</span></label>
        {/each}
      </div>
      {#if options.length>20}
        <button disabled={!offset} onclick={()=>offset-=20}>Previous notes</button>
        <button disabled={offset+20>=options.length} onclick={()=>offset+=20}>More notes</button>
      {/if}
      {#each picks as pick,i (pick.file.path)}
        <label>{pick.file.relative}
          <select aria-label={'Role for '+pick.file.relative} bind:value={pick.status} onchange={()=>invalidate('Source roles changed. Compare again to refresh the passages.')}>
            <option value="">Choose role</option><option value="canon">Canon</option><option value="hypothesis">Hypothesis</option>
            <option value="open question">Open question</option><option value="discarded">Discarded</option>
          </select>
        </label>
        <button aria-label={'Remove '+pick.file.relative} onclick={()=>{invalidate('Source selection changed. Compare again to refresh the passages.');picks=picks.filter((_,j)=>j!==i)}}>Remove</button>
      {/each}
      {#if picks.length}<small>{picks.length} of 12 selected. Choose each role before comparing.</small>{/if}
      {#if busy}<button onclick={clear}>Cancel comparison</button>
      {:else}<button class="primary" disabled={!valid||!term.trim()} onclick={compare}>Compare passages</button>{/if}

      </div>
    </section>
  {/if}
</details>
{#if suggest && !open && related.size>1}
  <small>{related.size} linked notes. Compare their wording locally.</small>
  <button onclick={()=>open=true}>Choose linked sources</button><button onclick={onDismiss}>Dismiss for this revision</button>
{/if}
<style>
  details{margin:10px 0;overflow-wrap:anywhere}
  summary,button{cursor:pointer;color:var(--teal)}
  label{display:grid;gap:5px;margin-top:8px}
  input,select{width:100%;min-width:0;padding:6px}
  section small{display:block}
  .comparison-result{margin-block:10px;padding:10px;border:1px solid var(--line);border-radius:var(--panel-radius);background:white;min-width:0}
  .comparison-result h3{margin:0 0 8px;font-size:15px;scroll-margin-top:8px}
  .comparison-result h4,h4{font-size:13px;margin:12px 0 4px}
  .comparison-result p{font-size:13px;line-height:1.45}
  .comparison-result small{font-size:12px;line-height:1.45}
  .coverage{padding:8px;background:#f5f8f9;border:1px solid var(--line);border-radius:6px}
  .coverage ul{list-style:none;display:grid;gap:4px;margin:8px 0;padding:0;font-size:12px}
  .coverage li{display:flex;align-items:baseline;flex-wrap:wrap;justify-content:space-between;gap:4px}
  .coverage li strong{text-transform:capitalize;font-weight:550}
  .comparison-notice{padding:8px;background:#fff5e6;color:#80511c;font-size:13px;border-radius:6px}
  .signals{margin-block:10px;display:grid;gap:6px}
  .signal-pair{padding:8px;border-left:3px solid var(--teal);background:var(--light-teal);border-radius:4px}
  .signals p{margin:0 0 4px;font-weight:550}
  .signal-pair small+small{margin-top:4px}
  .guidance{color:var(--muted)}
  .choices{max-height:155px;overflow:auto;margin-bottom:8px}
  .check{display:flex;align-items:start}
  .check input{width:auto}
  button{padding:6px 4px;white-space:normal;text-align:left}
  button.primary{background:var(--teal);color:white;margin-block:8px;padding:7px}
  .passage-list{display:grid;gap:4px;margin-top:8px}
  .passage{display:grid;gap:5px;overflow-wrap:anywhere;border:1px solid var(--line);border-radius:6px;width:100%;padding:8px;background:white}
  .passage:hover{background:#f5f8f9}
  .passage small{color:var(--muted)}
  .passage span{color:var(--ink)}
  .passage-action{font-size:12px;font-weight:600;font-style:normal}
</style>
