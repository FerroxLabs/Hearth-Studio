<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import { native } from './shell-types'
  import type { VaultFile, VaultIndex } from './vault-resolve'
  import { runDiscovery, scopeLimit, validQuery, mentionScopeProblem, type Query, type Result, type Hit } from './vault-discovery-local'

  let { index, revisionIdentity, targetPath, onOpen }: {
    index: VaultIndex; revisionIdentity: string; targetPath: string | null;
    onOpen(file: VaultFile, line?: number, context?: string, expected?: string): void
  } = $props()
  const notes = $derived(index.files.filter(file => file.kind === 'note' && file.digest))
  let kind = $state<Query['kind']>('mentions')
  let target = $state('')
  let key = $state('')
  let value = $state('')
  let chosen = $state<string[]>([])
  let pick = $state('')
  let name = $state('')
  let saved = $state<{name:string; query:Query; paths:string[]}[]>([])
  let result = $state.raw<Result>()
  let busy = $state(false)
  let issue = $state('')
  let generation = 0
  let expiry: ReturnType<typeof setTimeout> | undefined
  const query = $derived<Query>(kind === 'mentions' ? { kind, target } : { kind, key: key.trim(), value: value.trim() })
  const targetProblem = $derived(kind === 'mentions' ? mentionScopeProblem(notes.find(file => file.path === target)) : '')
  const ready = $derived(chosen.some(path => kind !== 'mentions' || path !== target) && validQuery(query) && !targetProblem)

  function invalidate() {
    generation++; clearTimeout(expiry); result = undefined; issue = ''; busy = false
  }
  function reset() {
    invalidate(); saved = []; chosen = []; pick = ''; name = ''; key = ''; value = ''; target = targetPath ?? ''
  }
  $effect(() => { void index; void revisionIdentity; void targetPath; untrack(reset) })
  $effect(() => { void query; void chosen.length; untrack(invalidate) })
  onMount(() => {
    const suspend = native?.onSuspend?.(reset)
    const history = native?.onHistoryChanged?.(reset)
    return () => { invalidate(); suspend?.(); history?.() }
  })
  async function read(file:VaultFile) {
    if (!native?.vault?.evidence || !file.digest) throw Error('Refresh the vault.')
    return native.vault.evidence(index.root, file.path, file.digest)
  }
  async function search() {
    invalidate(); const serial = generation
    const snapshot = index, selected = [...chosen], request = { ...query }
    busy = true
    try {
      const response = await runDiscovery(snapshot, selected, request, read, () => generation === serial && index === snapshot)
      if (generation !== serial) return
      result = response
      expiry = setTimeout(() => { invalidate(); issue = 'Results expired. Search again.' }, 60000)
    } catch { if (generation === serial) issue = 'Search interrupted. Review the scope or refresh the vault.' }
    finally { if (generation === serial) busy = false }
  }
  async function review(hit:Hit) {
    const serial = generation, snapshot = index
    const file = notes.find(file => file.path === hit.path)
    if (!file) return
    try {
      let expected: string | undefined
      const verified = await runDiscovery(snapshot, [hit.path], { ...query }, async source => {
        expected = await read(source)
        return expected
      }, () => generation === serial && index === snapshot)
      if (generation !== serial) return
      if (expected === undefined || !verified.hits.some(item => item.line === hit.line && item.context === hit.context)) throw Error()
      onOpen(file, hit.line, hit.context, expected)
    } catch { if (generation === serial) { invalidate(); issue = 'The result changed or is unavailable. Refresh and search again.' } }
  }
  function save() {
    const label = name.trim()
    if (!label || !ready || kind !== 'property' || saved.length >= 12 || saved.some(item => item.name === label)) return
    saved.push({ name:label, query:{ ...query }, paths:[...chosen] }); name = ''
  }
  function restore(item: typeof saved[number]) {
    if (item.query.kind !== 'property') return
    invalidate(); kind = 'property'; key = item.query.key; value = item.query.value; chosen = [...item.paths]
  }
</script>

<section class="discovery" aria-label="Vault discovery">
  <h2>Discover in selected notes</h2>
  <p>Choose up to {scopeLimit} indexed saved notes. Searches run locally and results expire after one minute.</p>
  <div class="controls" role="group" aria-label="Discovery type">
    <button aria-pressed={kind === 'mentions'} onclick={() => kind = 'mentions'}>Unlinked mentions</button>
    <button aria-pressed={kind === 'property'} onclick={() => kind = 'property'}>Property search</button>
  </div>
  {#if kind === 'mentions'}
    <label>Find mentions of <select bind:value={target}><option value="">Choose a note</option>{#each notes as file}<option value={file.path}>{file.relative}</option>{/each}</select></label>
    <p>Find possible name or alias mentions outside explicit links and code. Review each match before opening the note.</p>
    {#if targetProblem}<p role="status">{targetProblem}</p>{/if}
    {#if target && chosen.length > 0 && chosen.every(path => path === target)}<p>Choose another note to search for mentions.</p>{/if}
  {:else}
    <div class="controls">
      <label>Property name <input bind:value={key} maxlength={80} placeholder="status"/></label>
      <label>Exact value (optional) <input bind:value={value} maxlength={160} placeholder="draft"/></label>
    </div>
    <p>Matches simple top-level scalar YAML properties. Leave the value blank to find notes with that property.</p>
  {/if}
  <div class="controls">
    <label>Search scope <select bind:value={pick}><option value="">Choose a note</option>{#each notes.filter(file => !chosen.includes(file.path) && (kind !== 'mentions' || file.path !== target)) as file}<option value={file.path}>{file.relative}</option>{/each}</select></label>
    <button disabled={!pick || chosen.length >= scopeLimit || chosen.includes(pick) || (kind === 'mentions' && pick === target)} onclick={() => { chosen = [...chosen,pick]; pick = '' }}>Add note</button>
  </div>
  <ul>{#each chosen as path (path)}<li>{notes.find(file => file.path === path)?.relative ?? path}<button aria-label={'Remove ' + (notes.find(file => file.path === path)?.relative ?? path)} onclick={() => chosen = chosen.filter(item => item !== path)}>Remove</button></li>{/each}</ul>
  <div class="controls">
    <button class="primary" disabled={!ready || busy} onclick={search}>Search selected notes</button>
    {#if busy}<button onclick={invalidate}>Cancel</button>{/if}
    <small>{chosen.length} selected</small>
  </div>
  {#if kind === 'property'}
    <h3>Saved property searches</h3>
    <p>Available while this discovery view is open. Reopen a saved search to review its scope and run it again.</p>
    <div class="controls"><label>Search name <input bind:value={name} maxlength={80}/></label><button disabled={!ready || !name.trim() || saved.length >= 12 || saved.some(item => item.name === name.trim())} onclick={save}>Save search</button></div>
    <ul>{#each saved as item (item.name)}<li><button onclick={() => restore(item)}>{item.name}</button><button aria-label={'Delete search ' + item.name} onclick={() => saved = saved.filter(entry => entry.name !== item.name)}>Delete</button></li>{/each}</ul>
  {/if}
  <p role="status">{issue || (busy ? 'Searching selected saved notes…' : result ? `${result.hits.length}${result.more ? '+' : ''} ${result.hits.length===1?'match':'matches'}${result.skipped ? ` · ${result.skipped} unavailable notes skipped` : ''}` : '')}</p>
  {#if result}
    {#if result.more}<p>Showing the first 60 matches. Narrow the scope for more coverage.</p>{/if}
    <ul class="hits">{#each result.hits as hit}<li><button onclick={() => review(hit)}><strong>{notes.find(file => file.path === hit.path)?.relative} · Line {hit.line}</strong><span>{hit.context}</span><small>Open note</small></button></li>{/each}</ul>
  {/if}
</section>
<style>
  .discovery { max-width:810px; padding:1.25rem 1.5rem; margin:1rem auto; border:1px solid var(--line); border-radius:var(--panel-radius); background:white;box-shadow:var(--panel-shadow) }
  .controls { display:flex; flex-wrap:wrap; gap:.6rem; align-items:end; margin:.6rem 0; }
  label { display:flex; flex-direction:column; gap:.25rem; min-width:0; max-width:100%; }
  select { max-width:min(100%,32rem); }
  input { max-width:100%; }
  button { border:1px solid var(--line); background:white; }
  button[aria-pressed=true] { background:var(--light-teal); color:var(--teal); font-weight:650; }
  button.primary { background:var(--teal);color:white;font-weight:600 }
  p, small { color:var(--muted); }
  ul { list-style:none; padding:0; }
  li { display:flex; gap:.5rem; align-items:center; overflow-wrap:anywhere; margin:.3rem 0; }
  .hits li button { display:grid; gap:.3rem; width:100%; text-align:left; overflow-wrap:anywhere; }
</style>
