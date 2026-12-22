<script lang="ts">
  import {ChevronDown,FolderOpen} from '@lucide/svelte'
  import {shortcutLabel} from './shortcuts'
  let {mac,run}:{mac:boolean;run:(command:string)=>void}=$props()
  let trigger:HTMLButtonElement
  let popup:HTMLDivElement
  const choices=[
    ['open','Open File…','Edit one or more files'],
    ['recent','Open Recent…','Return to a file you opened earlier'],
    ['open-folder','Open Folder…','Browse files without indexing notes'],
    ['open-vault','Open Vault…','Find links and backlinks across notes'],
    ['import','Import…','Documents, spreadsheets, SQLite and Parquet'],
    ['google-import','Import from Google Drive…','Choose a Google Doc or Sheet'],
    ['connected-import','Import from database…','PostgreSQL and MySQL']
  ]
  function toggle(){
    if(popup.matches(':popover-open')){popup.hidePopover();return}
    const rect=trigger.getBoundingClientRect()
    popup.style.left=Math.max(6,Math.min(rect.left-55,innerWidth-306))+'px'
    popup.style.top=rect.bottom+3+'px'
    popup.showPopover()
    popup.querySelector('button')?.focus()
  }
  function key(event:KeyboardEvent){
    if(!popup?.matches(':popover-open'))return
    if(event.key==='Escape'||event.key==='Tab'){
      popup.hidePopover()
      trigger.focus()
      if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation()}
      return
    }
    const entries=Array.from(popup.querySelectorAll('button'))
    const index=entries.indexOf(document.activeElement as HTMLButtonElement)
    const next=({Home:0,End:entries.length-1,ArrowDown:index+1,ArrowUp:index-1} as Record<string,number>)[event.key]
    if(next!==undefined){event.preventDefault();entries[(next+entries.length)%entries.length].focus()}
    else if(event.metaKey||event.ctrlKey)popup.hidePopover()
  }
</script>
<svelte:window onkeydowncapture={key} onresize={()=>popup?.hidePopover()}/>
<div class="open-pair">
  <button class="file-action" aria-label="Open" title={'Open File · '+shortcutLabel('open',mac)}
    onclick={()=>run('open')} onkeydown={e=>{if(e.key==='ArrowDown'){e.preventDefault();toggle()}}}><FolderOpen size={17}/><span>Open</span></button>
  <button class="options" bind:this={trigger} aria-label="Open options" title="Open recent files, folders or vaults" popovertarget="open-options"
    onclick={e=>{e.preventDefault();toggle()}}><ChevronDown size={15}/></button>
</div>
<div bind:this={popup} id="open-options" popover="auto" role="group" aria-label="Open options">
  {#each choices as [id,label,hint]}
    <button aria-label={label} onclick={()=>{popup.hidePopover();trigger.focus();run(id)}}>
      <span>{label}</span><kbd>{shortcutLabel(id,mac)}</kbd><small>{hint}</small>
    </button>
  {/each}
</div>
<style>
 .open-pair{display:flex;align-items:center;background:#f0f5f6;border-radius:6px}
 .open-pair button.options{padding-inline:4px;border-left:1px solid var(--line);border-radius:0 6px 6px 0}
 .open-pair button.file-action{padding-right:5px}
 #open-options{position:fixed;inset:auto;margin:0;padding:5px;border:1px solid var(--line);border-radius:9px;box-shadow:0 10px 30px #182f4328;color:var(--ink);width:min(300px,calc(100vw - 12px));max-height:calc(100dvh - 100px);overflow:auto}
 #open-options button{display:grid;width:100%;text-align:left;grid-template-columns:1fr auto;gap:1px 8px;padding:7px 10px}
 #open-options button:is(:focus-visible,:hover){background:var(--light-teal)}
 small{grid-column:1/-1;white-space:normal}
 small,kbd{color:var(--muted);font:12px/1.5 system-ui}
</style>
