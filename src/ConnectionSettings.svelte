<script lang="ts">
  import {Copy,Check,ChevronDown} from '@lucide/svelte'
  import {bridge} from './agent-bridge'

  let {stable, count, available, workspace = $bindable(false),studio=$bindable(false),studioSupported=false,studioCount}:{stable:boolean;count:number;available:boolean;workspace?:boolean;studio?:boolean;studioSupported?:boolean;studioCount?:number}=$props()
  let format=$state('json')
  let label=$state('')
  let copying=$state(false)
  let copied=$state(false)
  let copiedId=$state('')
  let pairing=$state(false)
  let setupNotice=$state('')
  async function pairNow(){
    if(!available||!copiedId||pairing)return
    pairing=true
    const id=copiedId
    copiedId=''
    setupNotice='Confirm the code above, then choose access. For future connections select Remember access and Reconnect automatically.'
    try{
      const result=await bridge().pairStudioConfig(id)
      setupNotice=result==='remembered'?'Access saved. Use the copied configuration in your app.':
        result==='temporary'?'Temporary access ended. Pair in your app or choose remembered access next time.':
          'Setup ended. You can still pair by running a Studio tool in your app.'
    }catch{setupNotice='Check the active pairing request or copy a new configuration.'}
    finally{pairing=false}
  }
  let error=$state('')
  const session=$derived(!stable||format==='legacy')
  const toml=$derived(stable&&format==='toml')
  const direct=$derived(studio&&studioSupported&&!session&&count===34)
  const reset=()=>{copied=false;error='';copiedId='';setupNotice=''}
  $effect(()=>{void direct;void stable;void available;void workspace;void count;reset()})

  async function copy(){
    if(!available||copying||pairing)return
    copying=true
    reset()
    const name=label.trim()||'Local MCP client'
    let writing=false
    try{
      const config=(direct?await bridge().studioConfig(name):session?await bridge().config(name,true):await bridge().jobConfig(name,workspace && count===34)) as {
        command:string;args:string[];env:Record<string,string>
      }
      if(!available)return
      const settings=toml?[
        '[mcp_servers.hearth]',
        'command = '+JSON.stringify(config.command),
        'args = '+JSON.stringify(config.args),
        'tool_timeout_sec = 180',
        '',
        '[mcp_servers.hearth.env]',
        ...Object.entries(config.env).map(([key,value])=>key+' = '+JSON.stringify(value)),
      ].join('\n'):JSON.stringify({mcpServers:{hearth:config}},null,2)
      writing=true
      await navigator.clipboard.writeText(settings)
      copied=true
      if(direct)copiedId=config.args[2]
    }catch{
      error=writing?'Clipboard unavailable. Allow clipboard access and try again.':'Couldn’t prepare settings. Check the app label and local connection.'
    }finally{copying=false}
  }
</script>

<details class="connection">
  <summary>
    <span>Connection settings</span>
    <span class="count">{direct?(studioCount?studioCount+' tools':'Studio'):(workspace && !session && count===34 ? 37 : count)+' tools'}</span>
    <ChevronDown size={15} aria-hidden="true"/>
  </summary>
  <div class="body">
    {#if studioSupported && stable && !session && count===34}
      <label class="workspace"><input type="checkbox" disabled={copying} bind:checked={studio}/> Studio access</label>
      {#if direct}<p>Copy once per app. Choose folder permissions when you pair.</p>{/if}
    {/if}
    {#if !direct && stable && !session && count===34}
      <label class="workspace"><input type="checkbox" disabled={copying} bind:checked={workspace}/> Workspace mode</label>
      <p>{workspace?'Pair once per connection. The app can create unsaved drafts and reuse sources you approve across tasks.':'Current single-job protocol. Select workspace mode for repeat jobs.'}</p>
    {/if}
    <p>{session?'This setup lasts until you turn off local access or close Hearth.':toml?'Paste this into the MCP section of your Codex configuration.':'Paste these settings into any MCP app that runs local commands.'}</p>
    <button class="primary" disabled={!available||copying||pairing} onclick={copy}>
      {#if copied}<Check size={16} aria-hidden="true"/>{:else}<Copy size={15} aria-hidden="true"/>{/if}
      Copy MCP configuration
    </button>
    {#if error}
      <p role="alert">{error}</p>
    {:else if copied}
      <p role="status">Copied {toml?'TOML':'JSON'}. {direct?'Use a Studio tool in your app or pair here before connecting.':workspace && !session && count===34 ? 'Ask the app to request a workspace job.' : 'Ask the app to list shared documents to start pairing.'}</p>
    {/if}
    {#if direct && copiedId && copied}
      <button disabled={!available||pairing} onclick={pairNow}>Pair now in Hearth</button>
      <p>For apps that disconnect between messages. Use this same configuration afterwards.</p>
    {/if}
    {#if setupNotice}<p role="status">{setupNotice}</p>{/if}
    <details class="advanced">
      <summary><span>Advanced</span><span class="format">{toml?'TOML':session?'Session JSON':'JSON'}</span><ChevronDown size={14} aria-hidden="true"/></summary>
      <div class="fields">
        {#if stable}
          <label>Format
            <select bind:value={format} onchange={reset} disabled={copying}>
              <option value="json">Standard MCP (JSON)</option>
              <option value="toml">Codex (TOML)</option>
              <option value="legacy">Legacy session (JSON)</option>
            </select>
          </label>
        {/if}
        <label>App label (optional)
          <input aria-label="Client name for pairing" placeholder="Local MCP client" maxlength="100" bind:value={label} oninput={reset} disabled={copying}/>
        </label>
        <p>{direct?'The app label is for display only.':session?'Requires a client that allows Electron environment settings.':'A label helps you recognize pairing requests. Each connection needs your approval.'}</p>
      </div>
    </details>
  </div>
</details>

<style>
  .connection {padding:0 12px;border:1px solid #d6e1e5;border-radius:12px;background:white;color:#203043;overflow-wrap:anywhere}
  summary {display:flex;align-items:center;gap:6px;margin:0 -8px;padding:13px 8px;cursor:pointer;list-style:none;font-weight:650;line-height:1.35}
  summary::-webkit-details-marker {display:none}
  summary:hover {color:var(--teal)}
  summary:focus-visible {outline:2px solid var(--teal);outline-offset:-2px;border-radius:9px}
  summary :global(svg) {flex:none;color:var(--teal);transform:rotate(-90deg)}
  details[open]>summary :global(svg) {transform:none}
  .count,.format {margin-left:auto;flex:none;white-space:nowrap;font-size:11px;font-weight:550}
  .count {color:#155f55;background:#e3f1ee;border-radius:10px;padding:3px 7px}
  .body,.fields {display:grid;grid-template-columns:minmax(0,1fr);gap:12px;padding:0}
  .fields {padding:0 0 14px}
  .workspace {display:flex;gap:7px;align-items:center;font-size:13px;font-weight:600}
  .connection p {margin:0;color:#506276;font-size:12px;line-height:1.5}
  .connection button.primary {display:flex;align-items:center;justify-content:center;gap:7px;width:100%;min-height:38px;padding:9px 10px;border-radius:7px;white-space:normal;font-size:13px;color:white;background:#086c61}
  .connection button.primary:hover {background:#03594f}
  .connection p[role=status] {color:#155f55}
  .connection p[role=alert] {color:#91421f}
  .advanced {border-top:1px solid #e1e8eb}
  .advanced summary {padding:11px 8px;font-size:12px;color:#315f5d}
  .format {color:#52667b}
  .fields label {display:grid;grid-template-columns:minmax(0,1fr);gap:5px;font-size:12px;font-weight:600}
  .fields :is(input,select) {box-sizing:border-box;min-width:0;width:100%;font:inherit;font-weight:400;min-height:34px;padding:6px 8px}
</style>
