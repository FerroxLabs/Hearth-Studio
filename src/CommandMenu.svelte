<script lang="ts">
  import {tick} from 'svelte'
  import {Menu,ChevronRight,ChevronLeft} from '@lucide/svelte'
  import {shortcutLabel} from './shortcuts'
  let {menus,mac,expanded,menu=$bindable(),run,loadRecent,openRecent}:{
    menus:Record<string,string[][]>; mac:boolean;expanded:boolean;menu:string
    run:(id:string)=>void; loadRecent:()=>Promise<string[]>;openRecent:(path:string)=>void
  }=$props()
  const fileTools=['open-windows1252','duplicate','rename','move','copy-path','reveal','new-folder','revert','trash']
  const sections=new Set(['open','save','export','close','cut','find','trim','toggleBookmark','write','zoomIn','addRowAfter','connections'])
  const names=$derived(Object.keys(menus))
  let group=$state(''), detail=$state(''), recent=$state<string[]>([]), failure=$state('')
  let bar:HTMLElement
  let lastControl:HTMLElement|null=null
  function rememberControl(event:FocusEvent) {
    if(event.target instanceof HTMLElement && !bar?.contains(event.target)) lastControl=event.target
  }
  function displayLabel(id:string,label:string) {
    if (id==='recent') return 'Open Recent'
    if (id==='toggle-inline-menu' && expanded) return 'Hide In-Window Menu'
    return label
  }
  let compact=$derived(!expanded)
  let selected=$derived(menu==='Menu'?group:menu)
  function buttons(){
    return Array.from(bar.querySelectorAll<HTMLButtonElement>('.menu-popup button:not([disabled])'))
  }
  async function focusFirst() { await tick(); buttons()[0]?.focus() }
  function toggle(name:string,keyboard=false) {
    menu=menu===name?'':name
    group=''; detail=''; failure=''
    if (menu && keyboard) void focusFirst()
  }
  function close(){
    const trigger=bar.querySelector<HTMLButtonElement>('button[aria-expanded=true]')
    menu=''
    trigger?.focus()
  }
  async function choose(id:string) {
    if(id==='recent'){
      recent=[];detail='Open Recent';failure=''
      try{recent=await loadRecent()}catch{failure='Recent files unavailable.'}
      void focusFirst()
    }else if(id==='manage'){detail='Manage files';void focusFirst()}
    else {
      if (lastControl?.isConnected && bar.contains(document.activeElement)) lastControl.focus({preventScroll:true})
      run(id)
    }
  }
  function back(){
    if(detail)detail=''
    else if(group)group=''
    else {close();return}
    void focusFirst()
  }
  function navigate(event:KeyboardEvent){
    if(!menu || !(event.target instanceof HTMLElement) || !bar.contains(event.target))return
    const list=buttons()
    const index=list.indexOf(event.target as HTMLButtonElement)
    const key=event.key
    if(key==='Tab'){menu='';return}
    if(key==='ArrowLeft' && (detail||group)) back()
    else if(key==='ArrowRight' && event.target.matches('[data-more]')) event.target.click()
    else if((key==='ArrowLeft'||key==='ArrowRight')&&!compact){
      toggle(names[(names.indexOf(menu)+(key==='ArrowLeft'?-1:1)+names.length)%names.length],true)
    } else if(key==='Home'||key==='End'||key==='ArrowDown'||key==='ArrowUp'){
      const next=key==='Home'?0:key==='End'?list.length-1:index<0?(key==='ArrowDown'?0:list.length-1):(index+(key==='ArrowDown'?1:-1)+list.length)%list.length
      list[next]?.focus()
    } else return
    event.preventDefault()
  }
</script>

<svelte:window onkeydown={navigate} onfocusin={rememberControl}/>
<nav bind:this={bar} aria-label="Application commands" data-app-menu class:compact-menu={compact}>
  {#each compact?['Menu']:names as name}
    <div class="menu-anchor">
      <button aria-label={name} aria-expanded={menu===name} onmousedown={event=>event.preventDefault()}
        onkeydown={e=>{if(e.key==='ArrowDown'&&!menu){e.preventDefault();toggle(name,true)}}}
        onclick={e=>toggle(name,e.detail===0)}>
        {#if compact}<Menu size={16}/><span>Menu</span>{:else}{name}{/if}
      </button>
      {#if menu===name}
        <div class="menu-popup">
          {#if detail || group}
            <button class="go-back" aria-label="Back" onclick={back}><ChevronLeft size={14}/>{detail||group}</button>
          {/if}
          {#if !selected}
            {#each names as category}
              <button data-more onclick={()=>{group=category;void focusFirst()}}>{category}<ChevronRight size={14}/></button>
            {/each}
          {:else if detail==='Open Recent'}
            {#each recent as file}
              <button class="recent-file" title={file} onclick={()=>{menu='';openRecent(file)}}>
                <span>{file.split(/[\\/]/).pop()}<small>{file.slice(0,Math.max(file.lastIndexOf('/'),file.lastIndexOf('\\')))}</small></span>
              </button>
            {:else}<p>{failure||'No recent files'}</p>{/each}
          {:else}
            {#each menus[selected] as [id,label]}
              {#if (id!=='toggle-inline-menu'||mac) && (detail==='Manage files'?fileTools.includes(id):!fileTools.includes(id))}
                <button class:separate={sections.has(id)} aria-label={displayLabel(id,label)}
                  data-more={id==='recent'?'':undefined}
                  onmousedown={event=>event.preventDefault()} onclick={()=>choose(id)}>
                  <span>{displayLabel(id,label)}</span>
                  {#if id==='recent'}<ChevronRight size={14}/>{:else if shortcutLabel(id,mac)}<kbd aria-hidden="true">{shortcutLabel(id,mac)}</kbd>{/if}
                </button>
              {/if}
            {/each}
            {#if selected==='File'&&!detail}<button class="separate" data-more onclick={()=>choose('manage')}>Manage files<ChevronRight size={14}/></button>{/if}
          {/if}
        </div>
      {/if}
    </div>
  {/each}
</nav>

<style>
  nav.compact-menu {display:flex;margin-right:auto}
  nav.compact-menu > .menu-anchor {display:block}
  .menu-popup {min-width:255px;max-width:min(370px,96vw);max-height:calc(100dvh - 60px);overscroll-behavior:contain}
  .menu-popup button {display:flex;justify-content:space-between;align-items:center;gap:24px;padding:4px 10px;min-height:27px;width:100%;border-radius:4px}
  .menu-popup button.separate:not(:first-child) {border-top:1px solid var(--line);border-radius:0;margin-top:3px;padding-top:7px}
  .menu-popup button:hover,.menu-popup button:focus-visible{background:var(--light-teal);color:#145449}
  kbd {color:var(--muted);font:12px -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}
  .go-back {background:var(--panel);font-weight:600}
  .menu-popup .go-back {justify-content:flex-start;gap:6px}
  .recent-file span,small {overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
  small {display:block;font-size:11px;color:var(--muted)}
  .menu-popup p {padding:0 10px;color:var(--muted)}
  @media(max-width:600px){.menu-popup {position:fixed;left:8px;top:44px;max-width:calc(100vw - 16px)}}
</style>
