<script lang="ts">
  import { onMount } from 'svelte'
  import Discovery from './vault-discovery-panel.svelte'
  import { ArrowLeft, ArrowRight, ArrowUpRight, FileText, Folder, Search } from '@lucide/svelte'
  import { connectionsFor, vaultNetwork, notePaths } from './connections'
  import type { VaultFile, VaultIndex } from './vault-resolve'

  let { index, activePath, onOpen, onClose, revisionIdentity = '' }: {
    index: VaultIndex
    activePath: string | null
    onOpen(file: VaultFile, line?: number, context?: string, expected?: string): void
    revisionIdentity?: string
    onClose(): void
  } = $props()
  type Edge = ReturnType<typeof connectionsFor>['incoming'][number]
  type Direction = 'both' | 'mutual' | 'incoming' | 'outgoing'
  let mode = $state<'note' | 'vault' | 'graph' | 'discovery'>('note')
  let focusPath = $state<string | null>(null)
  let direction = $state<Direction>('both')
  let search = $state('')
  let incomingPage = $state(0)
  let outgoingPage = $state(0)
  let folderPage = $state(0)
  let notesPage = $state(0)
  let folder = $state('')
  let depth = $state<1|2>(2)
  let graphFolder = $state('')
  let graphPage = $state(0)
  let history = $state<string[]>([])
  let future = $state<string[]>([])
  let back: HTMLButtonElement
  const noteSize = 6
  const folderSize = 8
  const graph = $derived(connectionsFor(index, focusPath ?? activePath ?? ''))
  const network = $derived(vaultNetwork(index))
  const term = $derived(search.trim().toLowerCase())
  const matches = (file: VaultFile, query: string) => `${file.name} ${file.relative} ${file.aliases.join(' ')}`.toLowerCase().includes(query)
  const incoming = $derived(graph.incoming.filter(edge => matches(edge.file, term) && (direction !== 'mutual' || edge.mutual)))
  const outgoing = $derived(graph.outgoing.filter(edge => matches(edge.file, term) && (direction !== 'mutual' || edge.mutual)))
  const groups = $derived(network.folders.filter(group => group.name.toLowerCase().includes(term) || group.notes.some(file => matches(file, term))))
  const group = $derived(groups.find(item => item.name === folder) ?? groups[0])
  const notes = $derived(group?.notes.filter(file => !term || group.name.toLowerCase().includes(term) || matches(file, term)) ?? [])
  const hub = { x: 340, y: 220 }
  const related = $derived.by(() => {
    if (!group) return []
    const counts = new Map<string, { incoming: number; outgoing: number }>()
    for (const edge of network.edges) {
      if (edge.from !== group.name && edge.to !== group.name) continue
      const name = edge.from === group.name ? edge.to : edge.from
      const entry = counts.get(name) ?? { incoming: 0, outgoing: 0 }
      if (edge.from === group.name) entry.outgoing += edge.count
      else entry.incoming += edge.count
      counts.set(name, entry)
    }
    return [...counts].map(([name, count]) => ({ name, ...count })).sort((a, b) =>
      (b.incoming + b.outgoing) - (a.incoming + a.outgoing) || a.name.localeCompare(b.name))
  })
  const totals = $derived(related.reduce((sum, item) => ({
    incoming: sum.incoming + item.incoming, outgoing: sum.outgoing + item.outgoing,
  }), { incoming: 0, outgoing: 0 }))
  const nodePoints = $derived(related.slice(folderPage * folderSize, (folderPage + 1) * folderSize).map((item, i, page) => {
    const angle = -Math.PI / 2 + i * 2 * Math.PI / page.length
    const dx = Math.cos(angle) * 242
    const dy = Math.sin(angle) * 167
    const x = hub.x + dx
    const y = hub.y + dy
    const nearHub = Math.min(92 / Math.abs(dx), 36 / Math.abs(dy))
    const nearNode = 1 - Math.min(81 / Math.abs(dx), 32 / Math.abs(dy))
    return { item, x, y, line: {
      x1: hub.x + dx * nearHub, y1: hub.y + dy * nearHub,
      x2: hub.x + dx * nearNode, y2: hub.y + dy * nearNode,
    } }
  }))
  const location = (file: VaultFile) => file.relative.includes('/') ? file.relative.slice(0, file.relative.lastIndexOf('/')) : 'Vault root'

  const targets = $derived(index.files.filter(file => file.kind === 'note'))
  const center = $derived(graph.file?.kind === 'note' ? graph.file : targets[0])
  const graphFolders = $derived([...new Set(targets.map(location))].sort())
  const paths = $derived(mode === 'graph' && center ? notePaths(index,center.path,depth,direction) : [])
  const routes = $derived(paths.filter(route => (!graphFolder || location(route.file) === graphFolder) && matches(route.file,term)))
  function recenter(path:string, travel:'back'|'next'|'new' = 'new') {
    if (!center || center.path === path) return
    if (travel === 'back') {
      future.push(center.path)
      history.pop()
    } else {
      history.push(center.path)
      if (travel === 'next') future.pop()
      else future = []
    }
    focusPath = path
    graphFolder = ''
    search = ''
    resetPages()
  }
  onMount(() => back?.focus())

  function resetPages() {
    graphPage = 0
    incomingPage = 0
    outgoingPage = 0
    folderPage = 0
    notesPage = 0
  }
  function switchMode(value: typeof mode) {
    if (value === 'vault' && graph.file) {
      folder = graph.file.relative.includes('/') ? graph.file.relative.split('/')[0] : 'Vault root'
    }
    mode = value
    search = ''
    resetPages()
  }
  function inspect(file: VaultFile) {
    if (file.kind !== 'note') return
    history = []
    future = []
    focusPath = file.path
    switchMode('note')
  }
  function selectFolder(name: string) {
    folder = name
    folderPage = 0
    notesPage = 0
  }
</script>

{#snippet pager(page: number, total: number, size: number, label: string, onPage: (next: number) => void)}
  {#if total > size}
    <nav class="page-controls" aria-label={label}>
      <button type="button" aria-label={`Previous ${label}`} disabled={page <= 0} onclick={() => onPage(page - 1)}><ArrowLeft size={16}/></button>
      <span>{page + 1} of {Math.ceil(total / size)}</span>
      <button type="button" aria-label={`Next ${label}`} disabled={(page + 1) * size >= total} onclick={() => onPage(page + 1)}><ArrowRight size={16}/></button>
    </nav>
  {/if}
{/snippet}

{#snippet relation(edge: Edge)}
  <li class="relation" class:bilateral={edge.mutual}>
    <button type="button" class="node-text" onclick={() => edge.file.kind === 'note' ? inspect(edge.file) : onOpen(edge.file)}
      title={edge.file.kind === 'note' ? 'Show connections for ' + edge.file.name : 'Open ' + edge.file.name}>
      <strong>{edge.file.name}</strong>
      <small title={edge.file.relative}>{location(edge.file)}</small>
    </button>
    <button class="open-file" type="button" aria-label={'Open ' + edge.file.name} onclick={() => onOpen(edge.file)}><ArrowUpRight size={16}/></button>
    {#if edge.context}<small class="edge-excerpt">{edge.context}</small>{/if}
    <div class="relation-meta">
      <span>{edge.embed ? 'Embed, ' : ''}line {edge.line}</span>
      {#if edge.count > 1}<span>{edge.count} mentions</span>{/if}
      {#if edge.mutual}<span class="mutual">Linked both ways</span>{/if}
    </div>
  </li>
{/snippet}

<section class="connections" aria-labelledby="connections-heading">
  <header class="connection-header">
    <button bind:this={back} type="button" class="back" onclick={onClose}><ArrowLeft size={16}/> Back to document</button>
    <h1 id="connections-heading">Connections</h1>
    <div class="controls">
      <div class="switch" role="group" aria-label="Connections view">
        <button type="button" aria-pressed={mode === 'note'} onclick={() => switchMode('note')}>This note</button>
        <button type="button" aria-pressed={mode === 'graph'} onclick={() => switchMode('graph')}>Note graph</button>
        <button type="button" aria-pressed={mode === 'vault'} onclick={() => switchMode('vault')}>Whole vault</button>
        <button type="button" aria-pressed={mode === 'discovery'} onclick={() => switchMode('discovery')}>Discover</button>
      </div>
      {#if mode !== 'discovery'}
      <label class="search"><Search size={16}/><input type="search" bind:value={search} oninput={resetPages}
        placeholder={mode !== 'vault' ? 'Find a linked note' : 'Find a folder or note'}
        aria-label={mode !== 'vault' ? 'Find a linked note' : 'Find a folder or note'}/></label>
      {#if mode !== 'vault'}
        <label class="direction">Direction
          <select bind:value={direction} onchange={resetPages}>
            <option value="both">All links</option>
            <option value="incoming">Links here</option>
            <option value="outgoing">Links from here</option>
            <option value="mutual">Linked both ways</option>
          </select>
        </label>
      {/if}
      {/if}
    </div>
  </header>

  {#if mode === 'note'}
    {#if graph.file}
      <div class="note-stage">
        {#if direction !== 'outgoing'}
          <section class="relation-column incoming" aria-labelledby="connections-incoming">
            <h2 id="connections-incoming">Links here <span>{incoming.length}</span></h2>
            {#if incoming.length}
              <ul>{#each incoming.slice(incomingPage * noteSize, (incomingPage + 1) * noteSize) as edge (edge.file.path)}
                {@render relation(edge)}
              {/each}</ul>
              {@render pager(incomingPage, incoming.length, noteSize, 'incoming links', next => incomingPage = next)}
            {:else}<p class="empty">No matching incoming links.</p>{/if}
          </section>
        {/if}
        <div class="focus-stage">
          {#if direction !== 'outgoing' && incoming.length}<ArrowRight class="connector left" aria-hidden="true" size={24}/>{/if}
          <article class="focus-note">
            <FileText size={21} aria-hidden="true"/>
            <h2>{graph.file.name}</h2>
            <p title={graph.file.relative}>{location(graph.file)}</p>
            <button type="button" onclick={() => graph.file && onOpen(graph.file)}>Open {graph.file.kind === 'image' ? 'image' : 'note'} <ArrowUpRight size={15}/></button>
            {#if focusPath && focusPath !== activePath && activePath}
              <button type="button" onclick={() => { focusPath = null; resetPages() }}>Return to active note</button>
            {/if}
          </article>
          {#if direction !== 'incoming' && outgoing.length}<ArrowRight class="connector right" aria-hidden="true" size={24}/>{/if}
        </div>
        {#if direction !== 'incoming'}
          <section class="relation-column outgoing" aria-labelledby="connections-outgoing">
            <h2 id="connections-outgoing">Links from here <span>{outgoing.length}</span></h2>
            {#if outgoing.length}
              <ul>{#each outgoing.slice(outgoingPage * noteSize, (outgoingPage + 1) * noteSize) as edge (edge.file.path)}
                {@render relation(edge)}
              {/each}</ul>
              {@render pager(outgoingPage, outgoing.length, noteSize, 'outgoing links', next => outgoingPage = next)}
            {:else}<p class="empty">No matching outgoing links.</p>{/if}
          </section>
        {/if}
      </div>
      {#if graph.unresolved.length}
        <section class="unresolved" aria-label="Unresolved references">
          <h2>Unresolved references <span>{graph.unresolved.length}</span></h2>
          <ul>{#each graph.unresolved.filter(entry => entry.target.toLowerCase().includes(term)) as entry}
            <li><strong>{entry.target}</strong><span>{entry.ambiguous ? 'Multiple matches' : 'Missing target'}, line {entry.line}</span></li>
          {/each}</ul>
        </section>
      {/if}
    {:else}
      <p class="empty">Open a vault note to see its connections, or browse the whole vault.</p>
    {/if}
  {:else if mode === 'graph'}
    <section class="note-graph" aria-label="Note graph">
      {#if center}
        <div class="controls">
          <button disabled={!history.length} aria-label="Previous graph note" onclick={() => recenter(history[history.length-1],'back')}><ArrowLeft size={16}/></button>
          <button disabled={!future.length} aria-label="Next graph note" onclick={() => recenter(future[future.length-1],'next')}><ArrowRight size={16}/></button>
          <label>Center <select aria-label="Graph center" value={center.path} onchange={event => recenter(event.currentTarget.value)}>
            {#each targets as note}<option value={note.path}>{note.relative}</option>{/each}
          </select></label>
          <label>Depth <select aria-label="Graph depth" bind:value={depth} onchange={resetPages}>
            <option value={1}>1 link</option><option value={2}>2 links</option>
          </select></label>
          <label>Destination <select aria-label="Graph folder" bind:value={graphFolder} onchange={resetPages}>
            <option value="">All folders</option>
            {#each graphFolders as name}<option value={name}>{name}</option>{/each}
          </select></label>
        </div>
        <div class="map-footer">
          <p>{routes.length} connected notes · Select a note to recenter. Arrows show link direction.</p>
          {@render pager(graphPage, routes.length, noteSize, 'note paths', next => graphPage = next)}
        </div>
        <div class="paths">
          <button class="origin" onclick={() => center && onOpen(center)}>Open {center.name}</button>
          <div class="branches">
            {#each routes.slice(graphPage * noteSize, (graphPage + 1) * noteSize) as route (route.file.path)}
              <div class="branch">
                {#each route.steps as step}
                  <span class="path-arrow" aria-label={step.edge.mutual ? 'Mutual' : step.incoming ? 'Incoming' : 'Outgoing'}>{step.edge.mutual ? '↔' : step.incoming ? '←' : '→'}</span>
                  <div class="path-node">
                    <button class="node-text" title={step.edge.file.relative} onclick={() => recenter(step.edge.file.path)}><strong>{step.edge.file.name}</strong></button>
                    <button class="open-file" aria-label={'Open ' + step.edge.file.relative} onclick={() => onOpen(step.edge.file)}><ArrowUpRight size={16}/></button>
                    <small>{step.source.name} · Line {step.edge.line}</small>
                    <span>{step.edge.context}</span>
                  </div>
                {/each}
              </div>
            {:else}<p>No matching notes. Try another center or filter.</p>{/each}
          </div>
        </div>
      {:else}<p>This vault has no indexed notes.</p>{/if}
    </section>
  {:else if mode === 'discovery'}
    <Discovery {index} {revisionIdentity} targetPath={focusPath ?? activePath} {onOpen}/>
  {:else}
    <div class="vault-overview">
      <section class="folder-map" aria-labelledby="folder-map-heading">
        <h2 id="folder-map-heading">Folder map</h2>
        <p>{network.noteCount} notes, {network.linkCount} links, {network.unresolvedCount} unresolved</p>
        {#if group}
          {#if nodePoints.length}
            <svg viewBox="0 0 680 440" aria-label={'Folder connections for ' + group.name}>
              <defs><marker id="connections-arrow" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto-start-reverse">
                <path d="M 0 0 L 5 3 L 0 6" fill="none" stroke="currentColor"/>
              </marker></defs>
              {#each nodePoints as { item, line } (item.name)}
                <line {...line} stroke="currentColor" stroke-width="1"
                  marker-start={item.incoming ? 'url(#connections-arrow)' : undefined}
                  marker-end={item.outgoing ? 'url(#connections-arrow)' : undefined}>
                  <title>{item.name} to {group.name}, {item.incoming} links. {group.name} to {item.name}, {item.outgoing} links.</title>
                </line>
              {/each}
              <g class="hub">
                <title>{group.name}</title>
                <rect x={hub.x - 91} y={hub.y - 34} width="182" height="68" rx="9"/>
                <foreignObject x={hub.x - 81} y={hub.y - 25} width="162" height="20"><div class="map-label">{group.name}</div></foreignObject>
                <text class="map-count" x={hub.x} y={hub.y + 6} text-anchor="middle">{totals.incoming} incoming</text>
                <text class="map-count" x={hub.x} y={hub.y + 22} text-anchor="middle">{totals.outgoing} outgoing</text>
              </g>
              {#each nodePoints as { item, x, y } (item.name)}
                <a href="#connections-folder" aria-label={'Inspect folder ' + item.name}
                  onclick={(event) => { event.preventDefault(); selectFolder(item.name) }}>
                  <title>{item.name} to {group.name}, {item.incoming} links. {group.name} to {item.name}, {item.outgoing} links.</title>
                  <rect x={x - 80} y={y - 26} width="160" height="52" rx="7"/>
                  <foreignObject x={x - 72} y={y - 19} width="144" height="21"><div class="map-label">{item.name}</div></foreignObject>
                  <text class="map-count" x={x} y={y + 15} text-anchor="middle">{item.incoming} in, {item.outgoing} out</text>
                </a>
              {/each}
            </svg>
            <div class="map-footer">
              <span>Showing {folderPage * folderSize + 1}–{Math.min((folderPage + 1) * folderSize, related.length)} of {related.length} connected folders by link count. In and out are relative to {group.name}.</span>
              {@render pager(folderPage, related.length, folderSize, 'connected folders', next => folderPage = next)}
            </div>
          {:else}<p class="empty">{group.name} has no links to or from other folders.</p>{/if}
        {:else}<p class="empty">No folders or notes match your search.</p>{/if}
      </section>
      {#if group}
        <section class="folder-inspect" id="connections-folder" aria-labelledby="folder-details-heading">
          <h2 id="folder-details-heading"><Folder size={18}/> Folder details</h2>
          <label class="folder-select">Folder
            <select aria-label="Folder" value={group.name} onchange={(event) => selectFolder(event.currentTarget.value)}>
              {#each groups as item (item.name)}<option value={item.name}>{item.name}</option>{/each}
            </select>
          </label>
          <p>{notes.length} {notes.length === 1 ? 'note' : 'notes'}, {group.internal} links within folder</p>
          <ul>{#each notes.slice(notesPage * noteSize, (notesPage + 1) * noteSize) as file (file.path)}
            <li class="relation">
              <button class="node-text" type="button" onclick={() => inspect(file)}><strong>{file.name}</strong><small title={file.relative}>{location(file)}</small></button>
              <button class="open-file" type="button" aria-label={'Open ' + file.name} onclick={() => onOpen(file)}><ArrowUpRight size={16}/></button>
            </li>
          {/each}</ul>
          {@render pager(notesPage, notes.length, noteSize, 'folder notes', next => notesPage = next)}
        </section>
      {/if}
    </div>
  {/if}
</section>

<style>
  .edge-excerpt { grid-column:1/-1; overflow-wrap:anywhere; color:var(--muted); display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; }
  .note-graph { max-width:1160px; padding:1.5rem; margin:auto; }
  .note-graph label { display:flex; flex-wrap:wrap; align-items:center; gap:.45rem; min-width:0; }
  .note-graph select { min-width:0; max-width:min(19rem,100%); }
  .paths { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,5fr); align-items:center; }
  .origin { padding:1rem; color:white; background:#087368; overflow-wrap:anywhere; }
  .branches { border-left:2px solid #a6c3c0; }
  .branch { display:grid; grid-template-columns:2.2rem minmax(0,1fr) 2.2rem minmax(0,1fr); align-items:center; margin:.75rem 0; }
  .path-arrow { text-align:center; font-size:1.65rem; color:#087368; }
  .path-node { display:grid; grid-template-columns:minmax(0,1fr) auto; background:white; border:1px solid #bed3d2; border-radius:8px; padding:.6rem; overflow-wrap:anywhere; }
  .path-node small,.path-node span { grid-column:1/-1; font-size:.86rem; }
  .path-node small { color:var(--teal); margin:.25rem 0; }
  @media(max-width:760px) {
    .paths { display:block; }
    .branch { grid-template-columns:2rem minmax(0,1fr); row-gap:.3rem; }
    .switch { flex-wrap:wrap; }
  }

  .connections { position:fixed; inset:0; z-index:16; overflow:auto; background:#f7fafb; color:var(--ink,#243445); }
  .connection-header { background:#fff; padding:1.1rem max(clamp(1rem,4vw,3.4rem), calc((100% - 1160px)/2)) 1.3rem; border-bottom:1px solid var(--line,#d8e0e5); }
  .connection-header h1 { font-size:clamp(1.8rem,4vw,2.65rem); letter-spacing:-.045em; line-height:1.08; margin:.75rem 0 1rem; }
  .back,.open-file,.focus-note button { display:inline-flex; align-items:center; gap:.35rem; color:var(--teal,#087368); font-weight:650; }
  .back { padding-left:0; }
  .controls { display:flex; flex-wrap:wrap; gap:.75rem; align-items:center; }
  .switch { display:flex; gap:2px; border:1px solid var(--line,#d8e0e5); border-radius:8px; background:#f4f7f8; padding:3px; }
  .switch button { padding:.42rem .8rem; }
  .switch button[aria-pressed="true"] { background:#fff; color:var(--teal,#087368); box-shadow:0 1px 3px #24344522; font-weight:650; }
  .search,.direction,.folder-select { display:flex; align-items:center; gap:.4rem; color:var(--muted,#536779); font-size:.86rem; }
  .search { min-width:15rem; border:1px solid var(--line,#d8e0e5); padding:0 .6rem; border-radius:7px; }
  .search input { width:100%; border:0; background:transparent; padding:.5rem .2rem; min-width:0; }
  .note-stage { display:grid; grid-template-columns:minmax(0,1fr) minmax(10rem,.75fr) minmax(0,1fr); gap:clamp(1.5rem,3vw,2.7rem); padding:1.4rem clamp(1rem,4vw,3.4rem); max-width:1280px; margin:auto; align-items:start; }
  .incoming { grid-column:1; grid-row:1; }
  .focus-stage { grid-column:2; grid-row:1; position:relative; margin-top:3.1rem; align-self:start; }
  .outgoing { grid-column:3; grid-row:1; }
  .focus-note { background:#e3f1ee; border:1px solid #aecfc9; padding:1rem 1rem .7rem; border-radius:9px; min-width:0; overflow-wrap:anywhere; }
  .focus-note > :global(svg) { color:var(--orange,#c85427); }
  .focus-note h2 { font-size:1.2rem; margin:.4rem 0 .2rem; }
  .focus-note p { margin:.25rem 0 .55rem; color:var(--muted,#536779); font-size:.83rem; }
  .focus-note button { padding:.38rem .2rem; }
  .focus-stage :global(.connector) { position:absolute; top:45%; color:var(--teal,#087368); }
  .focus-stage :global(.connector.left) { left:clamp(-2.6rem,-3vw,-1.2rem); }
  .focus-stage :global(.connector.right) { right:clamp(-2.6rem,-3vw,-1.2rem); }
  .relation-column h2,.folder-map h2,.folder-inspect h2,.unresolved h2 { margin:0 0 .65rem; font-size:1rem; display:flex; align-items:center; gap:.45rem; }
  h2 span { font-variant-numeric:tabular-nums; color:var(--teal,#087368); }
  ul { list-style:none; padding:0; margin:0; }
  .relation { display:grid; grid-template-columns:minmax(0,1fr) auto; padding:.48rem .55rem .48rem .65rem; align-items:start; gap:.15rem .25rem; border:1px solid var(--line,#d8e0e5); border-radius:7px; background:#fff; margin-bottom:.42rem; }
  .incoming .relation { border-inline-start:2px solid #a6b8ca; }
  .outgoing .relation { border-inline-end:2px solid #8ab9b0; }
  .relation.bilateral { background:#f1f8f6; }
  .relation:focus-within,.relation:hover { border-color:#91bfb8; }
  .node-text { text-align:left; display:grid; min-width:0; padding:.18rem .1rem; color:var(--ink,#243445); }
  .node-text strong,.node-text small { overflow:hidden; white-space:nowrap; text-overflow:ellipsis; }
  .node-text small { color:var(--muted,#536779); font-size:.76rem; margin-top:.15rem; }
  .open-file { padding:.3rem; }
  .relation-meta { display:flex; flex-wrap:wrap; gap:.15rem .65rem; font-size:.74rem; color:var(--muted,#536779); grid-column:1/-1; }
  .mutual { color:var(--teal,#087368); }
  .page-controls { display:flex; flex-wrap:wrap; gap:.35rem; align-items:center; justify-content:flex-end; color:var(--muted,#536779); font-size:.8rem; }
  .page-controls button { padding:.25rem; }
  .unresolved { max-width:1280px; margin:0 auto 1.5rem; border-top:1px solid var(--line,#d8e0e5); padding:.9rem clamp(1rem,4vw,3.4rem); }
  .unresolved h2 span { color:var(--orange,#c85427); }
  .unresolved ul { max-height:11rem; overflow:auto; }
  .unresolved li { display:flex; gap:.4rem .9rem; align-items:baseline; flex-wrap:wrap; padding:.3rem 0; overflow-wrap:anywhere; }
  .unresolved li span,.empty,.vault-overview p { color:var(--muted,#536779); font-size:.84rem; }
  .connections > .empty { margin:2rem clamp(1rem,4vw,3.4rem); }
  .vault-overview { display:grid; grid-template-columns:minmax(0,2fr) minmax(15rem,1fr); gap:1.3rem; padding:1.4rem clamp(1rem,4vw,3.4rem); max-width:1280px; margin:auto; }
  .folder-map,.folder-inspect { min-width:0; border:1px solid var(--line,#d8e0e5); border-radius:8px; background:#fff; padding:.9rem; }
  .folder-map > svg { width:100%; max-height:450px; background:#f6faf9; border-radius:6px; color:#69918b; }
  .folder-map rect { fill:white; stroke:#94b8b2; stroke-width:1.2; }
  .folder-map text { fill:var(--ink,#243445); font-size:14px; font-weight:650; pointer-events:none; }
  .map-label { color:var(--ink,#243445); font-size:14px; line-height:20px; text-align:center; font-weight:650; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; pointer-events:none; }
  .folder-map .map-count { font-size:11px; font-weight:400; fill:var(--muted,#536779); }
  .folder-map a:hover rect,.folder-map a:focus-visible rect,.folder-map .hub rect { fill:#e3f1ee; stroke:var(--teal,#087368); stroke-width:2; }
  .map-footer { display:flex; flex-wrap:wrap; gap:.25rem .65rem; align-items:center; justify-content:space-between; margin-top:.35rem; color:var(--muted,#536779); font-size:.77rem; }
  .folder-select select { min-width:0; max-width:100%; }
  @media(max-width:760px) {
    .note-stage { grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:1rem; }
    .focus-stage { grid-column:1/-1; grid-row:1; margin:0; }
    .focus-stage :global(.connector) { display:none; }
    .incoming { grid-column:1; grid-row:2; }
    .outgoing { grid-column:2; grid-row:2; }
    .vault-overview { grid-template-columns:minmax(0,1fr); }
  }
  @media(max-width:440px) {
    .note-stage { display:flex; flex-direction:column; }
    .focus-stage { order:-1; align-self:stretch; }
    .relation-column { width:100%; }
  }
</style>
