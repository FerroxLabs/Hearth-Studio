<script lang="ts">
  import {termMatches} from './pilot/anchor-terms'
  import {onDestroy} from 'svelte'
  import {native,type AnchorSpan,type ProjectAnchor,type ProjectPick} from './shell-types'
  import type {VaultFile} from './vault-resolve'
  import type {EvidenceLine} from './pilot/vault-insights'

  type Line=EvidenceLine & {from:number}
  type Item=ProjectAnchor & {file:VaultFile;line:number;text:string}
  let {root,picks,read,report,term,expiresAt,onOpen,lookup,generation,onGeneration,onInvalid}:{
    root:string;picks:{file:VaultFile;status:ProjectPick['status']|''}[]
    read:(file:VaultFile)=>Promise<string>;report?:Line[];term:string;expiresAt:number
    onOpen:(file:VaultFile,line:number,text:string)=>Promise<void>
    onInvalid:()=>void;lookup:(term:string)=>void;generation:number;onGeneration:(value:number)=>void
  }=$props()
  let open=$state(false),busy=$state(false),upgrade=$state<boolean>()
  let entries=$state.raw<Item[]>([])
  let pending=$state.raw<AnchorSpan>(),removal=$state.raw<Item>()
  let message=$state(''),choice=$state(0)
  let serial=0,timer:ReturnType<typeof setTimeout>
  const canon=$derived(report?.filter(line=>line.status==='canon' && !/[?？]/.test(line.quote))??[])
  const source=$derived(canon[choice])
  const matches=$derived(source?termMatches(source.quote,term):[])
  let occurrence=$state(-1)
  const match=$derived(matches.length===1?matches[0]:matches[occurrence])
  const literal=$derived(match?.text??'')
  const name=(id:string)=>picks.find(p=>p.file.path===id)?.file.relative
  function reset(){
    serial++
    clearTimeout(timer)
    upgrade=undefined;entries=[];pending=undefined;removal=undefined;message='';busy=false
  }
  onDestroy(reset)
  $effect(()=>{void report;choice=0;pending=undefined})
  $effect(()=>{void term;void source;occurrence=-1;pending=undefined})
  function review(kind:AnchorSpan['kind']){
    if(!source||Date.now()>=expiresAt)return
    if(kind==='term'&&!match)return
    const from=source.from+(kind==='term'?match.from:0)
    pending={kind,path:source.id,from,to:from+(kind==='term'?literal:source.quote).length}
  }
  async function run(action:'resume'|'addAnchor'|'removeAnchor',use?:{id:string;jump:boolean}){
    if(!native.projectSources || busy)return
    const n=++serial,initial=report,anchor=pending
    const expected=anchor?.kind==='term'?literal:source?.quote
    busy=true
    try{
      const selected:ProjectPick[]=[]
      const texts=new Map<string,string>()
      for(const {file,status} of picks){
        if(!file.digest||!status)throw Error()
        texts.set(file.path,await read(file))
        if(n!==serial)return
        selected.push({path:file.path,status,digest:file.digest})
      }
      if(action==='addAnchor' && (!anchor||initial!==report||Date.now()>=expiresAt))throw Error()
      const result=await native.projectSources(action,{root,generation,picks:selected,
        ...(action==='resume'?{}:{confirm:true}),
        ...(action==='addAnchor'?{anchor,expected,expiresAt,upgrade:upgrade?true:undefined}:{anchorId:removal?.id})})
      if(n!==serial)return
      if(result.state!=='saved'||result.inventoryChanged)throw Error()
      if(action==='resume' && (!result.picks || result.picks.length!==selected.length ||
        result.picks.some((pick,i)=>pick.path!==selected[i].path || pick.digest!==selected[i].digest || pick.status!==selected[i].status)))throw Error()
      onGeneration(result.generation)
      upgrade=!!result.upgradeRequired
      entries=(result.anchors??[]).map(a=>{
        const file=picks.find(p=>p.file.path===a.path && p.status==='canon')?.file
        const text=texts.get(a.path)
        if(!file||!text)throw Error()
        return {...a,file,text:text.slice(a.from,a.to),line:text.slice(0,a.from).split(/\r\n?|\n/).length}
      })
      pending=undefined;removal=undefined
      clearTimeout(timer)
      timer=setTimeout(()=>{open=false;reset()},60000)
      if(use){
        const item=entries.find(a=>a.id===use.id)
        if(!item)throw Error()
        if(use.jump)await onOpen(item.file,item.line,texts.get(item.path)!)
        else lookup(item.text)
      }
    }catch{
      if(n!==serial)return
      reset()
      onInvalid()
      message='This selection could not be verified. Refresh the vault and resume the saved sources.'
    }finally{if(n===serial)busy=false}
  }
</script>

<details {open} ontoggle={e=>{
  open=e.currentTarget.open
  reset()
  if(open)void run('resume')
}}>
  <summary>Project terms and decisions</summary>
  {#if open}
    {#if busy}<small role="status">Checking the saved sources…</small>
    {:else if message}<small role="alert">{message}</small>
    {:else if upgrade===undefined}<small>Checking the saved selection…</small>
    {:else if removal}
      <p>Forget this {removal.kind}? The note stays unchanged.</p>
      <q>{removal.text}</q>
      <button onclick={()=>run('removeAnchor')}>Confirm removal</button>
      <button onclick={()=>removal=undefined}>Cancel</button>
    {:else if pending && source}
      <strong>{pending.kind==='term'?'Preferred term':'Project decision'}</strong>
      <p>{pending.kind==='term'?literal:source.quote}</p>
      <small>Canon · {name(source.id)} · Line {source.line}</small>
      {#if pending.kind==='term'}<q>{source.quote}</q>{/if}
      {#each report??[] as other}
        {#if other!==source}
          <small>{other.status} · {name(other.id)} · Line {other.line}</small>
          <q>{other.quote}</q>
        {/if}
      {/each}
      <small>Check the wording against the other matches. Only a local reference is saved until removed or the source set is replaced. Nothing is sent to Ask Hearth.</small>
      {#if upgrade}<p>This upgrades all saved project selections in this profile. Hearth 0.1.21 and earlier cannot open them. The upgrade cannot be undone.</p>{/if}
      <button onclick={()=>run('addAnchor')}>Confirm {pending.kind}</button>
      <button onclick={()=>pending=undefined}>Cancel</button>
    {:else}
      {#each entries as item (item.id)}
        <article aria-label={'Saved '+item.kind}>
          <strong>{item.kind==='term'?'Term':'Decision'}</strong>
          <p>{item.text}</p>
          <small>{item.file.relative} · Line {item.line}</small>
          {#if item.kind==='term'}<button onclick={()=>run('resume',{id:item.id,jump:false})}>Use term</button>{/if}
          <button onclick={()=>run('resume',{id:item.id,jump:true})}>Show source</button>
          <button onclick={()=>removal=item}>Forget {item.kind}…</button>
        </article>
      {/each}
      {#if entries.length>=24}
        <small>Forget a reference before adding another. This set holds 24.</small>
      {:else if source}
        <label>Canon passage
          <select aria-label="Canon passage" bind:value={choice}>
            {#each canon as line,i}<option value={i}>{name(line.id)} · Line {line.line}</option>{/each}
          </select>
        </label>
        {#if matches.length>1}
          <label>Occurrence<select bind:value={occurrence}>
            <option value={-1}>Choose the wording</option>
            {#each matches as item,i}
              <option value={i}>{i+1} · {source.quote.slice(Math.max(0,item.from-12),item.from+item.text.length+12)}</option>
            {/each}
          </select></label>
        {/if}
        <q>{#if match}{source.quote.slice(0,match.from)}<mark>{literal}</mark>{source.quote.slice(match.from+literal.length)}{:else}{source.quote}{/if}</q>
        {#if match}
          <button onclick={()=>review('term')}>Review term</button>
        {:else if !matches.length}<small>Search for the exact spelling of a term of up to 80 characters.</small>{/if}
        <button onclick={()=>review('decision')}>Review decision</button>
      {:else}
        <small>Compare passages to select a term or decision from a canon line. Questions are excluded.</small>
      {/if}
    {/if}
  {/if}
</details>

<style>
  summary,button{cursor:pointer;color:var(--teal)}
  details{margin:8px 0;overflow-wrap:anywhere}
  article{margin:8px 0;border-bottom:1px solid var(--border)}
  select,small,q,strong{display:block;max-width:100%;margin-top:6px}
  button{padding:6px 5px;text-align:left}
  p{margin:5px 0}
</style>
