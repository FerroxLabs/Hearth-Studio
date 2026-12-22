<script lang="ts" module>
  import type { WorkspaceScope } from './agent-bridge';
  // Preparations survive tab remounts in memory only. They confer no access.
  type Prepared = {
    source: Omit<WorkspaceScope,'client'|'expiresAt'|'duration'>;
    unsaved:boolean;
    rows?:number[];
    columns?:string[];
  };
  // Remember only the copy format. This cannot start a listener or restore approvals.
  let preferredStudio=false;
  try{preferredStudio=localStorage.getItem('hearth.studioCopy')==='yes'}catch{/* memory only */}
  let preferredWorkspace=false;
  try{preferredWorkspace=localStorage.getItem('hearth.workspaceCopy')==='yes';}catch{/* in-memory fallback */}
  let prepared = $state.raw<Prepared[]>([]);
</script>

<script lang="ts">
  import StudioAccess from './StudioAccess.svelte';
  import ConnectionSettings from './ConnectionSettings.svelte';
  import { onMount } from 'svelte';
  import { bridge, type BridgeStatus } from './agent-bridge';
  import { dirty, type Doc } from './shell-types';

  import type { VisibleRange } from './data/links';
  import { encodeRange } from './data/delimited';
  let { doc, docs, scope, dataRange }: { docs?:Doc[]; doc: Doc; scope: string; dataRange?:VisibleRange|null } = $props();
  let snapshot = $state<BridgeStatus>({ enabled: false, grants: [], activity: [], clients: [], pending: [] });
  const offeredToolCount = $derived(5 + (snapshot.waves?.includes('A') ? 5 : 0) + (snapshot.waves?.includes('B') ? 5 : 0) + (snapshot.waves?.includes('C') ? 3 : 0) + (snapshot.waves?.includes('D') ? 16 : 0));
  let client = $state('');
  let codes = $state<Record<string, string>>({});
  let offerDiscovery = $state(false);
  let offerData = $state(false);
  let offerOutput = $state(false);
  let offerExpanded = $state(false);
  let resumeListening = $state(false);
  const expandedPrerequisites = $derived(offerDiscovery && offerData && offerOutput && !!snapshot.supportedWaves?.includes('D'));
  $effect(() => { if (!expandedPrerequisites) offerExpanded = false; });
  let workspace = $state(false);
  let studio = $state(false);
  $effect(()=>{
    if(!snapshot.enabled||!snapshot.studio||!snapshot.waves?.includes('D')||preferredStudio===studio)return;
    preferredStudio=studio;
    try{localStorage.setItem('hearth.studioCopy',studio?'yes':'no')}catch{/* memory only */}
  });
  const scopedClients=$derived(snapshot.clients.filter(c=>!c.studio));
  const studioClients=$derived(snapshot.clients.filter(c=>c.studio));
  const studioSupported=$derived(!!snapshot.studio&&!!snapshot.murage&&snapshot.supportedWaves?.includes('D'));
  const saved=$derived(snapshot.studio?.saved??[]);
  const history=$derived(snapshot.studio?.history??[]);
  function studioPreset(){
    studio=!studio;
    workspace=false;
    offerDiscovery=offerData=offerOutput=offerExpanded=resumeListening=studio;
  }
  $effect(()=>{
    if(!snapshot.enabled||!snapshot.murage||offeredToolCount!==34)return;
    if(preferredWorkspace===workspace)return;
    preferredWorkspace=workspace;
    try{localStorage.setItem('hearth.workspaceCopy',workspace?'yes':'no');}catch{/* in-memory fallback */}
  });
  let prepare = $state(false);
  let whole = $state(false);
  let create = $state(false);
  let calculate = $state(false);
  let output = $state(false);
  let find = $state(false);
  const grid = $derived(doc.mode==='Table'||doc.mode==='Chart');
  const dataTools = $derived(snapshot.clients.find(entry=>entry.id===client)?.waves?.includes('B')??false);
  const outputTools = $derived(snapshot.clients.find(entry=>entry.id===client)?.waves?.includes('C')??false);
  const rows = $derived.by(()=>{
    if(!grid || !dataRange || dataRange.revision!==doc.revision || dataRange.empty)return 0;
    const {table,sourceRows=[]}=dataRange;
    if(!sourceRows.length || sourceRows.length>5000 || table.header.length>32 ||
       sourceRows.length*table.header.length>80000 || sourceRows.some(i=>!table.rows[i-1]))return 0;
    return encodeRange(table,sourceRows.map(i=>table.rows[i-1]))===scope ? sourceRows.length : 0;
  });
  let read = $state(false);
  const discovery = $derived(snapshot.clients.find(entry => entry.id === client)?.waves?.includes('A') ?? false);
  let minutes = $state<number|'manual'>('manual');
  let draft = $state(false);
  let propose = $state(false);
  let unsaved = $state(false);
  let busy = $state(false);
  let message = $state('');
  let selectionStart = $derived(scope ? doc.text.indexOf(scope) : -1);
  let unique = $derived(selectionStart >= 0 && doc.text.indexOf(scope, selectionStart + 1) < 0);
  const eligible = $derived(scope.length <= 250000 && (grid ? !!rows && dataTools : unique) && !!scope.trim());
  let canGrant = $derived(snapshot.clients.some(entry => entry.id === client) && (grid ? read : read || draft || propose || (find && discovery) || (output && outputTools)) && eligible && (!dirty(doc) && doc.path || unsaved));
  let now = $state(Date.now());
  const peer = $derived(snapshot.clients.find(entry => entry.id === client));
  const selectedJobId = $derived(peer?.jobId);
  const expandedTools = $derived(peer?.waves?.includes('D') ?? false);
  const shareUntil = $derived(peer?.shareUntil);
  const waiting = $derived(shareUntil !== undefined && shareUntil > now);
  const staging = $derived(!!peer?.job && !peer.connectionAccess && waiting && !peer.jobStarted);
  const quickShare = $derived(waiting && !peer?.job && !grid && !dirty(doc) && !!doc.path &&
    !snapshot.grants.some(entry => entry.client === client && entry.actions.includes('list')));
  const jobGrants = $derived(snapshot.grants.filter(entry => entry.client === client && entry.expiresAt > now && entry.actions.includes('list')));
  const otherGrants = $derived(snapshot.grants.filter(entry => !online || !staging || !jobGrants.some(grant=>grant.id===entry.id)));
  const jobReady = $derived(staging && (jobGrants.length > 0 || (peer?.previews ?? 0) > 0));
  const seconds = (until:number) => Math.max(0,Math.ceil((until - now)/1000));
  let panel: HTMLElement;
  let sequence = 0;
  let online = $state(false);
  let checking = false;
  const phase = $derived.by(()=>{
    if(!online)return 'Checking';
    if(!snapshot.enabled)return 'Off';
    if(snapshot.pending.length)return 'Pairing';
    if(studioClients.some(c=>!c.studio?.mode))return 'Waiting for you';
    if(snapshot.clients.some(c=>c.review))return 'Review pending';
    const running=snapshot.clients.find(c=>c.running)?.running;
    if(running)return running;
    if(snapshot.clients.some(c=>!c.jobStarted && (c.shareUntil??0)>now))return 'Waiting for you';
    if(peer?.workspace&&peer.jobStarted&&(peer.needsRefresh||!jobGrants.length&&!peer.previews))return 'Needs access';
    if(snapshot.clients.some(c=>c.jobStarted))return 'Job active';
    return snapshot.clients.length?'Paired':'Idle';
  });
  const last = $derived(snapshot.timings?.[0]);
  const waitingForUser = $derived(['Pairing','Waiting for you','Review pending'].includes(phase));
  const executing = $derived(online&&snapshot.clients.some(c=>!!c.running)&&!waitingForUser);
  let notice = $state('');
  let handled = '';
  let disconnecting = '';
  function resetConsent() {
    read = draft = propose = find = calculate = output = unsaved = false;
  }
  $effect(() => {
    void selectedJobId; void whole; void doc.id; void doc.path; void doc.revision; void doc.mode; void scope; void client;
    void dataRange?.filter; void dataRange?.sourceRows; void eligible;
    resetConsent();
  });

  $effect(()=>{
    void doc.id; void doc.revision; void selectedJobId; void client;
    whole=false;
    create=false;
  });

  const documents = $derived(docs ?? [doc]);
  const workspaceText = $derived(whole && !grid ? doc.text : scope);
  const workspaceEligible = $derived(
    !!workspaceText.trim() && workspaceText.length <= 250000 &&
    (grid ? !!rows : whole || unique)
  );
  const isDirty = $derived(dirty(doc)||!doc.path);
  const canPrepare = $derived(workspaceEligible && (!isDirty||unsaved) &&
    (grid ? read : read || propose || find || output || draft));
  function current(item:Prepared){
    const target=documents.find(entry=>entry.id===item.source.docId);
    return target && target.revision===item.source.revision && target.name===item.source.name &&
      (dirty(target)||!target.path)===item.unsaved;
  }
  const needs = $derived.by(()=>{
    if(!peer?.workspace || (!peer.connectionAccess && (!peer.jobId || peer.kind==='draft')))return '';
    if(prepared.length>32)return 'Remove sources to stay within the 32-permission limit.';
    if(prepared.some(item=>!current(item)))return 'Remove or replace changed sources before continuing.';
    if(peer.connectionAccess || peer.jobStarted)return '';
    if(peer.kind==='comparison'){
      const table=prepared.some(({source:g})=>g.grantType==='rows'&&g.actions.includes('read')&&g.actions.includes('aggregate_rows'));
      const text=prepared.some(({source:g})=>!g.grantType&&g.actions.includes('read')&&g.actions.includes('propose'));
      if(!table)return 'Choose table rows with reading and calculation.';
      if(!text)return 'Choose a passage with reading and proposed edits.';
    }
    if(peer.kind==='sources'&&!prepared.length)return 'Choose a source below.';
    return '';
  });

  function prepareSource(){
    if(!canPrepare||busy||!online)return;
    const start=grid||whole ? 0 : selectionStart;
    const actions=grid ? ['list','read',...(calculate ? ['describe_table','select_rows','aggregate_rows','preview_chart'] : [])]
      : ['list',...(read?['read']:[]),...(find?['get_outline','search_shared','compare_shared','get_connections']:[]),
        ...(draft?['draft']:[]),...(propose?['propose','propose_patch']:[]),...(output?['prepare_export']:[]),
        ...(propose||output?['cancel_operation']:[]),...(propose||output||draft?['get_operation_status']:[])];
    const item:Prepared={
      source:{docId:doc.id,name:doc.name,revision:doc.revision,start,end:start+workspaceText.length,text:workspaceText,
        ...(grid?{grantType:'rows' as const}:{}),actions},
      unsaved:isDirty,
      ...(grid&&dataRange?{rows:[...(dataRange.sourceRows??[])],columns:dataRange.table.header.map(column=>column.value)}:{})
    };
    prepared=[...prepared.filter(entry=>entry.source.docId!==doc.id),item];
    resetConsent();
    whole=false;
    reveal();
  }
  function approve(drafts=false){
    if(!online||busy||!peer?.workspace||(!peer.jobId&&!peer.connectionAccess)||(!drafts&&needs))return;
    const target=peer.id,job=peer.jobId;
    const draftOnly=peer.connectionAccess?drafts:peer.kind==='draft';
    const items=draftOnly?[]:prepared;
    // Electron IPC cannot clone the reactive array from the status snapshot.
    const previews=draftOnly||peer.connectionAccess?[]:[...(peer.previewIds??[])];
    const duration=minutes;
    const scopes=items.map(({source,rows})=>({...source,...(rows?{projectionRows:rows}:{}),client:target,...(duration==='manual'
      ?{duration:'manual' as const,expiresAt:Number.MAX_SAFE_INTEGER}
      :{expiresAt:Date.now()+duration*60000})}));
    void perform(async()=>{
      await bridge().approveWorkspace(target,job,scopes,(draftOnly||(!peer?.connectionAccess&&create))?duration:undefined,previews);
      if(!draftOnly)prepared=[];
      resetConsent();
      create=false;
      reveal();
    });
  }
  function end(){
    if(!peer?.workspace||!peer.jobId||busy||!online)return;
    const target=peer.id,job=peer.jobId;
    void perform(async()=>{
      await bridge().endJob(target,job);
      prepared=[];
      resetConsent();
      create=false;
    });
  }
  function preset(){
    workspace=!workspace;
    offerDiscovery=offerData=offerOutput=offerExpanded=resumeListening=workspace;
  }

  function reveal() {
    panel.closest('.copilot')?.scrollTo(0, 0);
  }
  onMount(() => {
    reveal();
    void refresh();
    const timer = setInterval(() => { now = Date.now(); if (!busy && !checking) void refresh(); }, 450);
    return () => { sequence++; clearInterval(timer); };
  });

  async function refresh() {
    const request = ++sequence;
    checking = true;
    try {
      const next = await bridge().status();
      if (request !== sequence) return;
      if(next.enabled&&!snapshot.enabled&&next.waves?.includes('D')&&request===1){
        studio=!!next.studio && preferredStudio;
        workspace=!studio&&preferredWorkspace;
      }
      online = true;
      const incoming = next.pending.some(p => !snapshot.pending.some(old => old.id === p.id));
      for (const old of snapshot.pending) {
        if (next.pending.some(p => p.id === old.id)) continue;
        delete codes[old.id];
        if (old.id !== handled && next.enabled && !next.clients.some(c => c.id === old.id))
          notice = 'Request ended. Start pairing again and keep the other app running.';
      }
      if (incoming) { notice = ''; message = ''; reveal(); }
      if (!next.enabled) {
        if(snapshot.enabled || prepared.length){prepared=[];prepare=false;workspace=false;studio=false;}
        notice = '';
        if (snapshot.enabled || snapshot.resumeListening !== next.resumeListening) {
          const saved=next.rememberedWaves??[];
          offerDiscovery=saved.includes('A');
          offerData=saved.includes('B');
          offerOutput=saved.includes('C');
          offerExpanded=saved.includes('D');
          resumeListening = !!next.resumeListening;
        }
      }
      if (client && !next.clients.some(c => c.id === client)) {
        const intentional = disconnecting === client;
        client = '';
        resetConsent();
        message = next.enabled && intentional ? 'Client disconnected. Its access has ended.' : '';
        if (next.enabled && !intentional && !incoming)
          notice = 'Pairing succeeded, then the connection closed. Access ended. Start a new connection in the other app.';
      }
      for (const grant of snapshot.grants) {
        if (!next.grants.some(active => active.id === grant.id)) notifyRevoked(grant.id);
      }
      now = Date.now();
      snapshot = next;
      // A job may span several tabs, each of which can remount this panel.
      const jobClients = next.clients.filter(entry => entry.job&&!entry.studio);
      if (!client && jobClients.length === 1) client = jobClients[0].id;
    } catch {
      if (request !== sequence) return;
      online = false;
      codes = {};
      resetConsent();
    } finally {
      if (request === sequence) checking = false;
    }
  }

  function pair(id: string, accept: boolean) {
    const code = codes[id] ?? '';
    if (busy || !online || (accept && !/^\d{6}$/.test(code))) return;
    const studioRequest=!!snapshot.pending.find(p=>p.id===id)?.studio;
    const workspaceRequest=snapshot.pending.find(p=>p.id===id)?.workspace===true;
    delete codes[id];
    handled = id;
    void perform(async () => {
      if (accept) {
        if(workspaceRequest&&!studioRequest)await bridge().confirm(id,code,true);
        else await bridge().confirm(id, code);
        if(!studioRequest)client = id;
      } else await bridge().deny(id);
      notice = '';
      message = accept ? '' : 'Pairing declined.';
    });
  }

  function notifyRevoked(id: string) {
    window.dispatchEvent(new CustomEvent('hearth-revoked', { detail: id }));
  }

  async function perform(action: () => Promise<unknown>) {
    if (busy) return;
    sequence++;
    busy = true;
    message = '';
    try {
      await action();
    } catch (error) {
      message = error instanceof Error ? error.message : 'Agent access could not be updated.';
    } finally {
      await refresh();
      handled = disconnecting = '';
      busy = false;
    }
  }

  function grant(quick = false) {
    if (!online || busy) return;
    if (quick ? !quickShare || !eligible || !shareUntil || shareUntil <= Date.now() : !canGrant) return;
    if (peer?.job && (!staging || !shareUntil || shareUntil <= Date.now())) return;
    const access = {
      client, docId: doc.id, name: doc.name, revision: doc.revision,
      start: grid ? 0 : selectionStart, end: (grid ? 0 : selectionStart) + scope.length, text: scope,
      ...(grid ? {grantType:'rows' as const} : {}),
      ...(quick || peer?.job ? {shareUntil} : {}),
      actions: quick ? ['list','read'] : grid ? [
        'list', ...(read ? ['read'] : []),
        ...(calculate ? ['describe_table','select_rows','aggregate_rows','preview_chart'] : []),
      ] : [
        ...(peer?.job || read || (find && discovery) ? ['list'] : []), ...(read ? ['read'] : []),
        ...(find && discovery ? ['get_outline','search_shared','compare_shared','get_connections'] : []),
        ...(draft ? ['draft'] : []), ...(propose ? ['propose'] : []),
        ...(dataTools && propose ? ['propose_patch'] : []),
        ...(outputTools && output ? ['prepare_export'] : []),
        ...(outputTools && (propose || output) ? ['cancel_operation'] : []),
        ...(discovery && (draft || propose || (outputTools && output)) ? ['get_operation_status'] : []),
      ],
      ...(minutes==='manual'
        ? {duration:'manual' as const,expiresAt:Number.MAX_SAFE_INTEGER}
        : {expiresAt:Date.now()+minutes*60_000}),
    };
    const duration = minutes;
    void perform(async () => {
      await bridge().grant(access);
      unsaved = false;
      read = draft = propose = find = calculate = output = false;
      message = peer?.job ? 'Selection added to job.' : duration === 'manual' ? 'Access granted until revoked or disconnected.' : duration === 1 ? 'Access granted for 1 minute.' : `Access granted for ${duration} minutes.`;
    });
  }

  function stageDraft(){
    if(!online||!staging||!expandedTools||!shareUntil||shareUntil<=Date.now()||busy)return;
    const target=client,until=shareUntil;
    void perform(async()=>{
      await bridge().stageDraft(target,until,minutes);
      message='Draft permission added. Review access and start the job.';
    });
  }

  function startJob() {
    if (!online || busy || !jobReady || !shareUntil || shareUntil <= Date.now()) return;
    const target = client;
    const until = shareUntil;
    void perform(async () => {
      await bridge().finishSharing(target, until);
      message = 'Job started. Review any requests from the app as it works.';
    });
  }

  function elapsed(ms:number) {
    if(ms<1000)return ms+' ms';
    if(ms<60000)return (ms/1000).toFixed(1)+' s';
    return Math.floor(ms/60000)+'m '+Math.floor(ms%60000/1000)+'s';
  }

  const actionNames: Record<string,string> = {
    list:'List selection metadata', read:'Read selection', draft:'Request new draft', propose:'Propose edits for review',
    get_outline:'Read outline', search_shared:'Find matching passages', compare_shared:'Compare shared passages', get_connections:'Follow shared references',
    describe_table:'Describe table', select_rows:'Filter rows', aggregate_rows:'Calculate totals', preview_chart:'Preview chart',
    propose_patch:'Propose reviewed patch', prepare_export:'Prepare export for review', cancel_operation:'Cancel own request', get_operation_status:'Check own review status',
  };
</script>

{#snippet durationControl()}
  <label>Grant duration
    <select bind:value={minutes}>
      <option value="manual">Until manually revoked</option>
      <option value={1}>1 minute</option><option value={5}>5 minutes</option><option value={15}>15 minutes</option>
    </select>
    {#if minutes==='manual'}<small>{peer?.connectionAccess?'Access continues across tasks until you revoke it, disconnect or lock. Editing a source ends access to it.':'No timer. Ending a job, disconnecting or locking ends access. Changes to a source revoke its grant.'}</small>{/if}
  </label>
{/snippet}

{#snippet grantCards(entries:BridgeStatus['grants'],scroll:boolean)}
  <ul class:staged-list={scroll}>
    {#each entries as grant (grant.id)}
      {@const owner = snapshot.clients.find(entry=>entry.id===grant.client)}
      {@const expiry=grant.duration==='manual'?'Until manually revoked or disconnected':'Until '+new Date(grant.expiresAt).toLocaleTimeString()}
      {@const tableScope = 'grantType' in grant && grant.grantType==='rows'}
      <li>
        <strong><bdi>{grant.name}</bdi></strong>
        <small><bdi>{owner?.name ?? 'Disconnected client'}</bdi> · {grant.client.slice(0,8)} · {owner?.connectionAccess ? 'Connection access' : owner?.job && !owner.jobStarted ? 'Staged' : 'Released'}</small>
        {#if grant.grantType==='draft'}
          <p>New unsaved drafts only. No existing files. {expiry}</p>
        {:else}
        <p>{tableScope ? `Table rows · all captured columns · ${grant.end-grant.start} UTF-16 units` : `UTF-16 units ${grant.start+1}–${grant.end}`} · Revision {grant.revision} · {expiry}</p>
        {/if}
        <small>{grant.actions.map(action=>actionNames[action]??action).join(' · ')}</small>
        <button disabled={busy} onclick={() => void perform(() => bridge().revoke(grant.revokeId??grant.id))}>Revoke</button>
      </li>
    {/each}
  </ul>
{/snippet}

{#snippet selectionFields()}
  <div class="permissions">
          {#if grid}
            <p>{rows && dataTools ? rows+' selected or visible rows · All columns · Read-only' : 'Choose up to 5,000 rows and 32 columns with a calculation-enabled client.'}</p>
          {:else}
            <p>{unique && scope.trim() ? `${scope.length} characters selected in ${doc.name}` : 'Highlight a unique passage in the document.'}</p>
          {/if}
          {#if (grid ? !!rows : unique) && scope.trim()}
            <details>
              <summary>Preview one {dirty(doc) || !doc.path ? 'unsaved' : 'saved'} passage · Revision {doc.revision}</summary>
              <pre>{scope}</pre>
              <p>The passage may mention private notes. Only this selection is shared.</p>
            </details>
            {#if !eligible}<p>Choose up to 250,000 characters.</p>{/if}
          {/if}
          {#if eligible}
            {#if discovery && !grid}
              <label><input type="checkbox" bind:checked={find} disabled={!eligible}/> Find and follow references</label>
              <small>Includes outlines, matching passages, links and comparisons.</small>
            {/if}
            <label><input type="checkbox" bind:checked={read} onchange={event=>{if(!event.currentTarget.checked)calculate=false}} /> Allow reading this selection</label>
            {#if grid && dataTools}
              <label><input type="checkbox" bind:checked={calculate} disabled={!read} /> Calculate, filter and chart these rows</label>
            {/if}
            {#if expandedTools}
              <small>{grid ? 'Filtering returns row values. Allow reading before calculation.' : 'Read access includes evidence and report previews.'}</small>
            {/if}
            {#if !grid}
              {#if outputTools}<label><input type="checkbox" bind:checked={output}/> Prepare an output for my review</label>{/if}
              <label><input type="checkbox" bind:checked={draft} /> Allow creation of a new draft</label>
              <label><input type="checkbox" bind:checked={propose} /> Allow edits to be proposed for review</label>
              {#if discovery && (propose || draft)}<small>This client may check the status of its own requests until expiry, including after edits.</small>{/if}
            {/if}
            {#if dirty(doc) || !doc.path}
              <label><input type="checkbox" bind:checked={unsaved} /> Include this unsaved selection</label>
            {/if}
            {@render durationControl()}
            {#if peer?.job||grid||read||(find&&discovery)}<small>Includes the file name and selected range.</small>{/if}
            <button class="primary" onclick={() => grant()} disabled={!canGrant || busy}>{staging ? 'Add to job' : 'Grant access'}</button>
          {/if}
  </div>
{/snippet}

{#snippet workspaceSources()}
  {#each prepared as item (item.source.docId)}
    <div class="prepared">
      <div class="timer">
        <strong><bdi>{item.source.name}</bdi></strong>
        <button class="disconnect" aria-label={'Remove '+item.source.name} disabled={busy} onclick={()=>prepared=prepared.filter(entry=>entry!==item)}>Remove</button>
      </div>
      <small>Revision {item.source.revision} · {item.unsaved?'Unsaved':'Saved'}</small>
      {#if !current(item)}
        <p class="warning">Source changed or closed.</p>
      {:else}
        <details>
          <summary>{item.rows ? item.rows.length+(item.rows.length===1?' row':' rows')+' · '+item.columns?.length+' columns' : item.source.text.length+' characters'}</summary>
          {#if item.rows}<p>Source data rows {item.rows.join(', ')}</p><p>Columns {item.columns?.join(', ')}</p>{/if}
          <pre>{item.source.text}</pre>
          <small>{item.source.actions.map(action=>actionNames[action]??action).join(' · ')}</small>
        </details>
        <small>{item.source.actions.map(action=>({read:'Read',draft:'Draft',propose:'Suggest edits',get_outline:'Search and compare',aggregate_rows:'Calculate and chart',prepare_export:'Prepare export'} as Record<string,string>)[action]).filter(Boolean).join(' · ')}</small>
      {/if}
    </div>
  {/each}
  {#if needs}<p class="warning" role="status">{needs}</p>{/if}
  <div class="permissions" class:captured={prepared.some(item=>item.source.docId===doc.id&&current(item))}>
    <h4 class="current"><bdi>{doc.name}</bdi></h4>
    {#if grid}
      <p>{rows?rows+' selected or visible rows · All columns':'Choose up to 5,000 visible rows, 32 columns and 80,000 cells.'}</p>
    {:else}
      <label><input type="checkbox" bind:checked={whole}/> Use this entire document</label>
      {#if !whole && !unique}<p>Highlight a unique passage or choose the whole document.</p>{/if}
    {/if}
    {#if workspaceText.length>250000}<p>Choose up to 250,000 characters.</p>{/if}
    {#if workspaceEligible}
      <details><summary>Preview {workspaceText.length} characters · Revision {doc.revision}</summary><pre>{workspaceText}</pre></details>
      <label><input type="checkbox" bind:checked={read} onchange={event=>{if(!event.currentTarget.checked)calculate=false}}/> Allow reading this selection</label>
      {#if grid}
        <label><input type="checkbox" disabled={!read} bind:checked={calculate}/> Calculate, filter and chart these rows</label>
        <small>Filtering returns row values. Allow reading before calculation.</small>
      {:else}
        <label><input type="checkbox" bind:checked={propose}/> Allow edits to be proposed for review</label>
        <details>
          <summary>More actions</summary>
          <label><input type="checkbox" bind:checked={find}/> Find and compare passages</label>
          <label><input type="checkbox" bind:checked={draft}/> Request a draft from this source</label>
          <label><input type="checkbox" bind:checked={output}/> Prepare export for review</label>
        </details>
      {/if}
      {#if isDirty}<label><input type="checkbox" bind:checked={unsaved}/> Include this unsaved selection</label>{/if}
      <button class="outline" onclick={prepareSource} disabled={busy||!canPrepare}>{prepared.some(item=>item.source.docId===doc.id)?'Replace prepared source':'Add source'}</button>
    {/if}
  </div>
{/snippet}

<section class="agent-panel" bind:this={panel} aria-label="Local agent access">
  <div class="state" class:enabled={online && snapshot.enabled}>
    <strong>{!online ? 'Checking connection…' : !snapshot.enabled ? 'Local access off' : snapshot.pending.length ? 'Pairing requested' : snapshot.clients.length ? 'Connected' : 'Listening'}</strong>
    {#if snapshot.enabled}<button onclick={() => void perform(() => bridge().stop())} disabled={busy}>Turn off</button>{/if}
  </div>
  {#if snapshot.timings?.length}
    <details class="setup timing" class:studioTiming={studioClients.length>0}>
      <summary>
        <span>Activity</span>
        <span class="phase" class:waitingForUser class:executing role="status">{phase}</span>
        {#if last}<small>{last.client} · {last.label} · {last.durationMs===undefined?elapsed(Math.max(0,now-last.at))+' ago':elapsed(last.durationMs)}</small>{/if}
      </summary>
      <ol>
        {#each snapshot.timings as item}
          <li>
            <div><strong>{item.label}</strong>
              {#if item.durationMs !== undefined}<span>{elapsed(item.durationMs)}</span>{/if}
            </div>
            <small>{new Date(item.at).toLocaleTimeString()} · {item.client}</small>
          </li>
        {/each}
      </ol>
    </details>
  {:else if snapshot.activity.length}
    <details>
      <summary>Activity</summary>
      <ul>{#each snapshot.activity as entry}<li>{entry}</li>{/each}</ul>
    </details>
  {/if}
  {#if !snapshot.enabled && snapshot.resumeListening}
    <p class="warning">Listening is paused. Your tool choices are saved for the next launch.</p>
    <button class="outline" disabled={busy || !online} onclick={()=>void perform(()=>bridge().setResumeListening(false))}>Forget startup setting</button>
  {/if}
  {#if snapshot.availabilityError}<p role="alert" class="warning">{snapshot.availabilityError}</p>{/if}
  {#if !online}<p role="status">Waiting for Hearth to report local access. New access is paused. Existing grants may still be active.</p>{/if}
  {#if message}<p role="status" class="feedback">{message}</p>{/if}
  {#if notice}<p role="status" class="warning">{notice}</p>{/if}
  {#each snapshot.pending as pending (pending.id)}
    <form onsubmit={event => {event.preventDefault(); pair(pending.id, true)}}>
      <h3>Pair <bdi>{pending.name}</bdi></h3>
      {#if snapshot.pending.length > 1}<small>Request {pending.id.slice(0,8)}</small>{/if}
      <strong class="clock">Pairing code expires in {seconds(pending.until)}s</strong>
      {#if pending.studio}
        <small>Bridge key <bdi>{pending.studio.fingerprint.slice(0,16)}</bdi></small>
        <p>Pair first, then choose folders and an access level.</p>
      {:else if pending.workspace}
        <div class="creation">
          <strong>Allow automatic drafts</strong>
          <p>This app can create new unsaved documents and tables. It can only read existing content you share.</p>
          <p>Access continues across tasks until revoked or disconnected. You review edits, saves and exports.</p>
        </div>
      {/if}
      <p>Enter the six digits from the other app only if you started this request.</p>
      <label>Pairing code
        <input aria-label={'Pairing code for '+pending.name} class="code" type="password" inputmode="numeric" autocomplete="off"
          placeholder="– – – – – –" maxlength="6" disabled={!online || busy} bind:value={codes[pending.id]} />
      </label>
      <button class="primary" disabled={!online || busy || pending.until <= now || !/^\d{6}$/.test(codes[pending.id] ?? '')}>{pending.workspace&&!pending.studio?'Pair and allow drafts':'Confirm pairing'}</button>
      <button type="button" disabled={busy} onclick={() => pair(pending.id,false)}>Deny pairing</button>
    </form>
  {/each}
  {#if !snapshot.pending.length && !snapshot.clients.length}
    <article>
      <h3>{snapshot.enabled ? 'Waiting for a request' : 'Connect a local app'}</h3>
      {#if !snapshot.enabled || !studio}
      <p>{snapshot.enabled ? 'Request a job or list shared documents in your app, then enter the code here.' : 'Enable local access first. Pairing alone gives no access to your files.'}</p>
      {:else}
        <p>Paste your Studio configuration into your local MCP app. Run a tool to pair.</p>
      {/if}
      {#if !snapshot.enabled}
        {#if studioSupported}
          <label><input type="checkbox" checked={studio} onchange={studioPreset}/> Studio access</label>
          <small>Work across folders with full, supervised or read-only access. Choose permissions after pairing.</small>
        {/if}
        {#if !studio && snapshot.murage && snapshot.supportedWaves?.includes('D')}
          <label><input type="checkbox" checked={workspace} onchange={preset}/> Workspace mode</label>
          <small>Offer document, analysis and report tools. Remember setup when Hearth opens.</small>
        {/if}
        {#if !workspace&&!studio}
        <p>Choose tools for your app, then copy your settings below.</p>
        <details><summary>Optional tools</summary>
          <div class="permissions">
          <label><input type="checkbox" bind:checked={offerDiscovery}/> Offer scoped search and review status to compatible clients</label>
          <label><input type="checkbox" bind:checked={offerData}/> Offer calculations and reviewed patches</label>
          {#if snapshot.supportedWaves?.includes('C')}
            <label><input type="checkbox" bind:checked={offerOutput}/> Offer import and export previews</label>
          {/if}
          {#if snapshot.supportedWaves?.includes('D')}
            <label><input type="checkbox" bind:checked={offerExpanded} disabled={!expandedPrerequisites}/> Offer expanded document, data and report tools (3.0)</label>
            <small>{expandedPrerequisites ? 'Expanded tools still require explicit grants for each selection.' : 'Select all three optional tool groups above to enable this choice.'}</small>
          {/if}
          </div>
        </details>
        {/if}
        {#if snapshot.murage}
          <label><input type="checkbox" bind:checked={resumeListening}/> Listen when Hearth opens</label>
          <small>{studio?'Restore the listener when the app starts. Only remembered agents can reconnect automatically.':'Remember these tools. Each new connection still needs approval.'}</small>
        {/if}
        <button class="primary" onclick={() => void perform(() => bridge().start({resumeListening,waves:[...(offerDiscovery?['A']:[]),...(offerData?['B']:[]),...(offerOutput?['C']:[]),...(offerExpanded&&expandedPrerequisites?['D']:[])]}))} disabled={busy || !online}>Enable local agents</button>
      {/if}
    </article>
  {/if}
  {#if snapshot.enabled}
    {#each studioClients as entry (entry.id)}
      {#if entry.studio}
        <StudioAccess client={entry.id} name={entry.name} studio={entry.studio} rememberedMode={saved.find(p=>p.id===entry.studio?.configId)?.mode} available={online&&!busy} {refresh}/>
      {/if}
    {/each}
    {#if online && !studio && !snapshot.clients.length && snapshot.murage && snapshot.waves?.includes('D')}
      <details class="setup" bind:open={prepare}>
        <summary>Prepare sources ({prepared.length})</summary>
        <p>Local only. Switch tabs to add more. You choose what to share after pairing.</p>
        {@render workspaceSources()}
      </details>
    {/if}
    {#if scopedClients.length}
      {#if peer?.workspace && online}
        <article class="live">
          <h3><bdi>{peer.name}</bdi> · {peer.id.slice(0,8)}</h3>
          <small>Client label supplied by the app</small>
          {#if peer.connectionAccess}
            {@const automatic=jobGrants.find(g=>g.grantType==='draft')}
            {#if peer.jobId}
              <strong>{peer.kind==='comparison'?'Compare data and text':peer.kind==='draft'?'Create draft':'Current task'}</strong>
              <p>{peer.review?'Review pending':peer.running??(peer.needsRefresh||!peer.jobStarted?'More access needed. Check the sources below.':'Using approved access.')}</p>
              <button class="disconnect" disabled={busy} onclick={end}>{peer.jobStarted?'End task':'Decline task'}</button>
              <small>Pending requests end. Approved access remains.</small>
            {/if}
            {#if automatic}
              <p>Automatic unsaved drafts allowed. You review edits, saves and exports.</p>
            {:else}
              <details>
                <summary>Allow automatic drafts</summary>
                <p>The app can create unsaved documents and tables without a prompt.</p>
                {@render durationControl()}
                <button class="outline" disabled={busy} onclick={()=>approve(true)}>Enable automatic drafts</button>
              </details>
            {/if}
            {#if peer.kind==='comparison' && (peer.needsRefresh||!peer.jobStarted)}
              <small>Comparison needs table reading and calculation plus a readable passage with proposed edits.</small>
            {/if}
            {#if prepared.length || peer.needsRefresh || (peer.jobId&&!peer.jobStarted&&peer.kind!=='draft')}
              {@render workspaceSources()}
            {:else}
              <details><summary>Add or refresh sources</summary>{@render workspaceSources()}</details>
            {/if}
            {#if prepared.length}
              {@render durationControl()}
              <small>The app can keep data it receives. These permissions apply across tasks.</small>
              <button class="primary" disabled={busy||!!needs} onclick={()=>approve()}>Share with <bdi>{peer.name}</bdi> · {peer.id.slice(0,8)}</button>
            {/if}
          {:else if peer.jobId}
            <strong>{peer.kind==='draft'?'Create from scratch':peer.kind==='comparison'?'Compare data and text':'Workspace job'} · {peer.jobId.slice(0,8)}</strong>
            {#if peer.jobStarted}
              <p>{peer.review?'Review pending':peer.running??(peer.needsRefresh?'A required permission ended. Refresh access or end the job.':jobGrants.length||peer.previews?'Access approved.':'No usable access. Approve a source or end the job.')}</p>
            {:else}
              <p>Check access before sharing.</p>
            {/if}
            {#if peer.kind==='draft'}
              <p>New documents and tables only. Each draft needs review. No existing files shared.</p>
            {:else}
              {#if peer.previews}<p>{peer.previews} import previews</p>{/if}
              {#if peer.kind==='custom'&&!peer.jobStarted}
                <label><input type="checkbox" bind:checked={create}/> Allow new drafts without a source</label>
              {/if}
              {#if !peer.jobStarted || peer.needsRefresh || !jobGrants.length || prepared.length}
                {@render workspaceSources()}
              {:else}
                <details><summary>Add or refresh a source</summary>{@render workspaceSources()}</details>
              {/if}
            {/if}
            {#if !peer.jobStarted || (peer.kind==='draft' ? !jobGrants.some(g=>g.grantType==='draft') : prepared.length>0)}
              {@render durationControl()}
              <small>The app can keep any data it receives.</small>
              <button class="primary" disabled={busy||!!needs||!(peer.kind==='draft'||create||prepared.length||peer.previews)} onclick={()=>approve()}>
                {peer.jobStarted?'Approve additional access':peer.kind==='draft'?'Allow reviewed drafts':'Approve job'}
              </button>
            {/if}
            <button class="disconnect" disabled={busy} onclick={end}>{peer.jobStarted?'End job':'Decline job'}</button>
          {:else}
            <p>Ready for the app to request a job. You can prepare sources first.</p>
            <details><summary>Prepare sources ({prepared.length})</summary>{@render workspaceSources()}</details>
          {/if}
        </article>
      {:else if peer?.job && online && peer.jobStarted}
        <article class="live">
          <h3><bdi>{peer.name}</bdi> job active</h3>
          <small>Client name supplied by the app · {peer.id.slice(0,8)}</small>
          <p>Review requests here. You can revoke access or disconnect at any time.</p>
        </article>
      {:else if peer && online && waiting && shareUntil}
        <article class="live">
          <div class="timer"><h3><bdi>{peer.name}</bdi> is waiting</h3><strong class="clock">{seconds(shareUntil)}s</strong></div>
          {#if peer.job}
            <small>Client label supplied by the app · {peer.id.slice(0,8)}</small>
            {#if jobReady}
              <p>Review what you’ve added. Switch tabs to add more, or start the job now.</p>
              {#if peer.previews}<p>Import previews · {peer.previews}</p>{/if}
              {#if jobGrants.length}{@render grantCards(jobGrants,true)}{/if}
              <button class="primary" disabled={busy} onclick={startJob}>Start job</button>
            {:else}
              <p class="step">{expandedTools?'Choose what the app can do, then start the job.':'Add a source to begin. Nothing is shared until you start the job.'}</p>
            {/if}
            {#if expandedTools && !jobGrants.some(g=>g.grantType==='draft')}
              <div class="creation">
                <strong>Create from scratch</strong>
                <p>Create a document or table without sharing files. You review each draft.</p>
                {#if !eligible}{@render durationControl()}{/if}
                <button class="outline" onclick={stageDraft} disabled={busy}>Add draft permission</button>
                {#if eligible}<small>{minutes==='manual'?'Until manually revoked or disconnected.':'Up to '+minutes+' min or until this connection ends.'}</small>{/if}
              </div>
            {/if}
            <h4 class="current"><bdi>{doc.name}</bdi></h4>
            {@render selectionFields()}
            {#if !jobReady}<button class="primary" disabled>Start job</button>{/if}
          {:else if quickShare}
            {#if eligible}
              <p>{doc.name} · {scope.length} characters</p>
              <pre class="excerpt">{scope}</pre>
            {:else}
              <p>{scope.length > 250000 ? 'Select up to 250,000 characters.' : 'Highlight a passage that appears just once in the document.'}</p>
            {/if}
            <p>Read only · This selection and its document name. You can revoke access at any time.</p>
            {@render durationControl()}
            <button class="primary share" disabled={busy || !eligible} onclick={() => grant(true)}>Share selected text with <bdi>{peer.name}</bdi></button>
            <small>Client name supplied by the app · {peer.id.slice(0,8)}</small>
          {:else if !snapshot.grants.some(entry => entry.client === client && entry.actions.includes('list'))}
            <p>Review the selection and permissions below before sharing.</p>
          {/if}
        </article>
      {:else if peer?.job && online}
        <p role="status">Paired with <bdi>{peer.name}</bdi> · {peer.id.slice(0,8)}. Wait for the app to request sharing before adding selections to a job.</p>
      {:else if peer && online && shareUntil !== undefined && !snapshot.grants.some(entry => entry.client === client)}
        <p class="warning" role="status">The wait ended. You're still paired. Check active access before starting another request.</p>
      {/if}
      {#if otherGrants.length}
        <h4>Active access</h4>
        {@render grantCards(otherGrants,false)}
      {/if}
      {#if client && online && !peer?.job && !peer?.connectionAccess}
        <details class="setup" open={!quickShare}>
          <summary>{quickShare ? 'Other permissions' : 'Share a selection'}</summary>
          {@render selectionFields()}
        </details>
      {/if}
      <article>
        <label>Paired client
          <select aria-label="Paired client" disabled={busy} bind:value={client}>
            <option value="">Choose a paired client</option>
            {#each scopedClients as entry (entry.id)}
              <option value={entry.id}>{entry.name} ({entry.id.slice(0, 8)})</option>
            {/each}
          </select>
        </label>
        {#if client}<button class="disconnect" onclick={() => void perform(() => { disconnecting = client; return bridge().disconnect(client); })} disabled={busy}>Disconnect client</button>{/if}
        {#if !snapshot.grants.length}<p>No files shared</p>{/if}
      </article>
    {/if}
    {#if snapshot.murage || snapshot.resumeListening}
      <label class="listen"><input type="checkbox" disabled={busy||!online} checked={!!snapshot.resumeListening}
        onchange={event=>{const enabled=event.currentTarget.checked;void perform(()=>bridge().setResumeListening(enabled));}}/> Listen when Hearth opens</label>
    {/if}
    <ConnectionSettings bind:studio studioCount={snapshot.studio?.toolCount} studioSupported={!!studioSupported} bind:workspace stable={!!snapshot.murage} count={offeredToolCount} available={online && !busy}/>
  {/if}
  {#if snapshot.studio?.error}<p class="warning" role="alert">{snapshot.studio.error}</p>{/if}
  {#if saved.length}
    <details class="setup">
      <summary>Remembered agents ({saved.length})</summary>
      {#each saved as entry (entry.id)}
        <div class="studio-item">
          <strong><bdi>{entry.name}</bdi> · {entry.id.slice(0,8)}</strong>
          {#if entry.running}<strong>Writing files</strong>{/if}
          <small>{entry.mode} · {entry.reconnect?'Automatic reconnection':'Pair on reconnect'}</small>
          {#each entry.roots as root}<small><bdi>{root.path}</bdi></small>{/each}
          <button class="disconnect" disabled={busy} onclick={()=>void perform(()=>bridge().forgetStudio(entry.id))}>Stop and forget</button>
        </div>
      {/each}
    </details>
  {/if}
  {#if history.length}
    <details class="setup">
      <summary>Agent file history</summary>
      {#each history as item (item.id)}
        <div class="studio-item">
          <strong><bdi>{item.name}</bdi> · {item.id.slice(0,8)}</strong>
          <small>{new Date(item.at).toLocaleString()} · {item.count} changes · {item.status}</small>
          {#each item.preserved??[] as target}<small>Kept <bdi>{target}</bdi></small>{/each}
          {#each item.copies??[] as copy}<small>Recovered <bdi>{copy}</bdi></small>{/each}
          {#if item.status==='completed'||item.status==='pending'||item.status==='restoring'}
            <button class="outline" disabled={!online||busy} onclick={()=>void perform(()=>bridge().rollbackStudio(item.id))}>Undo batch</button>
          {/if}
        </div>
      {/each}
    </details>
  {/if}
</section>

<style>
  .studio-item{display:grid;gap:6px;margin-top:10px;padding-top:10px;border-top:1px solid #d6e1e5;font-size:13px;overflow-wrap:anywhere}

  .agent-panel { display:grid; gap:12px; grid-template-columns:minmax(0,1fr); overflow-wrap:anywhere; color:#203043; line-height:1.45 }
  .state { display:flex; align-items:center; justify-content:space-between; min-height:30px }
  .state strong { display:flex; align-items:center; gap:7px; font-size:12px; padding:5px 10px; border-radius:20px; background:#e7edef }
  .state strong:before { content:''; background:currentColor; width:7px; height:7px; border-radius:50% }
  .enabled strong, .feedback { color:#155f55; background:#e3f1ee }
  .agent-panel :is(article,form,.setup,li) { display:grid; grid-template-columns:minmax(0,1fr); gap:10px; padding:14px; border:1px solid #d6e1e5; border-radius:12px; background:white; box-shadow:0 2px 6px #20304306 }
  .agent-panel form, .agent-panel .live { border-top:3px solid #087368 }
  .timer {display:flex; align-items:center; justify-content:space-between; gap:6px}
  .timer .clock {flex:none;white-space:nowrap}
  .clock {color:#155f55; background:#e3f1ee; padding:4px 8px; border-radius:7px; font-size:12px; font-variant-numeric:tabular-nums}
  .agent-panel .excerpt {margin:0; padding:9px; font:inherit; background:#f4f7f8; max-height:6rem; border-left:3px solid #087368}
  .agent-panel button.share {display:block; padding:8px; white-space:normal; overflow-wrap:anywhere}
  .agent-panel :is(h3,h4,p,ul) { margin:0; padding:0 }
  .agent-panel h3 { font-size:15px; letter-spacing:-.02em }
  .agent-panel p, small { font-size:12px; color:#506276 }
  .agent-panel .warning, .agent-panel .feedback { padding:9px 11px; border-radius:8px }
  .agent-panel .warning { color:#91421f; background:#fff1e5 }
  .agent-panel label { display:grid; gap:6px; font-size:12px; font-weight:600 }
  label:has(input[type=checkbox]) { grid-template-columns:auto 1fr; align-items:start; font-weight:400; font-size:13px }
  .agent-panel input[type=checkbox] { margin:3px 0; accent-color:#087368 }
  .agent-panel :is(input:not([type=checkbox]), select) { width:100%; min-width:0; font-weight:400 }
  .agent-panel input.code { font:600 21px/1.4 ui-monospace,monospace; letter-spacing:.18em; text-align:center; padding:9px 0; border-radius:8px; border:1px solid #087368; background:#f5fcfa }
  .agent-panel input.code:disabled { border:1px dashed #a9bcc3; background:#f4f7f8; opacity:1 }
  .code::placeholder { letter-spacing:0; color:#72868c }
  .agent-panel button { font-weight:600; color:#17665b; min-height:30px }
  .agent-panel .state button,.agent-panel .disconnect { color:#91421f; font-size:12px }
  .agent-panel button.primary {white-space:normal;overflow-wrap:anywhere; color:white; min-height:36px; padding:8px 12px; width:100% }
  .permissions.captured {display:none}
  .permissions {display:grid;grid-template-columns:minmax(0,1fr);gap:10px}
  .agent-panel .current {padding-top:10px;border-top:1px solid #d6e1e5}
  .agent-panel .step {color:#155f55}
  .agent-panel .permissions button.outline {border:1px solid #a6c7c1;border-radius:7px;background:white;padding:8px}
  .agent-panel .prepared {display:grid;grid-template-columns:minmax(0,1fr);gap:3px;padding:6px 10px 10px;background:#f4f8f8;border-radius:8px}
  .agent-panel .prepared .disconnect {flex:none;padding:2px 4px;background:transparent}
  .agent-panel .prepared summary {font-size:12px}
  .agent-panel .creation {display:grid;gap:8px;padding:12px;background:#f4f8f8;border-radius:8px}
  .agent-panel .creation button {background:white;border:1px solid #a6c7c1;padding:8px 10px}
  .agent-panel .creation button:hover {background:#e2f1ee}
  .agent-panel .timing {position:sticky;top:0;z-index:1;padding:10px 12px}
  /* No overlay on folder names or keyboard targets during direct access. */
  .agent-panel .timing.studioTiming {position:static;padding:7px 12px}
  .timing summary {display:grid;grid-template-columns:auto 1fr;align-items:center;gap:4px 8px;list-style:none}
  .timing summary::-webkit-details-marker {display:none}
  .timing summary>span:first-child::before {content:'▸ ';color:#17665b}
  .timing[open] summary>span:first-child::before {content:'▾ '}
  .timing summary small {grid-column:1/-1;font-weight:400}
  .phase {display:flex;align-items:center;gap:5px;justify-self:end;font-size:12px;color:#506276;text-align:right}
  .phase::before {content:'';background:currentColor;width:7px;height:7px;flex:none;border-radius:50%}
  .phase.waitingForUser {color:#91421f}
  .phase.executing {color:#086c61}
  .phase.executing::before {width:9px;height:9px;background:transparent;border:2px solid #c0ded9;border-top-color:currentColor}
  @media(prefers-reduced-motion:no-preference){.phase.executing::before {animation:work 900ms linear infinite}}
  @keyframes work {to {transform:rotate(1turn)}}
  .timing ol {padding:0;margin-bottom:0;max-height:280px;overflow-y:auto}
  .agent-panel .timing li {border:0;border-radius:0;box-shadow:none;border-top:1px solid #e1e8eb;padding:9px 0;gap:2px;font-size:12px}
  .timing li div {display:flex;gap:8px;justify-content:space-between}
  .timing li span {white-space:nowrap;font-variant-numeric:tabular-nums;color:#155f55}
  summary { cursor:pointer; font-weight:600; color:#17665b }
  details > :not(summary) { margin-top:9px }
  pre { white-space:pre-wrap; max-height:12rem; overflow:auto; overflow-wrap:anywhere }
  ul { display:grid; gap:6px; list-style:none }
  .staged-list { max-height:10rem; overflow-y:auto }
</style>
