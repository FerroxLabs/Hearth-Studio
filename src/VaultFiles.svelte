<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { FileText, ChevronRight, Folder, RefreshCw, X } from '@lucide/svelte';
  import { vaultBacklinks, type VaultFile, type VaultIndex } from './vault-resolve';
  import { backlinkExcerpt, groupVaultNotes } from './vault-present';
  type View = 'Files' | 'Backlinks' | 'Outline';
  let { index, activePath, outline, onReveal, onOpen, onRefresh, onClose }: {
    index: VaultIndex; activePath: string | null; outline: { level: number; text: string }[];
    onReveal: (text: string) => void;
    onOpen: (file: VaultFile, fragment?: string, context?: string, line?: number) => void;
    onRefresh: () => void; onClose: () => void;
  } = $props();
  let view = $state<View>('Files');
  let query = $state('');
  let expansion = $state<Record<string, boolean>>({});
  let groups = $derived(groupVaultNotes(index.files, query));
  let active = $derived(index.files.find(file => file.path === activePath && file.kind === 'note'));
  let backlinks = $derived(active ? vaultBacklinks(index, active.path) : []);
  type Results = {hits: {path:string;line:number;context:string}[]; more:boolean; skipped:number};
  type Search = (root:string,term:string,path?:string,offset?:number) => Promise<Results>;
  let results = $state<Results>();
  let issue = $state('');
  let mentions = $state(false);
  let offset = $state(0);
  let pane: HTMLElement;
  $effect(() => {
    const path = view === 'Backlinks' && mentions ? active?.path : undefined;
    const term = view === 'Files' ? query.trim() : '';
    const root = index.root;
    const start = offset;
    results = undefined;
    issue = '';
    if (!path && !term) return;
    let live = true;
    // Match candidateFilter in vault.cjs. Give full scans more time to coalesce.
    const indexed = !path && term.length >= 3 && !/^(tag|property):/i.test(term);
    const timer = setTimeout(async () => {
      try {
        const vault = (window as Window & {hearth?:{vault:{search:Search}}}).hearth?.vault;
        if (!vault?.search) throw new Error();
        const response = await vault.search(root, term, path, start);
        if (live) results = response;
      } catch {
        if (live) issue = 'Search interrupted. Refresh the vault and try again.';
      }
    }, indexed ? 120 : 210);
    return () => { live = false; clearTimeout(timer); };
  });
  function resetSearch() {
    offset = 0;
    if (pane) pane.scrollTop = 0;
  }
  async function revealActive(path: string | null) {
    if (!path || view !== 'Files' || query.trim()) return;
    const folder = active?.relative.substring(0, active.relative.lastIndexOf('/'));
    if (folder) expansion['\u0000' + folder] = true;
    await tick();
    if (activePath !== path || view !== 'Files' || query.trim() || !pane?.isConnected) return;
    const row = pane.querySelector('[aria-current=page]');
    if (!row) return;
    const item = row.getBoundingClientRect();
    const viewport = pane.getBoundingClientRect();
    if (item.top < viewport.top) pane.scrollTop += item.top - viewport.top;
    else if (item.bottom > viewport.bottom) pane.scrollTop += item.bottom - viewport.bottom;
  }

  $effect(() => {
    const path = activePath;
    untrack(() => { void revealActive(path); });
  });

  function switchView(next: View) {
    if (view === next) return;
    if (pane) pane.scrollTop = 0;
    resetSearch();
    mentions = false;
    view = next;
    if (next === 'Files') void revealActive(activePath);
  }
</script>

{#snippet matches()}
  <section class="vault-backlinks" aria-label={mentions ? 'Unlinked mentions' : 'Content matches'}>
    <p role="status">{issue || (!results ? 'Searching saved notes…' : (mentions ? 'Unlinked mentions' : 'Saved lines') + ' · ' + (results.hits.length ? (offset + 1) + '–' + (offset + results.hits.length) + (results.more ? '+' : '') : 'No matches'))}</p>
    {#if results}
      {#if results.skipped}<p>{results.skipped} unreadable notes skipped.</p>{/if}
      {#each results.hits as hit, i}
        {@const note = index.files.find(file => file.path === hit.path)}
        {#if note}
          {#if results.hits[i-1]?.path !== hit.path}<strong class="match-group">{note.relative}</strong>{/if}
          <button class="vault-match" onclick={() => onOpen(note,'',hit.context,hit.line)}>
            <small>Line {hit.line}</small>{hit.context}
          </button>
        {/if}
      {/each}
      {#if offset || results.more}
        <div class="vault-actions">
          <button disabled={!offset} onclick={() => {offset -= 60; pane.scrollTop = 0}}>Previous</button>
          <button disabled={!results.more} onclick={() => {offset += 60; pane.scrollTop = 0}}>Next</button>
        </div>
      {/if}
    {/if}
  </section>
{/snippet}

<div class="vault-sidebar">
  <div class="vault-switcher" role="group" aria-label="Vault views">
    <button aria-pressed={view === 'Files'} onclick={() => switchView('Files')}>Files</button>
    <button aria-pressed={view === 'Backlinks'} onclick={() => switchView('Backlinks')}>Backlinks <span>{backlinks.length}</span></button>
    <button aria-pressed={view === 'Outline'} onclick={() => switchView('Outline')}>Outline</button>
  </div>
  {#if view === 'Files'}
    <input class="vault-search" type="search" aria-label="Search vault notes" placeholder="Search vault notes" bind:value={query} oninput={resetSearch}/>
    {#if query}<p>Try tag:idea or property:status=draft</p>{/if}
  {:else if view === 'Backlinks' && active}
    <button class="mention-toggle" aria-pressed={mentions} onclick={() => { resetSearch(); mentions = !mentions }}>{mentions ? 'Show linked mentions' : 'Find unlinked mentions'}</button>
  {/if}
  {#if active && (view !== 'Files' || (query.trim() && !groups.some(group => group.notes.includes(active!))))}
    <div class="vault-active" title={active.relative}>
      <strong>{active.name}</strong>
      {#if active.relative.includes('/')}<small>{active.relative.substring(0, active.relative.lastIndexOf('/'))}</small>{/if}
    </div>
  {/if}
  <div class="vault-scroll" bind:this={pane}>
    {#if view === 'Files'}
      <section class="vault-notes" aria-label="Vault notes">
        {#each groups as {folder, notes} (folder)}
          {@const groupKey = query.trim() + '\u0000' + folder}
          {@const open = !folder || (expansion[groupKey] ?? (!!query.trim() || notes.some(file => file.path === activePath)))}
          {#if folder}
            <button class="vault-folder" aria-expanded={open} title={folder} onclick={() => expansion[groupKey] = !open}>
              <ChevronRight class={open ? 'expanded' : ''} size={13}/><Folder size={14}/>
              <span>{folder}</span><small>{notes.length}</small>
            </button>
          {/if}
          {#if open}
            {#each notes as file (file.path)}
              <button class="vault-note" class:child={!!folder} title={file.relative} aria-current={file.path === activePath ? 'page' : undefined} onclick={() => onOpen(file)}>
                <FileText size={15}/><span>{file.name}</span>
              </button>
            {/each}
          {/if}
        {:else}{#if !query}<p>No notes in this vault.</p>{/if}{/each}
      </section>
      {#if query.trim()}{@render matches()}{/if}
    {:else if view === 'Backlinks' && mentions && active}
      {@render matches()}
    {:else if view === 'Backlinks'}
      <section class="vault-backlinks" aria-label="Backlinks">
        {#each backlinks as {file, link}}
          {@const folder = file.relative.substring(0, file.relative.lastIndexOf('/'))}
          {@const excerpt = backlinkExcerpt(link.context)}
          <button title={file.relative + ' · Line ' + link.line + ': ' + link.context} onclick={() => onOpen(file, '', link.context, link.line)}>
            <strong>{file.name}</strong>
            <span class="vault-location">{#if folder}<span>{folder}</span>{/if}<small>Line {link.line}</small></span>
            {#if excerpt}<span class="vault-excerpt">{excerpt}</span>{/if}
          </button>
        {:else}<p>{active ? 'No backlinks to this note.' : 'Open a vault note to see its backlinks.'}</p>{/each}
      </section>
    {:else}
      <section class="vault-outline" aria-label="Outline">
        {#each outline as heading}
          <button style:padding-left={6 + (heading.level - 1) * 6 + 'px'} onclick={() => onReveal(heading.text)}>{heading.text}</button>
        {:else}<p>No headings in this note.</p>{/each}
      </section>
    {/if}
  </div>
  {#if index.failures?.length}<p class="vault-failures" role="status">{index.failures.length} items could not be indexed.</p>{/if}
  <div class="vault-actions">
    <button onclick={onRefresh} aria-label="Refresh Vault" title="Refresh Vault"><RefreshCw size={15}/></button>
    <button onclick={onClose} aria-label="Close Vault" title="Close Vault"><X size={16}/></button>
  </div>
</div>

<style>
  .mention-toggle { text-align:left; padding:5px; color:var(--teal); margin-bottom:5px; }
  .match-group { display:block; margin:10px 5px 3px; overflow-wrap:anywhere; }
  .vault-match small { color:var(--teal); }

  .vault-sidebar { display: flex; flex: 1 1 auto; flex-direction: column; min-height: 0; min-width: 0; }
  button { min-width: 0; }
  .vault-switcher, .vault-actions { display: flex; align-items: center; flex: 0 0 auto; gap: 3px; }
  .vault-switcher { display: grid; grid-template-columns: minmax(max-content, 1fr) max-content minmax(max-content, 1fr); padding: 3px; margin-bottom: 8px; background: #e8eef0; border-radius: 7px; }
  .vault-switcher button { padding: 5px 3px; font-size: 11px; white-space: nowrap; }
  .vault-switcher button:nth-child(2) { padding-inline: 6px; }
  .vault-switcher button[aria-pressed=true] { color: #07594f; background: white; font-weight: 650; box-shadow: 0 1px 2px #26384918; }
  .vault-switcher span { font-variant-numeric: tabular-nums; }
  .vault-search { width: 100%; flex: 0 0 auto; margin-bottom: 7px; }
  .vault-active { display: flex; flex: 0 0 auto; flex-direction: column; gap: 2px; min-width: 0; padding: 7px 8px; margin-bottom: 5px; background: #e4edef; border-radius: 6px; }
  .vault-active strong, .vault-active small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .vault-active small, .vault-location, .vault-folder small { color: var(--muted); font-size: 11px; }
  .vault-scroll { flex: 1 1 auto; overflow: auto; min-height: 0; }
  .vault-notes button, .vault-outline button, .vault-backlinks button { display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px; text-align: left; }
  .vault-notes button span { overflow-wrap: anywhere; line-height: 1.3; }
  .vault-notes .vault-note :global(svg) { color: var(--orange); }
  .vault-folder { font-weight: 650; }
  .vault-folder small { margin-left: auto; white-space: nowrap; }
  .vault-folder :global(.expanded) { transform: rotate(90deg); }
  .vault-note.child { padding-left: 20px; }
  button[aria-current] { background: var(--light-teal); color: var(--teal); font-weight: 650; }
  .vault-backlinks button { display: grid; gap: 3px; padding: 7px 6px; border-bottom: 1px solid var(--line); border-radius: 3px; overflow-wrap: anywhere; }
  .vault-location { display: flex; gap: 6px; align-items: baseline; }
  .vault-location span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .vault-location small { white-space: nowrap; font-size: inherit; }
  .vault-excerpt { color: var(--muted); font-size: 12px; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; line-clamp: 2; overflow: hidden; }
  .vault-actions { margin-top: 7px; padding-top: 7px; border-top: 1px solid var(--line); }
  .vault-actions button { display: flex; align-items: center; gap: 5px; padding: 6px; }
  .vault-actions { justify-content: flex-end; }
  p { margin: 6px; color: var(--muted); font-size: 12px; }
</style>
