<script lang="ts">
  import { showStudioTab } from './studio-open';
  import {bridge as localAgents} from './agent-bridge';
  import ConnectedImport from './import/ConnectedImport.svelte'
  import SourceImport from './import/SourceImport.svelte'
  import Intake from './import/Intake.svelte';
  import OpenMenu from './OpenMenu.svelte';
  import CommandMenu from './CommandMenu.svelte';
  import {commandForKey,shortcutLabel} from './shortcuts';
  import { routeCommand } from './command-routing';
  import { readOnlyReviewNotice, reviewAdmission, reviewApplication, reviewGuard } from './review';
  import { onMount, tick, untrack } from 'svelte';
  import { CopilotSession } from './copilot-session';
  import { rebindSavedLinks } from './link-storage';
  import { createFileTransactions, retargetDocument } from './file-transactions';
  import { SvelteSet } from 'svelte/reactivity';
  import { PanelLeft, FileSpreadsheet, FileCode2, Search, Sparkles, FilePlus2, FolderOpen, Save, Undo2, Redo2, Bold, Italic, Strikethrough, List, ListOrdered, Quote, Table2, X, FileText, Folder, History, StickyNote, ArrowUp, FolderPlus, Ellipsis, Network, Image as ImageIcon, Link2, Paperclip } from '@lucide/svelte';
  import { localLink, webLink } from './editor/links';
  import { mountEditor, type EditorPosition } from './editor';
  import type { VisibleRange } from './data/links';
  import VaultFiles from './VaultFiles.svelte';
  import Connections from './Connections.svelte';
  import { resolveVaultLink, vaultBacklinks, type VaultFile, type VaultIndex } from './vault-resolve';
  import DataWorkspace from './DataWorkspace.svelte';
  import Publish from './Publish.svelte';
  import { lineEnding } from './editor/source-map';
  import {pivotReportParagraph,pivotReportDigest,updatePivotReport,type PeriodReportRequest} from "./data/pivot-report";
  import {displayAmount} from "./data/pivot";
  import type { DataInsertion, DataPublication } from './data/export';
  import AISettings from './AISettings.svelte'
  import type { Settings as AIConnection } from './ai-settings'
  import Copilot from './Copilot.svelte';
  import ResultWorkspace from './ResultWorkspace.svelte';
  import type { CopilotResult } from './results';
  import Services from './Services.svelte';
  import { native, makeDocument, dirty, leaf, parent, kindOf, isMarkdown, isData } from './shell-types';
  import { createRecovery, restoreSession } from './recovery';
  import type { Doc, Mode, Entry, Proposal, Note, Checkpoint, Session } from './shell-types';
  import hearthIcon from '../resources/icons/32x32.png';
  import './app.css';

  const initialDocument = makeDocument();
  let docs = $state<Doc[]>([initialDocument]);
  let activeId = $state(initialDocument.id);
  let doc = $derived(docs.find(item => item.id === activeId)!);
  import { planRepairs } from './vault-repair';
  import PropertiesEditor from './PropertiesEditor.svelte';
  import {diffLines} from 'diff';
  import type {Snapshot} from './shell-types';
  let moveReview=$state.raw<{root:string;source:Snapshot;destination:string;inventory:{path:string;digest?:string}[];repairs:Awaited<ReturnType<typeof planRepairs>>}|null>(null);
  let fileBusy = $state(false);
  let fileError = $state('');
  import CompareFiles from './CompareFiles.svelte';
  let destinationRoot = $state('');
  let workspaceEpoch = $state(0);
  let destinationEpoch = 0;
  let browseRequest = 0;
  let searching = $state(false);
  let cursor = $state('Ln 1 · Col 1');
  let regex = $state(false);
  let matchCase = $state(false);
  let folderQuery = $state('');
  let referenceId = $state('');
  const reference = $derived(docs.find(tab => tab.id === referenceId && tab.id !== activeId));
  let backStack = $state<string[]>([]);
  let forwardStack = $state<string[]>([]);
  let folder = $state('');
  let vault = $state.raw<VaultIndex | null>(null);
  let vaultNavigation = $state(false);
  let vaultChoices = $state.raw<VaultFile[]>([]);
  const vaultDocuments = new Set<string>();
  let vaultFragment = $state('');
  let navigationSequence = 0;
  let vaultImage = $state('');
  let vaultImageName = $state('');
  let entries = $state<Entry[]>([]);
  let filter = $state('');
  let sorting = $state('name');
  let scope = $state('');
  let exportRequest = $state(0);
  let publishKind = $state<'html' | 'print'>('html');
  let snapshotRequest = $state.raw<(DataInsertion & {sourceId:string; sourcePath?:string|null; sourceKind:string; sourceText:string}) | null>(null);
  let reportId = $state('');
  let periodRequest=$state.raw<(PeriodReportRequest & {sourceId:string})|null>(null);
  let keepReportReceipt=$state(false);
  $effect(()=>{if(surface!=="period-report" && periodRequest)periodRequest=null;});
  const reportChoices = $derived(docs.filter(tab => isMarkdown(tab.kind) && tab.mode !== 'Read'));
  let dataRange = $state.raw<VisibleRange | null>(null);
  let preferences = $state<Session['preferences']>({});
  let panels = $derived(preferences[folder] ?? { navigation: !!folder, copilot: false });
  let latest = $state<'navigation' | 'copilot'>('navigation');
  let width = $state(window.innerWidth);
  let focused = $state(false);
  let composing = $state(false);
  let afterComposition: (() => void) | undefined;
  let imports = $state<string[]>([]);
  let surface = $state('');
  let savingAI=$state(false)
  let updatedAI=$state.raw<AIConnection>()
  function updateConnection(value:AIConnection){
    copilotSession.revokeProviderGrants()
    updatedAI=value
    surface=''
    notice='AI settings saved. Review your next request before sending.'
  }
  $effect(()=>{
    if(surface!=='insert-snapshot' && snapshotRequest)snapshotRequest=null;
  });
  const copilotSession = new CopilotSession(()=>docs,()=>workspaceEpoch,showResult);
  const results = $derived(Array.from(copilotSession.tabs.values()));
  let activeResult = $state('');
  const activeJob = $derived(!activeResult && copilotSession.running(doc));
  let lastCopilotEpoch=0;
  $effect(()=>{
    if(lastCopilotEpoch!==workspaceEpoch){
      lastCopilotEpoch=workspaceEpoch;
      untrack(()=>copilotSession.reset());
    }
    copilotSession.reconcile(doc,scope,dataRange);
    if(activeResult&&!copilotSession.tabs.has(activeResult))activeResult='';
  });
  let connections = $state(false);
  let connectionsHost = $state<HTMLElement | null>(null);
  let connectionsOrigin: HTMLElement | null = null;
  let menu = $state('');
  let query = $state('');
  let notice = $state('');
  let inputValue = $state('');
  let imageAlt = $state('');
  let insertError = $state('');
  let imageBusy = $state(false);
  let insertRequest = 0;
  let targetId = $state('');
  let closeError = $state('');
  let targetPath = $state('');
  let recent = $state<string[]>([]);
  let notes = $state<Note[]>([]);
  let checkpoints = $state<Record<string, Checkpoint[]>>({});
  let proposal = $state<Proposal | null>(null);
  const receipts=new WeakMap<string[],Map<number,()=>void>>();
  function declineReview(){
    const previous=proposal;
    proposal=null;
    previous?.onDeclined?.();
  }
  $effect(()=>{
    if(surface!=='review' && !applyingReview && proposal)declineReview();
  });
  let applyingReview = $state(false);
  let reviewError = $state('');
  const afterApply: (() => void)[] = [];
  let aiScopeLabel = $state('');
  let action = $state.raw<{kind:string;seq:number;origin:Doc;revision:number;mode:Mode;scope:string;range:string} | null>(null);
  function rangeIdentity() {
    const position = editor?.getPosition();
    return scope && position ? [doc.mode,Math.min(position.anchor,position.head),Math.max(position.anchor,position.head)].join(':') : '';
  }
  function requestAction(kind:string) {
    action = {kind,seq:++sequence,origin:doc,revision:doc.revision,mode:doc.mode,scope,range:rangeIdentity()};
  }
  let sequence = 0;
  let loaded = $state(false);
  let sessionWritable = false;
  let recoveryWarning = $state('');
  const recoveryPaused = new SvelteSet<string>();
  const recoveryRetryRequested = new SvelteSet<string>();
  const recoveryFailed = new SvelteSet<string>();
  let closing = false;
  const missingPlaceholders = new Map<string, number>();
  let editor: ReturnType<typeof mountEditor> | undefined;
  let editorReady = Promise.resolve();
  let scrollHost: HTMLElement;
  const positions = new Map<string, { scroll: number; caret?: EditorPosition }>();
  let remount = $state(0);
  const saving = new SvelteSet<string>();
  const modes = $derived<Mode[]>(isMarkdown(doc.kind) ? ['Write', 'Source', 'Read'] : isData(doc.kind) ? ['Table', 'Chart', 'Source'] : ['Source', 'Read']);
  const visibleEntries = $derived(entries.filter(entry => entry.name.toLowerCase().includes(filter.toLowerCase())).sort((a, b) =>
    sorting === 'date' ? b.mtime - a.mtime : sorting === 'size' ? b.size - a.size : sorting === 'kind' ? entryKind(a).localeCompare(entryKind(b)) || a.name.localeCompare(b.name) : a.name.localeCompare(b.name)));
  const wantsNavigation = $derived(vault ? vaultNavigation : panels.navigation);
  const navigation = $derived(!focused && wantsNavigation && (width >= 1200 || !panels.copilot || latest === 'navigation'));
  const copilot = $derived(!focused && panels.copilot && (width >= 1200 || !wantsNavigation || latest === 'copilot'));
  const wordCount = $derived.by(() => {
    if (activeResult || isData(doc.kind)) return null;
    let words = 0;
    for (const _ of doc.text.matchAll(/[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu)) words++;
    return words;
  });
  const outline = $derived(isMarkdown(doc.kind) ? [...doc.text.matchAll(/^(#{1,6})[ \t]+(.+)$/gm)].map(match => ({ level: match[1].length, text: match[2] })) : []);
  import registry from '../electron/commands.json';
  const menus: Record<string, string[][]> = registry;
  const fileCommands: [string,string][] = [['rename','Rename…'],['move','Move…'],['duplicate','Duplicate…'],['copy-path','Copy Path'],['reveal','Reveal in File Manager'],['trash','Move to Trash…']];
  import { closedTab, reopenTab } from './closed-tabs';
  const closed: ReturnType<typeof closedTab>[] = [];

  const vaultApplies = $derived(!!vault?.files.some(file => file.path === doc.path));
  const linkedDestination = $derived(!!(vault && targetPath && vaultBacklinks(vault, targetPath).length));

  function entryKind(entry: Entry) { return entry.kind === 'file' ? kindOf(entry.path) : entry.kind; }

  let formatError = $state('');
  function report(error: unknown) {
    const message = String(error instanceof Error ? error.message : error);
    const marker = message.indexOf('FORMAT: ');
    if (marker === -1) { notice = message; return; }
    formatError = message.slice(marker + 8);
    notice = formatError;
    if (!surface) surface = 'format-error';
  }

  const { commitReview, persist, enqueueRecovery, queueRecoveryOperation, recover, waitForRecovery, cancelRecovery, creditSave, forgetRecovery, flushSession } = createRecovery(
    native, () => ({ docs, activeId, folder, preferences, notes, checkpoints }),
    () => loaded && sessionWritable, vaultDocuments, value => $state.snapshot(value) as typeof value, report,
    (item, paused) => {
      if (paused) {
        if (docs.includes(item)) recoveryPaused.add(item.id);
      } else {
        recoveryPaused.delete(item.id);
        recoveryRetryRequested.delete(item.id);
        recoveryFailed.delete(item.id);
      }
    },
    item => {
      if (!docs.includes(item)) return;
      recoveryRetryRequested.delete(item.id);
      recoveryFailed.add(item.id);
    },
  );

  function retryRecovery(id: string) {
    if (!recoveryPaused.has(id)) return;
    recoveryRetryRequested.add(id);
    void recover(id);
  }

  function add(item: Doc, replaceBlank = false, navigation?: number) {
    if (replaceBlank && docs.length === 1 && !doc.path && !doc.text && !doc.revision) docs = [item];
    else docs.push(item);
    select(item.id, navigation);
  }

  function rememberPosition() {
    if (scrollHost && doc) {
      const editorScroll = scrollHost.querySelector('.cm-scroller');
      positions.set(doc.id + doc.mode, { scroll: editorScroll?.scrollTop ?? scrollHost.scrollTop, caret: editor?.getPosition() });
    }
  }

  function navigateHistory(back: boolean) {
    const from = back ? backStack : forwardStack;
    const to = back ? forwardStack : backStack;
    while (from.length) {
      const id = from.pop()!;
      if (id !== activeId && docs.some(item => item.id === id)) {
        to.push(activeId);
        select(id, ++navigationSequence, true);
        return;
      }
    }
    notice = back ? 'No earlier open document.' : 'No later open document.';
  }

  function select(id: string, navigation = ++navigationSequence, replay = false) {
    if (navigation !== navigationSequence) return;
    if (connections) closeConnections(false);
    if (composing) { afterComposition = () => select(id, navigation, replay); return; }
    activeResult = '';
    if (id !== activeId) {
      action = null;
      aiScopeLabel = '';
      dataRange = null;
      exportRequest = 0;
      if (!replay) {
        backStack = [...backStack.slice(-99), activeId];
        forwardStack = [];
      }
      rememberPosition();
      if (id === referenceId) referenceId = activeId;
      scope = '';
      activeId = id;
    }
    persist();
  }

  function setMode(mode: Mode) {
    if (composing) { afterComposition = () => setMode(mode); return; }
    if (!modes.includes(mode) || doc.mode === mode) return;
    rememberPosition();
    // Chart and Table share one mounted grid and the same captured rows.
    if (!((doc.mode === 'Chart' || doc.mode === 'Table') && (mode === 'Chart' || mode === 'Table'))) {
      scope = '';
      dataRange = null;
    }
    action = null;
    if (mode === 'Source') exportRequest = 0;
    doc.mode = mode;
    persist();
  }

  function update(id: string, text: string, remountEditor = false) {
    const item = docs.find(tab => tab.id === id);
    if (!item || item.mode === 'Read' || item.text === text) return;
    if (remountEditor && id === activeId) rememberPosition();
    item.undo.push(item.text);
    let historyChars = 0;
    for (let index = item.undo.length - 1; index >= 0; index--) {
      historyChars += item.undo[index].length;
      if (index - item.undo.length < -200 || (historyChars > 16 * 1024 * 1024 && index < item.undo.length - 1)) {
        const tracked=receipts.get(item.undo);
        if(tracked)receipts.set(item.undo,new Map([...tracked].filter(([at])=>at>index+1).map(([at,cb])=>[at-index-1,cb])));
        item.undo.splice(0, index + 1);
        break;
      }
    }
    item.redo = [];
    applyRevision(item, text);
    if (remountEditor && item.id === activeId) remount++;
  }

  function applyRevision(item: Doc, text: string) {
    item.text = text;
    item.revision++;
    item.status = dirty(item) ? 'Unsaved' : 'Saved';
    if (dirty(item)) enqueueRecovery(item);
    else if (native) void clearStoredRecovery(item.id, item.revision).catch(report);
  }

  function history(direction: 'undo' | 'redo', id = activeId) {
    const item = docs.find(tab => tab.id === id);
    if (!item || item.mode === 'Read') return;
    const value = item[direction].pop();
    if (!item || value === undefined) return;
    rememberPosition();
    item[direction === 'undo' ? 'redo' : 'undo'].push(item.text);
    applyRevision(item, value);
    if(direction==='undo'){
      const tracked=receipts.get(item.undo);
      const depth=item.undo.length+1;
      const callback=tracked?.get(depth);
      tracked?.delete(depth);
      callback?.();
    }
    if (id === activeId) remount++;
  }

  function editorAction(host: HTMLElement, settings: {id: string; mode: Mode; count: number}) {
    const item = docs.find(tab => tab.id === settings.id);
    if (!item || settings.mode === 'Table' || settings.mode === 'Chart') return;
    cursor = 'Ln 1 · Col 1';
    const instance = mountEditor(host, {
      onCursor: (line, column) => { if (activeId === item.id) cursor = 'Ln ' + line + ' · Col ' + column; },
      bookmarkKey: item.id, text: item.text, mode: settings.mode, kind: item.kind, path: item.path,
      ...((item.path && vault?.files.some(file => file.path === item.path)) ? {
        onVaultLink: (target: string) => void openVaultTarget(item.path!, target).catch(report),
        vaultImage: (target: string) => embedVault(item.path!, target, 'image'),
        vaultPreview: (target: string) => embedVault(item.path!, target, 'note'),
      } : {}),
      onChange: text => { if (activeId === item.id && item.mode === settings.mode) update(item.id, text); },
      onError: report, onSelection: text => { if (activeId === item.id) scope = text; },
      onOpenExternal: url => void native.openExternal(url).catch(report),
      onOpenRelative: href => {
        if (activeId !== item.id) return;
        if (!item.path && !href.startsWith('#')) return;
        if (item.path && vault?.files.some(file => file.path === item.path)) {
          const relative = /^(?:\.\.?\/|#)/.test(href) ? href : './' + href;
          void openVaultTarget(item.path, relative).catch(report);
          return;
        }
        void openDocumentLink(item, href).catch(report);
      },
      onUndo: () => history('undo', item.id), onRedo: () => history('redo', item.id)
    });
    editor = instance;
    const start = () => { composing = true; };
    const end = () => {
      composing = false;
      const callback = afterComposition;
      afterComposition = undefined;
      if (callback) queueMicrotask(callback);
    };
    host.addEventListener('compositionstart', start, true);
    host.addEventListener('compositionend', end, true);
    editorReady = tick().then(() => {
      if (editor !== instance) return;
      const position = positions.get(item.id + settings.mode);
      const visual = host.querySelector<HTMLElement>('.tiptap');
      if (position?.caret) instance.restorePosition(position.caret);
      else if (visual) instance.restorePosition({ anchor: 1, head: 1 });
      const target = host.querySelector('.cm-scroller') ?? scrollHost;
      if (target) target.scrollTop = position?.scroll ?? 0;
      if (visual) visual.focus({ preventScroll: true });
      else instance.focus();
    });
    return { destroy() {
      host.removeEventListener('compositionstart', start, true);
      host.removeEventListener('compositionend', end, true);
      instance.destroy();
      if (editor === instance) editor = undefined;
    }};
  }

  function openConnections() {
    if (!vault) { notice = 'Open a vault to view connections.'; return; }
    if (connections) return;
    if (composing) { afterComposition = openConnections; return; }
    navigationSequence++;
    activeResult = '';
    connectionsOrigin = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    connections = true;
    void tick().then(() => connectionsHost?.focus({preventScroll:true}));
  }

  function closeConnections(restoreFocus = true) {
    connections = false;
    const previous = connectionsOrigin;
    connectionsOrigin = null;
    if (restoreFocus) void tick().then(() => {
      if (previous?.isConnected && !previous.closest('[inert]')) previous.focus({preventScroll:true});
      else (scrollHost?.querySelector<HTMLElement>('.tiptap, .cm-content'))?.focus({preventScroll:true});
    });
  }

  async function openDocumentLink(origin: Doc, href: string) {
    const navigation = ++navigationSequence;
    const hash = href.indexOf('#');
    const path = hash < 0 ? href : href.slice(0, hash);
    const fragment = hash < 0 ? '' : decodeURIComponent(href.slice(hash + 1));
    let id = origin.id;
    if (path && origin.path) {
      const snapshot = await native.openRelative(origin.path, path).catch(error => {
        if (navigation === navigationSequence) throw error;
        return null;
      });
      if (!snapshot || navigation !== navigationSequence) return;
      id = openSnapshot(snapshot, navigation);
    }
    await tick();
    await editorReady;
    if (navigation !== navigationSequence || id !== activeId) return;
    notice = '';
    if (fragment && !editor?.revealAnchor(fragment)) notice = 'Anchor not found: ' + fragment;
  }

  async function openVault() {
    const index = await native.vault?.open();
    if (!index) return;
    navigationSequence++;
    rememberPosition();
    workspaceEpoch++;
    if (searching) cancelSearch();
    browseRequest++;
    folderQuery = '';
    vault = index;
    toggle('navigation', true);
    remount++;
  }

  async function refreshVault(manual = false) {
    const index = await native.vault?.refresh();
    if (!index || vault?.root !== index.root) return;
    vault = index;
    if (!manual) return;
    const remountPreview = () => {
      if (vault?.root !== index.root || !vaultApplies) return;
      rememberPosition();
      remount++;
    };
    if (composing) {
      const previous = afterComposition;
      afterComposition = () => { previous?.(); remountPreview(); };
    } else remountPreview();
  }

  async function closeVault() {
    if (connections) closeConnections();
    navigationSequence++;
    await native.vault?.close();
    rememberPosition();
    workspaceEpoch++;
    vault = null;
    vaultNavigation = false;
    remount++;
  }

  function resolveTarget(path: string, target: string) {
    return vault ? resolveVaultLink(vault, path, target) : {kind:'missing'} as const;
  }

  async function embedVault(path: string, target: string, kind: VaultFile['kind']) {
    const resolved = resolveTarget(path, target);
    if (resolved.kind === 'ambiguous') throw new Error('More than one vault file matches ' + target + '.');
    if (resolved.kind !== 'found' || resolved.file.kind !== kind || !native.vault) {
      throw new Error('No matching vault ' + kind + ' for ' + target + '.');
    }
    return kind === 'image' ? native.vault.image(resolved.file.path) : native.vault.preview(resolved.file.path);
  }

  async function openVaultTarget(path: string, target: string) {
    const navigation = ++navigationSequence;
    const resolved = resolveTarget(path, target);
    if (resolved.kind === 'missing') { notice = 'Vault link target not found: ' + target; return; }
    if (resolved.kind === 'ambiguous') {
      vaultChoices = resolved.files;
      vaultFragment = resolved.fragment;
      surface = 'vault-choices';
      return;
    }
    await openVaultFile(resolved.file, resolved.fragment, '', undefined, navigation);
  }

  async function openVaultFile(file: VaultFile, fragment = '', context = '', line?: number, navigation = ++navigationSequence, expected?:string) {
    if (!vault?.files.some(entry => entry.path === file.path) || !native.vault) {
      if(expected!==undefined)throw Error('Vault changed. Review the sources again.')
      return
    }
    const index = vault;
    if (file.kind === 'image') {
      const image = await native.vault.image(file.path).catch(error => {
        if (navigation === navigationSequence) throw error;
        return null;
      });
      if (!image || vault?.root !== index.root || navigation !== navigationSequence) return;
      notice = '';
      vaultImageName = file.relative;
      vaultImage = image;
      surface = 'vault-image';
      return;
    }
    surface = '';
    const existing = docs.find(item => item.path === file.path);
    if(expected!==undefined&&existing&&existing.text!==expected)throw Error('The source changed. Review the note again.')
    let id = existing?.id;
    if (id) { vaultDocuments.add(id); select(id, navigation); }
    else {
      const snapshot = await native.vault.read(file.path).catch(error => {
        if (navigation === navigationSequence) throw error;
        return null;
      });
      if (!snapshot || vault?.root !== index.root || navigation !== navigationSequence) return;
      const current = docs.find(item => item.path === snapshot.path);
      if(expected!==undefined && (vault!==index || (current?.text??snapshot.text)!==expected))throw Error('The source changed. Review the note again.')
      if (current) { id = current.id; vaultDocuments.add(id); select(id, navigation); }
      else { const item = makeDocument(snapshot); id = item.id; vaultDocuments.add(id); add(item, true, navigation); }
    }
    await tick();
    await editorReady;
    if (navigation !== navigationSequence || id !== activeId || !editor) return;
    notice = '';
    if (fragment && !editor.revealAnchor?.(fragment)) notice = 'Anchor not found: ' + fragment;
    else if (context && line) {
      if(expected!==undefined && (vault!==index||doc.text!==expected))throw Error('Source changed. Review it again.')
      setMode('Source');
      await tick();
      await editorReady;
      if (navigation === navigationSequence && id === activeId) editor?.command('goToLine', String(line));
    } else if (context) editor.reveal(context);
  }

  async function openFiles(paths?: string[], encoding?: string, force=false) {
    if (!native) return;
    const queue = await native.intake(paths,force);
    const files = queue.filter(entry=>!entry.convert).map(entry=>entry.file);
    if (files.length) for (const snapshot of await native.open(files, encoding, queue.length>1)) openSnapshot(snapshot);
    imports.push(...queue.filter(entry=>entry.convert).map(entry=>entry.file));
    if(imports.length && !surface) {notice='';surface='import';}
  }
  type Handoff={text:string;name:string;kind:string;revision:number;format:'html'|'pdf'|'docx';grantId:string;requestId:string;expiresAt:number}
  let handoff=$state.raw<{source:Doc;request:Handoff}|null>(null)
  onMount(()=>{
    let timer:ReturnType<typeof setTimeout>
    function dismiss(){
      if(surface==='agent-export')surface=''
      handoff=null
      clearTimeout(timer)
    }
    function receive(e:Event){
      const request=(e as CustomEvent<Handoff>).detail
      if(surface || connections || !request || !['html','pdf','docx'].includes(request.format) ||
        !Number.isFinite(request.expiresAt) || request.expiresAt<=Date.now())return
      const source=makeDocument(undefined,leaf(request.name))
      source.text=request.text
      source.revision=request.revision
      source.kind=request.kind
      handoff={source,request}
      surface='agent-export'
      clearTimeout(timer)
      if(request.expiresAt!==Number.MAX_SAFE_INTEGER)timer=setTimeout(dismiss,request.expiresAt-Date.now())
      e.preventDefault()
    }
    function invalidate(e:Event){
      const id=(e as CustomEvent<string>).detail
      if(handoff&&(handoff.request.grantId===id||handoff.request.requestId===id))dismiss()
    }
    window.addEventListener('hearth-export-preview',receive)
    window.addEventListener('hearth-revoked',invalidate)
    window.addEventListener('hearth-cancelled',invalidate)
    return ()=>{
      clearTimeout(timer)
      window.removeEventListener('hearth-export-preview',receive)
      window.removeEventListener('hearth-revoked',invalidate)
      window.removeEventListener('hearth-cancelled',invalidate)
    }
  })
  $effect(()=>{
    if(surface!=='agent-export' && handoff){
      void localAgents().decision(handoff.request.requestId,'declined').catch(report);
      handoff=null;
    }
  })
  function nextImport(name?:string,text?:string,origin?:string) {
    if(surface==='import')imports.shift();
    surface=imports.length?'import':'';
    if(name && text && origin) {
      const item=makeDocument(undefined,name);
      item.importOrigin=origin;
      if(item.kind==='csv' && !text.split('\r\n',1)[0].includes(','))item.mode='Source';
      notice = "Imported from " + leaf(origin) + " · Original unchanged";
      add(item,true);
      update(item.id,text,true);
    }
  }
  let importing=false;
  $effect(()=>{
    if(surface==='import')importing=true;
    else if(importing){importing=false;imports=[]}
    else if(!surface&&imports.length)surface='import';
  });

  function openSnapshot(snapshot: Awaited<ReturnType<typeof native.openRelative>>, navigation?: number) {
    const existing = docs.find(item => item.path === snapshot.path);
    if (existing) { select(existing.id, navigation); return existing.id; }
    const item = makeDocument(snapshot);
    add(item, true, navigation);
    return item.id;
  }

  function cancelSearch() {
    const id = browseRequest++;
    searching = false;
    void native.cancelSearch(id).catch(report);
  }

  async function browse(path: string, search?: string) {
    if (searching) cancelSearch();
    const request = ++browseRequest;
    searching = !!search;
    let next: Entry[];
    try {
      next = search ? await native.search(path, search, regex, matchCase, request) : await native.list(path);
    } catch (error) {
      if (request !== browseRequest) return;
      throw error;
    } finally {
      if (request === browseRequest) searching = false;
    }
    if (request !== browseRequest || vault) return;
    if (path !== folder) workspaceEpoch++;
    folderQuery = search ?? '';
    folder = path;
    entries = next;
    filter = '';
    persist();
  }

  function assignDocumentPath(item: Doc, path: string) {
    const pathChanged = item.path !== path;
    if (pathChanged) copilotSession.detach(item);
    if (pathChanged && item.id === activeId) rememberPosition();
    retargetDocument(item, path);
    if (pathChanged && item.id === activeId) remount++;
  }

  async function clearStoredRecovery(id: string, revision: number) {
    const item = docs.find(tab => tab.id === id);
    const cleanupRevision = item && !dirty(item) ? Math.max(revision, item.revision) : revision;
    const prior = waitForRecovery(id);
    creditSave(id, revision);
    const removal = queueRecoveryOperation(id, () => native.journalRemove(id,
      docs.find(tab => tab.id === id) === item ? cleanupRevision : revision)).catch(report);
    if (await prior) await removal;
  }

  const saveOne = createFileTransactions({
    native,
    docs: () => docs,
    saving,
    retarget: assignDocumentPath,
    savedLink:rebindSavedLinks,
    clearRecovery: clearStoredRecovery,
    enqueueRecovery,
    persist,
    refreshAfterSave: (id, path) => {
      if (vault?.files.some(file => file.path === path) || vaultDocuments.has(id)) void refreshVault().catch(report);
    },
    report,
    notice: message => { notice = message; },
    onIssue: (id, issue) => { targetId = id; surface = issue; },
  });

  async function discardTab(id: string) {
    const item = docs.find(tab => tab.id === id);
    if (!item || fileBusy || saving.has(id)) return;
    const revision = item.revision;
    const unchanged = () => docs.includes(item) && item.revision === revision;
    fileBusy = true;
    closeError = '';
    try {
      if (!await waitForRecovery(id) || !unchanged()) throw new Error('Pending recovery could not be completed before discard.');
      cancelRecovery(id);
      if (native) await queueRecoveryOperation(id, async () => {
        if (!unchanged()) throw new Error('Draft changed during discard.');
        await native.journalRemove(id, revision);
      });
      if (!unchanged()) throw new Error('Draft changed during discard.');
      await removeTab(id, true);
      surface = '';
    } catch {
      notice = closeError = 'Could not discard the recovery draft. The tab is still open.';
      if (docs.includes(item) && dirty(item)) enqueueRecovery(item);
    } finally {
      fileBusy = false;
    }
  }

  async function removeTab(id: string, discarded = false) {
    const index = docs.findIndex(item => item.id === id);
    if (index < 0) return;
    const item = docs[index];
    const revision = item.revision;
    if (id === activeId) rememberPosition();
    if (!discarded) {
      closed.push(closedTab(item, value => $state.snapshot(value)));
      if (closed.length > 16) {
        const expired = closed.shift()!;
        vaultDocuments.delete(expired.id);
        for (const key of positions.keys()) if (key.startsWith(expired.id)) positions.delete(key);
      }
    }
    forgetRecovery(id);
    recoveryPaused.delete(id);
    recoveryRetryRequested.delete(id);
    recoveryFailed.delete(id);
    docs.splice(index, 1);
    if (!docs.length) docs.push(makeDocument());
    if (id === activeId) select(docs[Math.min(index, docs.length - 1)].id);
    persist();
    await flushSession();
    if (!discarded && native) await queueRecoveryOperation(id, () => native.journalRemove(id, revision)).catch(report);
  }

  function closeTab(id: string) {
    if (dirty(docs.find(item => item.id === id)!)) { closeError = ''; targetId = id; surface = 'close'; }
    else void removeTab(id);
  }

  function checkpoint(item: Doc, label: string) {
    checkpoints[item.id] = [...(checkpoints[item.id] ?? []), { revision: item.revision, text: item.text, label }];
    persist();
  }

  function editableForReview(item: Doc) {
    const refusal = readOnlyReviewNotice(item);
    if (!refusal) return true;
    notice = refusal;
    return false;
  }

  function review(next: Proposal) {
    const refusal = reviewAdmission(docs, next, surface === 'review' && Boolean(proposal));
    if (refusal) { notice = refusal; next.onDeclined?.(); return false; }
    reviewError = '';
    proposal = next;
    surface = 'review';
    return true;
  }

  async function applyReview() {
    if (applyingReview) return;
    if (composing || saving.size || fileBusy) {
      reviewError = 'Finish editing or saving before applying the change.';
      return;
    }
    const decision = reviewApplication(docs, proposal);
    if (decision.kind !== 'apply') {
      notice = reviewError = decision.notice;
      if (decision.kind === 'readonly') { surface = ''; declineReview(); }
      return;
    }
    const { item, proposal: accepted } = decision;
    const valid = reviewGuard(() => docs, item, accepted);
    applyingReview = true;
    reviewError = '';
    try {
      await commitReview(item, accepted.text, 'Before ' + accepted.reason,
        () => surface === 'review' && proposal === accepted && !saving.size && valid(), accepted.agentApproval, accepted.verifyFiles);
      update(item.id, accepted.text, true);
      if(accepted.onUndone){
        const tracked=receipts.get(item.undo)??new Map<number,()=>void>();
        tracked.set(item.undo.length,accepted.onUndone);
        receipts.set(item.undo,tracked);
      }
      surface = '';
      proposal = null;
      try { accepted.onApplied?.(); } catch (error) { report(error); }
    } catch (error) {
      reviewError = error instanceof Error ? error.message : 'Could not protect the change. Retry when storage is available.';
    } finally {
      applyingReview = false;
      for (const action of afterApply.splice(0)) action();
    }
  }

  function addNote(text: string) {
    if (!text.trim()) return;
    notes.push({ id: doc.id, revision: doc.revision, text, source: scope || doc.name });
    persist();
  }

  function toggle(panel: 'navigation' | 'copilot', show?: boolean) {
    const visible = panel === 'navigation' ? navigation : copilot;
    latest = panel;
    if (panel === 'navigation' && vault) { vaultNavigation = show ?? !visible; return; }
    if (panel === 'copilot' && !(show ?? !visible)) action = null;
    preferences[folder] = { ...panels, [panel]: show ?? !visible };
    persist();
  }

  async function compareDisk(id: string, reload = false) {
    const item = docs.find(tab => tab.id === id);
    if (!item?.path) return;
    const snapshot = await native.read(item.path, item.encoding);
    if (reload) {
      if (!editableForReview(item)) { surface = ''; return; }
      checkpoint(item, 'Before reload');
      const textChanged = item.text !== snapshot.text;
      if(item.token!==snapshot.token){
        copilotSession.detach(item);
        if(!textChanged)item.revision++;
      }
      item.token = snapshot.token; item.linkIdentity = snapshot.linkIdentity;
      item.saved = snapshot.text;
      item.status = 'Saved';
      update(id, snapshot.text, true);
      item.savedRevision=item.revision;
      if (!textChanged) void clearStoredRecovery(id, item.revision).catch(report);
      persist();
      surface = '';
    } else {
      targetId = id;
      inputValue = snapshot.text;
      surface = 'compare';
    }
  }
  async function locateMissing(id: string) {
    const item = docs.find(tab => tab.id === id);
    if (!item) return;
    const [snapshot] = await native.open(undefined, item.encoding);
    if (!snapshot || !docs.includes(item) || targetId !== id || surface !== 'missing') return;
    if (docs.some(tab => tab.id !== id && tab.path === snapshot.path)) {
      notice = 'Close the destination tab before locating the original here.';
      return;
    }
    const pristinePlaceholder = missingPlaceholders.get(id) === item.revision && !dirty(item);
    missingPlaceholders.delete(id);
    const pathBeforeLocate = item.path;
    copilotSession.detach(item);
    if (pristinePlaceholder) item.text = snapshot.text;
    assignDocumentPath(item, snapshot.path);
    item.token = snapshot.token; item.linkIdentity = snapshot.linkIdentity;
    item.encoding = snapshot.encoding;
    item.saved = snapshot.text;
    item.status = dirty(item) ? 'Unsaved' : 'Saved';
    if (pristinePlaceholder && id === activeId && pathBeforeLocate === snapshot.path) remount++;
    if (dirty(item)) await recover(id);
    else void clearStoredRecovery(id, item.revision).catch(report);
    persist();
    surface = '';
  }

  function tabName(item: Doc) {
    const others = docs.filter(tab => tab.id !== item.id && tab.name === item.name);
    if (!others.length) return item.name;
    const parts = item.path?.split(/[\\/]/) ?? [];
    for (let count = 2; count <= parts.length; count++) {
      const suffix = parts.slice(-count).join('/');
      if (others.every(tab => tab.path?.split(/[\\/]/).slice(-count).join('/') !== suffix)) return suffix;
    }
    return item.path || item.name + ' (' + (docs.indexOf(item) + 1) + ')';
  }

  async function fileCommand(id: string, path = doc.path ?? '') {
    moveReview = null;
    fileError = '';
    destinationRoot = vault?.root ?? folder;
    destinationEpoch = workspaceEpoch;
    if (id === 'new-folder' && !destinationRoot) { notice = 'Open a folder first'; return; }
    if (!path && id !== 'new-folder') { notice = 'Save the document first'; return; }
    if (id === 'copy-path') return native.copyPath(path);
    if (id === 'reveal') return native.reveal(path);
    targetPath = path;
    targetId = docs.find(tab => tab.path === path)?.id ?? '';
    inputValue = id === 'rename' ? leaf(path) : id === 'move' ? path : '';
    surface = id;
    if (id === 'trash') await confirmFile();
  }

  async function confirmFile() {
    if (fileBusy) return;
    fileBusy = true;
    fileError = '';
    try { await performFileCommand(); }
    catch (error) { fileError = error instanceof Error ? error.message : String(error); }
    finally { fileBusy = false; }
  }

  async function performFileCommand() {
    const id = surface;
    const item = docs.find(tab => tab.id === targetId);
    if (destinationEpoch !== workspaceEpoch || destinationRoot !== (vault?.root ?? folder)) {
      surface = ''; notice = 'Workspace changed. Choose the destination again.'; return;
    }
    const separator = (id === 'new-folder' ? destinationRoot : targetPath || folder).includes('\\') ? '\\' : '/';
    const name = inputValue.trim();
    if ((id === 'rename' || id === 'new-folder') && (!name || name.includes('/') || name.includes('\\') || name === '.' || name === '..')) {
      notice = 'Enter a single file or folder name'; return;
    }
    const directory = id === 'rename' ? parent(targetPath) : destinationRoot;
    const path = id === 'rename' || id === 'new-folder' ? directory.replace(/[\\/]$/, '') + separator + name : name;
    if (id === 'trash') {
      if (item && dirty(item)) { notice = 'Save the unsaved tab before moving this file to Trash.'; return; }
      const moved = await native.trash(targetPath, item?.token);
      surface = '';
      if (!moved) return;
      if (item) await removeTab(item.id);
    } else if (id === 'new-folder') await native.mkdir(path);
    else if (id === 'duplicate') await native.duplicate(targetPath, path, item?.token);
    else {
      const indexed = vault?.files.find(entry=>entry.path===targetPath && entry.kind==='note');
      if(indexed && vault && native.vault) {
        if(!moveReview || moveReview.destination!==path || moveReview.source.path!==targetPath) {
          const source=await native.vault.read(targetPath);
          const repairs=await planRepairs(vault,targetPath,path,native.vault.read);
          if(surface!==id || destinationEpoch!==workspaceEpoch)return;
          const inventory=vault.files.map(({path,digest})=>({path,digest}));
          moveReview={root:vault.root,source,repairs,destination:path,inventory};
          return;
        }
        const plan=moveReview;
        const touched=new Map([plan.source,...plan.repairs.map(r=>r.snapshot)].map(s=>[s.path,s]));
        for(const open of docs){
          if(open.path===path)throw Error('Close the destination tab first.');
          const snap=open.path && touched.get(open.path);
          if(snap && (dirty(open)||open.mode==='Read'||open.token!==snap.token||saving.has(open.id)))
            throw Error('Resolve edits or close '+open.name+' before moving.');
        }
        if(docs.some(d=>d.path&&plan.inventory.some(f=>f.path===d.path)&&(dirty(d)||saving.has(d.id))))
          throw Error('Save or close unsaved vault notes before checking links.');
        const prior=new Map(docs.map(d=>[d.id,d.revision]));
        try{ await native.vault.move(plan); }
        catch(error){
          moveReview=null;
          throw Error(String(error instanceof Error?error.message:error)+' Reopen the vault to recover any pending changes before retrying.');
        }
        moveReview=null;
        for(const open of docs) {
          if(!open.path || !touched.has(open.path))continue;
          const next=open.path===targetPath?path:open.path;
          const snapshot=await native.read(next,open.encoding);
          if(open.revision!==prior.get(open.id)||dirty(open)){
            open.status='File changed on disk';
            notice='Draft preserved. Compare with disk before saving.';
            continue;
          }
          assignDocumentPath(open,next);
          open.token=snapshot.token; open.linkIdentity=snapshot.linkIdentity;
          if(open.text!==snapshot.text){
            open.text=open.saved=snapshot.text;
            open.savedRevision=++open.revision;
            open.undo=[];open.redo=[];
            open.status='Saved';
            if(open.id===activeId)remount++;
          }
        }
        if(!docs.some(d=>d.status==='File changed on disk'))notice='Moved to '+path+' · '+plan.repairs.length+' notes updated';
      } else {
        if(linkedDestination)throw Error('This linked file cannot be moved safely.');
        await native.rename(targetPath,path,item?.token);
        if(item){
          const snapshot=await native.read(path,item.encoding);
          assignDocumentPath(item,snapshot.path);
          item.token=snapshot.token; item.linkIdentity=snapshot.linkIdentity;
          if(dirty(item))await recover(item.id);
        }
      }
      persist();
    }
    if (vault) void refreshVault().catch(report);
    surface = '';
    if (folder && !vault) await browse(folder);
  }

  async function exportData(id: string, request: DataPublication) {
    if (doc.id !== id || surface || activeResult || connections) throw new Error('Return to the source and reopen Export.');
    const completed = await native.publish(request);
    if (completed) notice = 'Exported ' + request.name;
    return completed;
  }

  function chooseReport(sourceId: string, snapshot: DataInsertion) {
    if (doc.id !== sourceId || doc.revision !== snapshot.revision || surface || activeResult || connections) {
      notice = 'Return to the current data and refresh the snapshot.';
      return;
    }
    snapshotRequest = { ...snapshot, sourceId, sourcePath:doc.path, sourceKind:doc.kind, sourceText:doc.text };
    reportId = reportChoices.find(tab => !snapshot.png || tab.path)?.id ?? '';
    fileError = '';
    surface = 'insert-snapshot';
  }

  function choosePeriodReport(sourceId:string, request:PeriodReportRequest) {
    if(doc.id!==sourceId || doc.revision!==request.revision || doc.path!==request.path || doc.token!==request.token ||
      dirty(doc) || !request.valid() || surface || activeResult || connections) {
      notice='Return to the source and recheck the saved pivot.';
      return;
    }
    periodRequest={...request,sourceId};
    reportId='';
    keepReportReceipt=false;
    fileError='';
    surface='period-report';
  }

  async function preparePeriodReport() {
    const request=periodRequest;
    if(!request || !keepReportReceipt || !reportId || fileBusy)return;
    fileBusy=true;
    fileError='';
    try {
      const source=docs.find(tab=>tab.id===request.sourceId);
      const target=reportChoices.find(tab=>tab.id===reportId);
      if(!native.keptWork || !source || !target?.path || !target.token || dirty(target))
        throw Error('Choose a saved editable Markdown report.');
      const keptWork=native.keptWork.bind(native);
      const captured=(item:Doc)=>({id:item.id,path:item.path!,token:item.token!,identity:item.linkIdentity,revision:item.revision,text:item.text,mode:item.mode,encoding:item.encoding});
      const from=captured(source),to=captured(target);
      const matches=(item:Doc, snapshot:ReturnType<typeof captured>)=>docs.includes(item) && item.id===snapshot.id && item.path===snapshot.path && item.token===snapshot.token && item.linkIdentity===snapshot.identity && item.revision===snapshot.revision && item.text===snapshot.text && item.mode===snapshot.mode && item.encoding===snapshot.encoding && !dirty(item);
      const valid=()=>activeId===from.id && request.valid() && from.path===request.path && from.token===request.token && from.revision===request.revision && matches(source,from) && matches(target,to);
      const requireCurrent=()=>{if(!valid())throw Error('The source or report changed. Reopen and recheck the saved pivot.');};
      const identity={path:from.path,token:from.token,id:request.id,generation:request.generation};
      const verifyFiles=async()=>{
        requireCurrent();
        const fresh=await keptWork('resume',{...identity,publication:true});
        const previous=fresh.receipts?.find(receipt=>receipt.period===request.values.period);
        if(!['current','changed'].includes(fresh.state) || fresh.id!==request.id || fresh.generation!==request.generation ||
          previous?.revision!==request.previous?.revision || previous?.digest!==request.previous?.digest ||
          previous?.sourceHash!==request.previous?.sourceHash)
          throw Error('The saved pivot or report receipt changed. Resume and recheck it.');
        for(const snapshot of [from,to]){
          if(!snapshot.identity || !await native.checkLinkedFile(snapshot.path,snapshot.token,snapshot.identity))
            throw Error('The source or report file changed on disk. Reopen it before reviewing.');
        }
        requireCurrent();
      };
      await verifyFiles();
      if(surface!=='period-report' || periodRequest!==request || reportId!==to.id || !keepReportReceipt)return;
      const basename=leaf(from.path);
      const paragraph=pivotReportParagraph(basename,request.values);
      const digest=await pivotReportDigest(paragraph);
      const eol=lineEnding(to.text);
      const next=request.previous?await updatePivotReport(to.text,basename,request.previous,request.values):
        (to.text?to.text+eol+eol:'')+paragraph;
      if(!request.previous)await updatePivotReport(next,basename,{...request.values,digest,sourceHash:'',revision:0},request.values);
      await verifyFiles();
      if(surface!=='period-report' || periodRequest!==request || reportId!==to.id || !keepReportReceipt)return;
      review({id:to.id,revision:to.revision,text:next,actor:'Local snapshot',source:source.name,
        reason:request.previous?'Update static period report':'Insert static period report',
        dependencies:[{id:from.id,revision:from.revision}],validate:valid,verifyFiles,
        onApplied:()=>{
          const receipt={...request.values,digest};
          void keptWork('recordSnapshot',{...identity,expectedRevision:request.previous?.revision??0,receipt})
            .then(()=>{notice='Report receipt saved privately.';})
            .catch(()=>{notice='Report applied, but the private receipt could not be saved. Review the draft manually before publishing again.';});
          select(to.id);
        }});
    }catch(error){fileError=error instanceof Error?error.message:'Could not prepare the period report.';}
    finally{fileBusy=false;}
  }

  async function prepareSnapshot() {
    const request = snapshotRequest;
    if (!request || fileBusy) return;
    fileBusy = true;
    fileError = '';
    const source = docs.find(tab => tab.id === request.sourceId);
    const currentSource = () => !!source && docs.includes(source) && source.revision === request.revision &&
      source.path === request.sourcePath && source.kind === request.sourceKind && source.text === request.sourceText;
    const current = () => surface === 'insert-snapshot' && request === snapshotRequest && currentSource();
    try {
      if (!source || !current()) throw new Error('Refresh the source before inserting.');
      let target = reportChoices.find(tab => tab.id === reportId);
      if (!reportId) {
        target = makeDocument(undefined,'Report.md');
        if (request.png) {
          // A chart needs a saved destination for its relative attachment.
          // Copy mode forbids replacing any existing report.
          const path = await native.pickSave(target.name);
          if (!path || !current()) return;
          if (!isMarkdown(kindOf(path))) throw new Error('Choose a new Markdown file.');
          const saved = await native.save({id:target.id,revision:0,path,sourcePath:target.name,text:'',as:true,copy:true});
          target = makeDocument(saved);
        }
        if (!current()) return;
        add(target);
        reportId = target.id;
        target = docs.find(tab => tab.id === reportId);
      }
      if (!target || target.mode === 'Read') throw new Error('Choose an editable Markdown document.');
      const {id, revision, path, text} = target;
      let block = request.markdown;
      if (request.png) {
        if (!path) throw new Error('Save the report before adding a chart.');
        if (!request.png.startsWith('data:image/png;base64,')) throw new Error('Chart unavailable.');
        const bytes = Uint8Array.from(atob(request.png.slice(22)), c => c.charCodeAt(0));
        const image = await native.attachImage(path,bytes);
        if (!image) return;
        block = '![Chart](' + encodeURIComponent(image) + ')';
      }
      if (!block || !current() || !docs.includes(target) || target.revision !== revision || target.path !== path)
        throw new Error('The source or report changed. Rebuild the snapshot.');
      const eol = lineEnding(text);
      const caption = request.caption.replace(/[\r\n]+/g,' ').replace(/[&|<>"\\`*_~\[\]!]/g, c => '&#' + c.charCodeAt(0) + ';');
      const next = (text ? text + eol + eol : '') + block.replaceAll('\n',eol) + eol + eol + caption;
      review({id, revision, text:next, actor:'Local snapshot', source:source.name, reason:request.png ? 'Insert static chart' : 'Insert static table',
        dependencies:[{id:source.id,revision:request.revision}],
        validate:()=>currentSource() && docs.find(tab => tab.id === id)?.path === path,
        onApplied:()=>select(id)});
    } catch (error) { fileError = error instanceof Error ? error.message : 'Could not prepare the snapshot.'; }
    finally { fileBusy = false; }
  }

  async function requestClose() {
    if (closing) return;
    closing = true;
    const drafts = new Map(docs.filter(dirty).map(item => [item, {
      revision: item.revision, savedRevision: item.savedRevision, path: item.path,
      token: item.token, linkIdentity: item.linkIdentity, encoding: item.encoding,
    }] as const));
    try {
      const recovered = await Promise.all([...drafts.keys()].map(item => recover(item.id)));
      if (recovered.every(Boolean)) {
        persist();
        await flushSession();
        const unsafe = docs.some(item => {
          if (!dirty(item)) return false;
          const covered = drafts.get(item);
          return !covered || recoveryPaused.has(item.id) || item.revision !== covered.revision ||
            item.savedRevision !== covered.savedRevision || item.path !== covered.path || item.token !== covered.token ||
            item.linkIdentity !== covered.linkIdentity || item.encoding !== covered.encoding;
        });
        if (!unsafe && !applyingReview && !composing && !(fileBusy && surface === 'close')) {
          await native.closeReady();
          return;
        }
      }
      notice = 'Drafts changed or recovery paused. Save or copy unsaved drafts before quitting.';
    } catch (error) { report(error); }
    try { await native.closeCancelled?.(); }
    finally { closing = false; }
  }

  async function run(command: string) {
    if (closing && (command === 'quit' || command === 'close-app')) return;
    if (savingAI || applyingReview || (fileBusy && surface === 'close')) {
      if (command === 'quit' || command === 'close-app') native.closeCancelled?.();
      return;
    }
    const input = document.activeElement;
    const {action: route, id} = routeCommand(command, {
      dialog: !!surface, busy: fileBusy, graph: connections, result: !!activeResult,
      field: !!input?.matches('input,textarea'),
      overlayEditor: input instanceof HTMLElement && input.matches('[contenteditable=true]') &&
        !!(surface ? input.closest('.dialog') : connectionsHost?.contains(input)),
    });
    menu = '';
    switch (route) {
      case 'field': document.execCommand(id); return;
      case 'close-dialog': surface = ''; return;
      case 'close-graph': closeConnections(); return;
      case 'close-result': closeResult(activeResult); return;
      case 'notice': notice = 'Return to a document to use this command.'; return;
      case 'ignore': return;
    }
    try {
      switch (id) {
        case 'export': case 'print':
          if (composing) { afterComposition = () => void run(id); break; }
          if (id === 'export' && isData(doc.kind)) {
            if (doc.mode === 'Source') setMode('Table');
            exportRequest++;
          } else {
            publishKind = id === 'print' ? 'print' : 'html';
            surface = 'publish';
          }
          break;
        case 'cut': case 'copy': case 'paste': case 'pasteAndMatchStyle': case 'selectAll':
        case 'zoomIn': case 'zoomOut': case 'resetZoom': case 'recover-previous': case 'sample-project':
          await native.desktopCommand(id); break;
        case 'back': case 'forward': navigateHistory(id === 'back'); break;
        case 'properties':
          if (!vaultApplies || doc.mode !== 'Write') { notice = 'Open a vault note in Write to edit properties.'; break; }
          surface = 'properties'; break;
        case 'split':
          if (reference) referenceId = '';
          else if (docs.length < 2) notice = 'Open a second document to use as a reference.';
          else referenceId = docs.find(tab => tab.id !== activeId)!.id;
          break;
        case 'compare-tabs':
          if (docs.length < 2) { notice = 'Open a second document to compare.'; break; }
          surface = 'compare-tabs'; break;
        case 'folder-search':
          if (vault) {
            toggle('navigation', true);
            await tick();
            document.querySelector<HTMLButtonElement>('.vault-switcher button')?.click();
            await tick();
            document.querySelector<HTMLInputElement>('.vault-search')?.focus();
          } else if (folder) { inputValue = folderQuery; surface = id; }
          else notice = 'Open a folder or vault first.';
          break;
        case 'new': add(makeDocument()); break;
        case 'open': await openFiles(); break;
        case 'google-import': case 'connected-import': surface=id;break;
        case 'import': await openFiles(undefined,undefined,true); break;
        case 'open-windows1252': await openFiles(undefined, 'windows1252'); break;
        case 'open-vault': await openVault(); break;
        case 'connections':
          if (!vault) await openVault();
          if (vault) openConnections();
          break;
        case 'open-folder': { const path = await native.pickFolder(); if (path) { if (vault) await closeVault(); await browse(path); toggle('navigation', true); } break; }
        case 'recent': recent = await native.recent(); surface = 'recent'; break;
        case 'save': case 'save-as': case 'save-copy': await saveOne(activeId, id); break;
        case 'save-all': {
          const results: { id: string; name: string; outcome: 'saved' | 'failed' | 'cancelled' }[] = [];
          for (const item of [...docs].filter(dirty)) {
            if (await saveOne(item.id)) results.push({ id: item.id, name: item.name, outcome: 'saved' });
            else {
              const failed = item.status === 'Save failed' || item.status === 'Conflict' || item.status === 'File missing';
              results.push({ id: item.id, name: item.name, outcome: failed ? 'failed' : 'cancelled' });
              if (!failed) break;
            }
          }
          notice = results.map(({ id, name, outcome }) =>
            name + (outcome === 'saved' && docs.some(item => item.id === id && dirty(item))
              ? ' newer edits unsaved' : ' ' + outcome)).join(' · ') || 'All documents saved';
          break;
        }
        case 'close': closeTab(activeId); break;
        case 'reopen': {
          const item = closed.pop();
          if (!item) break;
          const open = docs.find(other => other.id === item.id || (item.path && other.path === item.path));
          if (open) select(open.id);
          else {
            const restored = await reopenTab(item, (file, encoding) => native.read(file, encoding));
            const existing = docs.find(other => other.id === restored.id || (restored.path && other.path === restored.path));
            if (existing) select(existing.id);
            else { add(restored); if (dirty(restored)) enqueueRecovery(restored); }
          }
          break;
        }
        case 'quit': case 'close-app':
          await requestClose();
          break;
        case 'undo': case 'redo': history(id); break;
        case 'write': setMode('Write'); break;
        case 'source': setMode('Source'); break;
        case 'read': setMode('Read'); break;
        case 'table-view': setMode('Table'); break;
        case 'chart': setMode('Chart'); break;
        case 'toggle-navigation': toggle('navigation'); break;
        case 'toggle-copilot': toggle('copilot'); break;
        case 'focus': focused = !focused; break;
        case 'toggle-inline-menu':
          if (mac) {
            showMenuRow = !showMenuRow;
            localStorage.setItem('hearth.showMenuRow', showMenuRow ? 'yes' : 'no');
          }
          break;
        case 'shortcuts': query=''; surface='shortcuts'; break;
        case 'palette': query = ''; surface = 'palette'; break;
        case 'link': case 'image': case 'embed':
          openInsert(id);
          break;
        case 'notes': case 'go-to-line': case 'heading':
          inputValue = ''; surface = id; break;
        case 'history': surface = id; break;
        case 'checkpoint': checkpoint(doc, 'Manual checkpoint'); notice = 'Checkpoint created'; break;
        case 'revert': await compareDisk(activeId); break;
        case 'duplicate': case 'rename': case 'move': case 'copy-path': case 'reveal': case 'trash': case 'new-folder':
          await fileCommand(id); break;
        case 'next-tab': case 'previous-tab': {
          const index = docs.indexOf(doc) + (id === 'next-tab' ? 1 : -1);
          select(docs[(index + docs.length) % docs.length].id);
          break;
        }
        case 'settings': surface='ai-settings'; break
        case 'ask': case 'summarize': case 'analyze': case 'extract': case 'extrapolate': case 'agents':
          scope = editor ? editor.getSelection() : scope;
          focused = false;
          toggle('copilot', true);
          requestAction(id[0].toUpperCase() + id.slice(1));
          break;
        case 'find': case 'replace':
          if (id === 'replace' || !isMarkdown(doc.kind)) setMode('Source');
          await tick(); await editorReady; editor?.command(id); break;
        case 'toggleBookmark': case 'nextBookmark': case 'previousBookmark':
          setMode('Source'); await tick(); await editorReady; editor?.command(id); break;
        case 'trim': case 'sort-lines': case 'deduplicate': {
          const selection = editor?.getSelection() || '';
          const target = selection || doc.text;
          const lines = target.split(/\r?\n/);
          const eol = target.includes('\r\n') ? '\r\n' : '\n';
          const text = (id === 'trim' ? lines.map(line => line.trimEnd()) : id === 'sort-lines' ? lines.sort() : [...new Set(lines)]).join(eol);
          if (selection && doc.text.indexOf(selection) !== doc.text.lastIndexOf(selection)) { notice = 'Choose a unique selection or clear it to transform the document.'; break; }
          const offset = doc.text.indexOf(target);
          if (offset < 0) { notice = 'Open Source to transform this selection.'; break; }
          review({ id: doc.id, revision: doc.revision, actor: 'You', source: doc.name, reason: id, text: doc.text.slice(0, offset) + text + doc.text.slice(offset + target.length) });
          break;
        }
        default: editor?.command(id);
      }
    } catch (error) { report(error); }
  }

  function keyboard(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if (showMenuRow && event.key === 'F10' && !event.shiftKey && !surface && !connections) {
      event.preventDefault();
      document.querySelector<HTMLElement>('[data-app-menu] button')?.focus();
      return;
    }
    if (event.key === 'Escape') {
      if (fileBusy || applyingReview || savingAI) return;
      if (surface) surface = '';
      else if (connections) closeConnections();
      else if (width < 820 && (navigation || copilot)) toggle(copilot ? 'copilot' : 'navigation', false);
      else if (focused) focused = false;
      return;
    }
    const id = commandForKey(event,mac);
    if ((id === 'undo' || id === 'redo') && event.target instanceof HTMLElement &&
        event.target.closest('input,textarea,[contenteditable=true]')) return;
    if (id) { event.preventDefault(); void run(id); }
  }

  onMount(() => {
    const stopSuspend=native?.onSuspend?.(()=>copilotSession.revoke());
    const queued: string[][] = [];
    const stopStudioOpen = native?.onStudioOpen?.(request=>{
      void showStudioTab(request,{
        state:()=>({docs,activeId,navigation:navigationSequence,
          busy:!loaded||closing||fileBusy||applyingReview||!!surface||composing||!!saving.size||connections}),
        read:id=>native.readStudioOpen(id),
        select:snapshot=>{
          // A generated image may have changed without modifying the report.
          // Only refresh the exact clean, active Markdown editor.
          const refresh=doc.path===snapshot.path&&isMarkdown(doc.kind)&&doc.mode!=='Source';
          if(refresh)rememberPosition();
          const id=openSnapshot(snapshot);
          if(refresh)remount++;
          return id;
        },
        mounted:async id=>{
          await tick();
          await editorReady;
          await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
          const host=scrollHost;
          return !activeResult&&doc.id===id&&!!host?.isConnected&&host.dataset.tabId===id&&
            host.clientWidth>0&&host.clientHeight>0&&!host.inert&&
            !!host.querySelector('.editor-host .tiptap, .editor-host .cm-editor, .data-tools, .table-view, .data-chart');
        },
        ack:(id,status,token)=>native.ackStudioOpen(id,status,token)
      }).catch(()=>native.ackStudioOpen(request.id,'unavailable').catch(()=>{}));
    });
    const stopOpen = native?.onOpen(paths => {
      if (applyingReview) afterApply.push(() => void openFiles(paths).catch(report));
      else if (!loaded) queued.push(paths);
      else void openFiles(paths).catch(report);
    });
    const stopCommand = native?.onCommand(id => { void run(id); });
    const stopSample = native?.onSample?.((path, file) => {
      if (applyingReview) return;
      void (vault ? closeVault() : Promise.resolve()).then(() => browse(path)).then(() => openFiles([file])).catch(report);
    });
    async function restore() {
      if (!native) { loaded = true; return; }
      try {
        const result = await restoreSession(native, missingPlaceholders, report);
        sessionWritable = result.sessionWritable;
        recoveryWarning = result.recoveryWarning;
        const { session, restored } = result;
        if (session) {
          preferences = session.preferences ?? {};
          notes = session.notes ?? [];
          checkpoints = session.checkpoints ?? {};
        }
        if (restored.length) {
          docs = restored;
          activeId = restored.some(item => item.id === session?.activeId) ? session!.activeId! : restored[0].id;
        }
        if (session?.folder) await browse(session.folder).catch(report);
      } catch (error) { sessionWritable = false; report(error); }
      loaded = true;
      for (const paths of queued) await openFiles(paths).catch(report);
      persist();
      if (sessionWritable && !recoveryWarning && native.confirmRestore) {
        await flushSession();
        try { recoveryWarning = await native.confirmRestore(); }
        catch { recoveryWarning = 'Profile migration incomplete. Earlier recovery files were kept.'; }
      }
    }
    void restore();
    return () => { stopSuspend?.(); copilotSession.reset(); stopStudioOpen?.(); stopOpen?.(); stopCommand?.(); stopSample?.(); };
  });

  function resize() {
    if (window.innerWidth < 820 && width >= 820) {
      if (vault) vaultNavigation = false;
      preferences[folder] = { navigation: vault ? panels.navigation : false, copilot: false };
    }
    width = window.innerWidth;
  }
  function drop(event: DragEvent) {
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (applyingReview) return;
    const paths = native?.droppedPaths(Array.from(event.dataTransfer?.files ?? []));
    if (paths?.length) void openFiles(paths).catch(report);
  }
  function sourceFor(result: CopilotResult) {
    if (result.request.sources?.some(source => !docs.some(tab => tab.id === source.id && tab.revision === source.revision))) return undefined;
    return docs.find(item => item.id === result.request.id && item.revision === result.request.revision);
  }

  function showResult(id:string,owner:Doc) {
    // The result is already stored. Foreground navigation owns the IME queue.
    if (composing) return;
    if (!copilotSession.tabs.has(id) || owner!==doc || !copilot || surface || connections || activeResult) return;
    navigationSequence++;
    activeResult = id;
  }

  function returnToResultSource(result: CopilotResult, quote?: string) {
    let item = sourceFor(result);
    if (!item) { notice = 'The captured revision is unavailable.'; return; }
    if (quote && result.request.sources) {
      const matches = docs.filter(tab => result.request.sources?.some(source => source.id === tab.id) && tab.text.includes(quote));
      if (matches.length !== 1) { notice = 'This passage has no unique source document.'; return; }
      item = matches[0];
    }
    select(item.id);
    if (quote) {
      if (!item.text.includes(quote) || item.text.indexOf(quote) !== item.text.lastIndexOf(quote)) {
        notice = 'This passage has no unique location in the current source.';
        return;
      }
      if (item.mode === 'Table' || item.mode === 'Chart') setMode('Source');
      void tick().then(() => revealText(quote));
    } else {
      void tick().then(() => editor?.focus());
    }
  }

  function closeResult(id: string) {
    const result = results.find(item => item.id === id);
    copilotSession.tabs.delete(id);
    if (activeResult !== id) return;
    activeResult = '';
    if (result) {
      const source = docs.find(item => item.id === result.value.request.id);
      if (source) select(source.id);
    }
    void tick().then(() => editor?.focus());
  }

  function reviewResult(result: CopilotResult, text: string, replace = false) {
    const source = sourceFor(result);
    if (!source || isData(source.kind)) { notice = 'Open the captured text revision to insert this result.'; return; }
    const selected = result.request.text;
    if (replace && (!selected || !source.text.includes(selected) || source.text.indexOf(selected) !== source.text.lastIndexOf(selected))) {
      notice = 'The captured passage has no unique location.';
      return;
    }
    const lineEnd = source.text.match(/\r\n|\r|\n/)?.[0] ?? '\n';
    const replacement = text.replace(/\r\n|\r|\n/g, lineEnd);
    review({
      id: source.id, revision: source.revision,
      text: replace ? source.text.replace(selected, () => replacement) : source.text + lineEnd.repeat(2) + replacement,
      dependencies: result.request.sources,
      actor: result.generated ? 'Assistant' : 'Local calculation', source: result.request.label,
      reason: replace ? 'Replace captured passage' : result.request.kind === 'Extract' ? 'Insert extracted table' : 'Insert result',
    });
  }

  function openInsert(kind: 'link' | 'image' | 'embed') {
    if (doc.mode !== 'Write' || !isMarkdown(doc.kind) || !editor) {
      notice = 'Switch to Write in a Markdown document to insert this item.';
      return;
    }
    if (kind === 'image' && !doc.path) {
      notice = 'Save the Markdown document before inserting a local image.';
      return;
    }
    if (kind === 'embed' && !vaultApplies) {
      notice = 'Open a vault note in Write to insert an embed.';
      return;
    }
    insertRequest++;
    imageAlt = '';
    imageBusy = false;
    insertError = '';
    targetId = doc.id;
    inputValue = kind === 'link' ? editor.linkHref?.() ?? '' : '';
    query = '';
    surface = kind;
  }

  async function chooseImage() {
    if (!doc.path || imageBusy || doc.id !== targetId) return;
    const request = insertRequest;
    const path = doc.path;
    imageBusy = true;
    insertError = '';
    try {
      const result = await native.pickImage(path);
      if (request === insertRequest && surface === 'image' && doc.path === path && result) inputValue = result;
    } catch (error) {
      if (request === insertRequest && surface === 'image') insertError = String(error instanceof Error ? error.message : error);
    } finally {
      if (request === insertRequest) imageBusy = false;
    }
  }

  async function insertImage() {
    if (!doc.path || imageBusy || doc.id !== targetId) return;
    const request = insertRequest;
    const path = doc.path;
    const relative = inputValue.trim().split('/').map(segment => {
      try { return encodeURIComponent(decodeURIComponent(segment)); }
      catch { return encodeURIComponent(segment); }
    }).join('/');
    imageBusy = true;
    insertError = '';
    try {
      await native.image(path, relative);
      if (request !== insertRequest || surface !== 'image' || doc.id !== targetId || doc.path !== path || doc.mode !== 'Write') return;
      surface = '';
      await tick();
      if (request === insertRequest && doc.id === targetId && doc.mode === 'Write') editor?.command('image', relative, imageAlt);
    } catch (error) {
      if (request === insertRequest && surface === 'image') insertError = String(error instanceof Error ? error.message : error);
    } finally {
      if (request === insertRequest) imageBusy = false;
    }
  }

  async function insertEmbed(file: VaultFile) {
    if (doc.id !== targetId || doc.mode !== 'Write' || !vaultApplies || !vault?.files.includes(file) || doc.path === file.path) return;
    surface = '';
    const id = targetId;
    const request = insertRequest;
    await tick();
    if (request === insertRequest && doc.id === id && doc.mode === 'Write' && vaultApplies) editor?.command('embed', file.relative);
  }

  async function revealBookRange(id:string,start:number,end:number){
    const item=docs.find(tab=>tab.id===id)
    if(!item || composing || start<0 || end<=start || end>item.text.length)return
    const revision=item.revision
    const navigation=++navigationSequence
    select(id,navigation)
    await tick()
    if(navigation!==navigationSequence || doc!==item || item.revision!==revision)return
    setMode('Source')
    await tick()
    await editorReady
    if(navigation!==navigationSequence || doc!==item || item.revision!==revision || item.mode!=='Source')return
    const from=item.text.slice(0,start).replace(/\r\n/g,'\n').length
    const to=from+item.text.slice(start,end).replace(/\r\n/g,'\n').length
    editor?.command('goToLine',String(item.text.slice(0,start).split(/\r\n?|\n/).length))
    editor?.restorePosition({anchor:to,head:from})
  }

  async function revealText(text: string, line?:number) {
    if(!line){editor?.reveal(text);return}
    if(composing)return;
    const source=doc, revision=doc.revision;
    setMode('Source');
    await tick();
    await editorReady;
    if(doc===source && doc.revision===revision && doc.mode==='Source')editor?.command('goToLine',String(line));
  }

  function dismissNavigationOverlay() {
    if (width < 820 && navigation) toggle('navigation', false);
  }

  function revealFromNavigation(text: string) {
    dismissNavigationOverlay();
    revealText(text);
  }

  async function openVaultFromNavigation(file: VaultFile, fragment?: string, context?: string, line?: number) {
    const request = ++navigationSequence;
    await openVaultFile(file, fragment, context, line, request);
    if (request === navigationSequence && doc.path === file.path) dismissNavigationOverlay();
  }
  function openEntry(entry: Entry) {
    if (entry.kind === 'directory' || entry.kind === 'folder') void browse(entry.path).catch(report);
    else void openFiles([entry.path]).then(async () => {
      if (doc.path !== entry.path) return;
      if (entry.line) {
        setMode('Source'); await tick(); await editorReady;
        if (doc.path === entry.path) editor?.command('goToLine', String(entry.line));
      }
      dismissNavigationOverlay();
    }).catch(report);
  }
  function draft(name: string, text: string, background = false) {
    const item = makeDocument(undefined, name);
    // Automatic drafts must not change the target of a dialog or interrupt IME.
    if (background) docs.push(item);
    else add(item);
    update(item.id, text, true);
    if (background) persist();
  }
  function focusDialog(element: HTMLElement) {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    queueMicrotask(() => (element.querySelector<HTMLElement>('input,textarea') ?? element.querySelector<HTMLElement>('button'))?.focus());
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const controls = [...element.querySelectorAll<HTMLElement>('button:not(:disabled),input,textarea,select,summary')].filter(control => control.offsetWidth > 0);
      const next = event.shiftKey ? controls.at(-1) : controls[0];
      const edge = event.shiftKey ? controls[0] : controls.at(-1);
      if (document.activeElement === edge && next) { event.preventDefault(); next.focus(); }
    };
    element.addEventListener('keydown', trap);
    return {destroy() {
      element.removeEventListener('keydown', trap);
      if (previous?.isConnected) previous.focus();
    }};
  }

  function closeMenuKey(event: KeyboardEvent) {
    if (!event.isComposing && event.keyCode !== 229 && event.key === 'Escape' && menu) {
      const trigger = document.querySelector<HTMLElement>('[data-app-menu] button[aria-expanded="true"]');
      menu = '';
      if (document.activeElement?.closest('[data-app-menu]')) trigger?.focus();
      event.preventDefault();
      event.stopPropagation();
    }
  }
  function dismissMenuOutside(event: PointerEvent) {
    if (menu && (!(event.target instanceof Element) || !event.target.closest('[data-app-menu]'))) menu = '';
  }

  let agentPhase=$state('');
  onMount(()=>localAgents()?.onActivity?.(phase=>{agentPhase=phase}));
  const mac = /Mac/.test(navigator.userAgent);
  let showMenuRow = $state(!mac || !native || localStorage.getItem('hearth.showMenuRow') === 'yes');
  const inlineMenus = $derived(width >= 1024 && showMenuRow);
</script>

{#snippet fileIcon(kind: string)}
  {#if isData(kind)}<FileSpreadsheet class="data-file-icon" size={15}/>
  {:else if isMarkdown(kind)}<FileText class="markdown-file-icon" size={15}/>
  {:else}<FileCode2 class="source-file-icon" size={15}/>{/if}
{/snippet}

<svelte:window onkeydowncapture={closeMenuKey} onpointerdown={dismissMenuOutside} onkeydown={keyboard} onresize={resize} ondrop={drop} ondragover={event => event.preventDefault()} />
{#snippet agentActivity()}
      {#if agentPhase}
        <button class="toggle agent-activity" class:needs-input={['Waiting for you','Pairing','Review pending'].includes(agentPhase)} aria-label="Local MCP activity" title={'Local MCP · '+agentPhase} onclick={()=>run('agents')}>
          <span class="dot"></span>MCP<span class="phase">{agentPhase}</span>
        </button>
      {/if}
{/snippet}
<div class:focused class="studio" inert={!!surface}>
  {#if focused}{@render agentActivity()}{/if}
  {#if !focused}
    <header class="app-bar">
      <button class="toggle" title={'Files and Outline · '+shortcutLabel('toggle-navigation',mac)} aria-label="Files and Outline" aria-pressed={navigation} onclick={() => toggle('navigation')}><PanelLeft size={17}/></button>
      <div class="brand"><img src={hearthIcon} alt="" width="24" height="24"/> Hearth</div>
      {#if showMenuRow}
      <CommandMenu {menus} {mac} expanded={inlineMenus} bind:menu {run} loadRecent={() => native.recent()}
        openRecent={path=>void openFiles([path]).catch(report)}/>
      {/if}
      <button class="search-launch" onclick={() => run('palette')} aria-label="Find a file or command"><Search size={16}/><span>Find a file or command</span><kbd>{mac ? '⌘' : 'Ctrl'} K</kbd></button>
      {@render agentActivity()}
      <button class="toggle connections-toggle" aria-label="Connections" title={'Connections · '+shortcutLabel('connections',mac)} aria-pressed={connections} onclick={() => connections ? closeConnections() : run('connections')}><Network size={17}/><span>Connections</span></button>
      <button class="toggle copilot-toggle" aria-label="Ask Hearth" title={'Ask Hearth · '+shortcutLabel('toggle-copilot',mac)} aria-pressed={copilot} onclick={() => toggle('copilot')}><Sparkles size={17}/><span>Ask Hearth</span></button>
    </header>

    <div class="toolbar" inert={connections} role="toolbar" aria-label="Document commands">
      <button class="file-action" aria-label="New" title={shortcutLabel('new',mac)} onclick={() => run('new')}><FilePlus2 size={16}/><span>New</span></button>
      <OpenMenu {mac} {run}/>
      <button class="file-action" aria-label="Save" disabled={!!activeResult} onclick={() => run('save')}><Save size={16}/><span>Save</span></button>
      {#if !activeResult}
      <div class="format-tools">
        <button aria-label="Undo" title="Undo" disabled={doc.mode === 'Read' || !doc.undo.length} onclick={() => history('undo')}><Undo2 size={17}/></button>
        <button aria-label="Redo" title="Redo" disabled={doc.mode === 'Read' || !doc.redo.length} onclick={() => history('redo')}><Redo2 size={17}/></button>
        {#if doc.mode === 'Write'}
          <select aria-label="Paragraph style" onchange={event => event.currentTarget.value === 'paragraph' ? editor?.command('paragraph') : editor?.command('heading', event.currentTarget.value)}>
            <option value="paragraph">Paragraph</option>{#each [1,2,3,4,5,6] as level}<option value={level}>Heading {level}</option>{/each}
          </select>
          {#each [{id:'bold', name:'Bold', Icon:Bold}, {id:'italic',name:'Italic',Icon:Italic}, {id:'strike',name:'Strikethrough',Icon:Strikethrough}, {id:'bulletList',name:'Bulleted list',Icon:List}, {id:'orderedList',name:'Numbered list',Icon:ListOrdered}, {id:'blockquote',name:'Quote',Icon:Quote}, {id:'table',name:'Table',Icon:Table2}] as {id, name, Icon}}
            <button title={name} aria-label={name} onmousedown={event => event.preventDefault()} onclick={() => editor?.command(id)}><Icon size={16}/></button>
          {/each}
          <button class="insert-tool" title="Insert link" aria-label="Insert link" onclick={() => run('link')}><Link2 size={16}/></button>
          <button class="insert-tool" title="Insert image" aria-label="Insert image" onclick={() => run('image')}><ImageIcon size={16}/></button>
          {#if vaultApplies}<button class="insert-tool" title="Embed" aria-label="Embed" onclick={() => run('embed')}><Paperclip size={16}/></button>{/if}
        {/if}
      </div>
      <div class="views" aria-label="Document view">
        {#each modes as mode}<button aria-pressed={doc.mode === mode} onclick={() => setMode(mode)}>{mode}</button>{/each}
      </div>
      {#if !isData(doc.kind)}
        <button class="scope-choice" title="Choose AI scope" aria-label="Choose AI scope" onmousedown={event => event.preventDefault()}
          onclick={() => { toggle('copilot', true); requestAction('Scope'); }}>
          {copilot && aiScopeLabel ? aiScopeLabel : scope ? 'Selection' : 'Document'} ▾
        </button>
      {/if}
      <div class="direct-actions">
        {#each isData(doc.kind) ? ['Analyze','Extract','Extrapolate'] : scope ? ['Summarize','Extract','Analyze'] : ['Summarize'] as label}
          <button aria-label={label} title={label} disabled={!doc.text.trim() || ((doc.mode === 'Table' || doc.mode === 'Chart') && !scope.trim())} onmousedown={event => event.preventDefault()} onclick={() => run(label.toLowerCase())}><Sparkles size={15}/><span>{label}</span></button>
        {/each}
      </div>
      {/if}
    </div>
  {/if}

  <div class="workspace">
    {#if navigation}
      <aside class="navigation" aria-label="Files and Outline">
        <div class="aside-title"><FolderOpen size={17}/> <strong title={vault?.root ?? folder}>{vault ? leaf(vault.root) : folder ? leaf(folder) || folder : 'Files'}</strong>
          {#if vault || folder}<button aria-label="New Folder…" title="New Folder…" onclick={() => run('new-folder')}><FolderPlus size={17}/></button>{/if}
        </div>
        {#if vault}
          <VaultFiles index={vault} activePath={doc.path} outline={vaultApplies ? outline : []} onReveal={revealFromNavigation} onOpen={(file, fragment, context, line) => void openVaultFromNavigation(file, fragment, context, line).catch(report)} onRefresh={() => void refreshVault(true).catch(report)} onClose={() => void closeVault().catch(report)}/>
        {:else if folder}
          <div class="file-filter">
            <button aria-label="Go to parent folder" title="Go to parent folder" onclick={() => browse(parent(folder)).catch(report)}><ArrowUp size={16}/></button>
            <input placeholder="Filter by name" aria-label="Filter by name" bind:value={filter}/>
          </div>
          <div class="folder-tools">
            {#if searching}<button onclick={cancelSearch}>Cancel search</button>
            {:else}<button onclick={() => run('folder-search')} title="Search text inside files"><Search size={14}/>Search contents</button>{/if}
            <select aria-label="Sort files by" title="Sort files by" bind:value={sorting}>
              <option value="name">Name</option><option value="date">Date</option><option value="kind">Kind</option><option value="size">Size</option>
            </select>
          </div>
          {#if folderQuery}<button onclick={() => browse(folder).catch(report)}>Clear search · {folderQuery} ({entries.length}{entries.length >= 1000 ? '+' : ''})</button>{/if}
          <div class="file-list">
            {#each visibleEntries as entry (entry.path + ':' + entry.line)}
              <div class:current={entry.path === doc.path} class="file-row">
                <button class="entry" title={entry.path} onclick={() => openEntry(entry)}>
                  {#if entry.kind === 'directory' || entry.kind === 'folder'}<Folder size={15}/>{:else}{@render fileIcon(kindOf(entry.path))}{/if}
                  <span>{entry.name}{#if entry.line} · {entry.line}<small>{entry.excerpt}</small>{/if}</span>
                </button>
                <button aria-label={'Actions for ' + entry.name} onclick={() => { targetPath = entry.path; surface = 'file-commands'; }}><Ellipsis size={15}/></button>
              </div>
            {/each}
          </div>
        {:else}
          <button class="open-folder" onclick={() => run('open-folder')} aria-label="Open Folder…">Open Folder…<small>Browse files</small></button>
          <button class="open-folder" onclick={() => run('open-vault')} aria-label="Open Vault…">Open Vault…<small>Explore linked notes</small></button>
        {/if}
        {#if !vault && outline.length}<section class="outline" aria-label="Outline">
          <h2>Outline</h2>
          {#each outline as heading}<button style:padding-left={8 + (heading.level - 1) * 12 + 'px'} onclick={() => revealFromNavigation(heading.text)}>{heading.text}</button>{/each}
        </section>{/if}
        <div class="aside-footer">
          <button onclick={() => run('notes')}><StickyNote size={15}/> Quick notes</button>
          <button onclick={() => run('history')}><History size={15}/> Version history</button>
        </div>
      </aside>
    {/if}
    <main class="document">
      {#if !focused}
        <div class="tabs" aria-label="Open documents">
          {#each docs as item (item.id)}
            <div class:active={!activeResult && item.id === activeId} class="tab">
              <button class="tab-name" aria-current={!activeResult && item.id === activeId ? 'page' : undefined} title={item.path ?? item.name} onclick={() => select(item.id)}>{@render fileIcon(item.kind)}<span>{tabName(item)}</span>{#if dirty(item)}<span class="dirty" aria-label="Unsaved changes">●</span>{/if}</button>
              <button class="tab-close" disabled={connections} aria-label={'Close ' + tabName(item)} onclick={() => closeTab(item.id)}><X size={13}/></button>
            </div>
          {/each}
          {#each results as entry (entry.id)}
            {@const label = tabName(entry.sources[0].doc)}
            <div class:active={activeResult === entry.id} class="tab">
              <button class="tab-name" aria-current={activeResult === entry.id ? 'page' : undefined} title={label}
                onclick={() => { if (connections) closeConnections(false); navigationSequence++; activeResult = entry.id; }}><Sparkles size={15}/><span>{entry.value.request.kind} · {label}</span></button>
              <button class="tab-close" disabled={connections} aria-label={'Close ' + entry.value.request.kind + ' result for ' + label}
                onclick={() => closeResult(entry.id)}><X size={13}/></button>
            </div>
          {/each}
          <button class="add-tab" aria-label="New tab" onclick={() => run('new')}>+</button>
        </div>
      {/if}
      {#if !activeResult && recoveryPaused.has(doc.id)}
        <div class="recovery-paused" role="alert">
          <div><strong>Recovery paused · {tabName(doc)}</strong><span>{recoveryRetryRequested.has(doc.id) ? 'Retry requested. Waiting for recovery to confirm the latest edits.' : recoveryFailed.has(doc.id) ? 'Recovery could not save the latest edits. Retry or save a copy.' : 'Latest edits are awaiting recovery.'}</span></div>
          <button disabled={applyingReview || fileBusy} onclick={() => retryRecovery(doc.id)}>Retry</button>
          <button disabled={saving.has(doc.id) || applyingReview || fileBusy} onclick={() => void saveOne(doc.id, 'save-copy')}>Save a Copy</button>
        </div>
      {/if}
      <div class="document-stage" class:split={!!reference && !focused && !activeResult && !connections}>
      <div class="editor-scroll" data-tab-id={doc.id} inert={!!activeResult || connections} class:prose={doc.mode === 'Write' || (doc.mode === 'Read' && isMarkdown(doc.kind))} bind:this={scrollHost}>
        {#if !loaded}
          <span class="sr-only" role="status">Restoring workspace…</span>
        {:else if doc.mode === 'Table' || doc.mode === 'Chart'}
          {@const id = doc.id}
          {#key id}<DataWorkspace token={!vaultApplies && !doc.importOrigin && doc.text===doc.saved ? doc.token : undefined} onAnalyze={()=>run('analyze')} tabKey={doc} {exportRequest} onPublish={request => exportData(id,request)}
            onInsertSnapshot={request => chooseReport(id,request)} onPeriodReport={request=>choosePeriodReport(id,request)} text={doc.text} mode={doc.mode} kind={doc.kind} path={doc.path} revision={doc.revision} onChange={(text: string) => update(id, text)} onScope={(text: string) => { if (activeId === id) scope = text; }} onRange={(range) => { if (activeId === id) dataRange = range; }} onInvalid={(error: string) => { notice = error; setMode('Source'); }}/>{/key}
        {:else}
          {#key doc.id + doc.mode + remount + vaultApplies}<div class="editor-host" use:editorAction={{ id: doc.id, mode: doc.mode, count: remount }}></div>{/key}
        {/if}
      </div>
      {#if reference && !focused && !activeResult && !connections}
        <aside class="reference-pane" aria-label="Read-only reference">
          <header><label>Reference
            <select value={reference.id} onchange={event => referenceId = event.currentTarget.value}>
              {#each docs.filter(item => item.id !== activeId) as item}
                <option value={item.id}>{item.path ?? item.name}</option>
              {/each}
            </select>
          </label>
          <button aria-label="Edit reference in main pane" onclick={() => select(referenceId)}>Swap</button>
          <button aria-label="Close reference" onclick={() => referenceId = ''}><X size={14}/></button></header>
          <pre>{reference.text}</pre>
        </aside>
      {/if}
      {#if connections && vault}
        <div class="result-layer connections-layer" tabindex="-1" bind:this={connectionsHost}>
          <Connections index={vault} activePath={doc.path} onClose={closeConnections} revisionIdentity={JSON.stringify(docs.map(d=>[d.path,d.revision,d.savedRevision]))} onOpen={(file: VaultFile,line?:number,context?:string,expected?:string) => { closeConnections(false); void openVaultFile(file,'',context,line,++navigationSequence,expected).catch(report); }}/>
        </div>
      {/if}
      {#each results as entry (entry.id)}
        {@const source = sourceFor(entry.value)}
        <div class="result-layer" hidden={activeResult !== entry.id}>
          <ResultWorkspace result={entry.value} current={!!source} canInsert={!!source && !isData(source.kind)}
            onEvidence={quote => returnToResultSource(entry.value, quote)} onReturn={() => returnToResultSource(entry.value)}
            onDraft={csv => draft('Extracted ' + entry.value.request.name.replace(/\.[^.]*$/, '') + '.csv', csv)}
            onInsert={text => reviewResult(entry.value, text)} onRewrite={text => reviewResult(entry.value, text, true)}/>
        </div>
      {/each}
      </div>
    </main>
    {#if copilot && !connections}
      <aside class="copilot" aria-label="Assistant"><Copilot onBookRange={revealBookRange} {updatedAI} settingsOpen={surface==='ai-settings'} openSettings={()=>run('settings')} recovering={!loaded || !!recoveryWarning || doc.status==='Recovered'} busy={fileBusy || applyingReview || (!!surface && surface!=='review')} {vault} onEvidence={(file,line,text)=>openVaultFile(file,undefined,'evidence',line,++navigationSequence,text)} displayName={tabName(doc)} {composing} vaultNote={vaultApplies} onConnections={()=>run('connections')} {doc} {docs} {scope} {rangeIdentity} temporary={!!activeResult} workspace={vault?.root ?? folder} onScopeLabel={(label:string) => aiScopeLabel = label} {dataRange} {action} session={copilotSession} onReview={review} onReveal={revealText} onNote={addNote} onClose={() => toggle('copilot', false)}/></aside>
    {/if}
  </div>
  {#if !focused}
    <footer class="status-bar">
      {#if activeResult}
        {@const request = results.find(entry => entry.id === activeResult)?.value.request}
        <span>{request?.kind} · {request?.name}</span>
      {:else}
        <span title={doc.path ?? vault?.root ?? folder}>{doc.path ?? vault?.root ?? folder}</span>
      {/if}
      {#if doc.mode === 'Source' && !activeResult}
        <span>{cursor}</span><span>{doc.encoding.toUpperCase()} · {doc.text.includes('\r\n') ? 'CRLF' : doc.text.includes('\r') ? 'CR' : 'LF'}</span>
      {/if}
      <output aria-live="polite" title={notice || recoveryWarning}>{notice || recoveryWarning}</output>
      {#if activeJob && (!copilot || connections)}
        {@render cancelHidden()}
      {/if}
      {#if wordCount !== null}<span>{wordCount} {wordCount === 1 ? 'word' : 'words'}</span>{/if}
      {#if !activeResult}<span>{doc.kind === 'md' ? 'Markdown' : doc.kind.toUpperCase()}</span>{/if}
      <span class="save-state" aria-live="polite">{activeResult ? 'Temporary result' : saving.has(doc.id) ? 'Saving…' : recoveryPaused.has(doc.id) && doc.status === 'Unsaved' ? 'Recovery paused' : doc.status}</span>
    </footer>
  {:else if activeJob}
    <div style="position:absolute;right:12px;bottom:8px;z-index:5">{@render cancelHidden()}</div>
  {/if}
</div>
{#snippet cancelHidden()}
  <button aria-label="Cancel assistant request" class="cancel-hidden" onclick={()=>copilotSession.cancel(doc)}>
    <span aria-live="polite">Working…</span> Cancel
  </button>
{/snippet}
<Services {docs} {doc} {scope} onReview={review} onDraft={draft}/>
{#if surface}
  <div class="dialog-backdrop">
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" use:focusDialog>
      <div class="dialog-heading"><h2 id="dialog-title">{({'ai-settings':'AI Settings','google-import':'Import from Google Drive','connected-import':'Import from database','agent-export':'Review agent export',import:/\.(db|sqlite|sqlite3|parquet)$/i.test(imports[0]??'')?'Import data':'Original protected',publish:publishKind === 'print' ? 'Print' : 'Export','insert-snapshot':'Insert snapshot','period-report':'Publish period summary','format-error':'Check the file format',properties:'Edit properties','compare-tabs':'Compare open files','new-folder':'New folder','folder-search':'Search folder',image:'Insert image',link:'Insert link',embed:'Embed',shortcuts:'Keyboard shortcuts',palette:'Find a file or command',close:'Save changes?',conflict:'File changed on disk',missing:'File is missing',encoding:'Save a converted copy',review:'Review changes',compare:'Compare with disk',recent:'Open Recent',notes:'Quick notes',history:'Version history','file-commands':leaf(targetPath),'vault-choices':'Multiple link matches','vault-image':vaultImageName} as Record<string,string>)[surface] ?? surface.replaceAll('-', ' ')}</h2><button aria-label="Close dialog" disabled={fileBusy || applyingReview || savingAI} onclick={() => surface = ''}><X size={18}/></button></div>
      {#if surface==='ai-settings'}
        <AISettings bind:saving={savingAI} saved={updateConnection} cancel={()=>surface=''}/>
      {:else if surface==='connected-import'||surface==='google-import'}
        {#key surface}<ConnectedImport google={surface==='google-import'} onDone={nextImport} onClose={()=>surface=''}/>{/key}
      {:else if surface === 'import' && imports.length}
        {#key imports[0]}
          {#if /\.(db|sqlite|sqlite3|parquet)$/i.test(imports[0])}
            <SourceImport file={imports[0]} remaining={imports.length} onDone={nextImport} onClose={()=>surface=''}/>
          {:else}
            <Intake file={imports[0]} remaining={imports.length} onDone={nextImport} onClose={()=>surface=''}/>
          {/if}
        {/key}
      {:else if surface==='agent-export' && handoff}
        <p>Only the shared excerpt is included. Local images are excluded. You choose whether and where to export.</p>
        <Publish agent={handoff.request} doc={handoff.source} initialKind={handoff.request.format} onClose={()=>surface=''} onNotice={message=>notice=message}/>
      {:else if surface === 'publish'}
        <Publish {doc} initialKind={publishKind} onClose={() => surface = ''} onNotice={message => notice = message}/>
      {:else if surface === 'period-report' && periodRequest}
        {@const values=periodRequest.values}
        {@const previous=periodRequest.previous}
        {@const eligible=reportChoices.filter(tab=>tab.path && tab.token && !dirty(tab))}
        {@const selectedReport=eligible.find(tab=>tab.id===reportId)}
        <p>{values.period} · sum · {displayAmount(values.unit,values.amount)} · {values.count} of {values.totalCount} records · full table</p>
        {#if previous}<p>Previous summary · {displayAmount(previous.unit,previous.amount)} · {previous.count} of {previous.totalCount} records · Change {values.amount>=previous.amount?'+':''}{displayAmount(values.unit,values.amount-previous.amount)}</p>{/if}
        <label>Markdown report
          <select class='period-report-choice' bind:value={reportId} disabled={fileBusy} onchange={()=>keepReportReceipt=false}>
            <option value="">Choose report</option>
            {#each eligible as tab}
              <option value={tab.id}>{tab.path}</option>
            {/each}
          </select>
        </label>
        {#if selectedReport}<p class="period-report-path">{selectedReport.path}</p>{:else if !eligible.length}<p>Open a saved editable Markdown report and save any outstanding changes before choosing it here.</p>{/if}
        <label class="period-report-consent"><input type="checkbox" bind:checked={keepReportReceipt} disabled={fileBusy}/> Keep a private receipt for this period in this profile.</label>
        <p>The receipt permits a later reviewed update of a matching summary. No destination is saved.</p>
        {#if fileError}<p role="alert">{fileError}</p>{/if}
        <div class="dialog-actions">
          <button disabled={fileBusy} onclick={()=>surface=''}>Cancel</button>
          <button class="primary" disabled={fileBusy || !selectedReport || !keepReportReceipt} onclick={preparePeriodReport}>{previous?'Review update':'Review insertion'}</button>
        </div>
      {:else if surface === 'insert-snapshot' && snapshotRequest}
        <p>{snapshotRequest.caption}</p>
        <label>Destination report
          <select bind:value={reportId} disabled={fileBusy}>
            <option value="">New Markdown report</option>
            {#each reportChoices as tab}
              <option value={tab.id} disabled={!!snapshotRequest.png && !tab.path}>{tab.path ?? tab.name}</option>
            {/each}
          </select>
        </label>
        {#if snapshotRequest.png}
          <p>{!reportId ? 'Choose a new file to create a blank report. ' : ''}An approved image copy stays on disk even if you decline the insertion.</p>
          <img src={snapshotRequest.png} alt="Chart snapshot" style="max-width:100%;max-height:30vh"/>
        {/if}
        {#if fileError}<p role="alert">{fileError}</p>{/if}
        <div class="dialog-actions">
          <button disabled={fileBusy} onclick={() => surface = ''}>Cancel</button>
          <button class="primary" disabled={fileBusy} onclick={prepareSnapshot}>Review insertion</button>
        </div>
      {:else if surface === 'format-error'}
        <p role="alert">{formatError}</p>
        <p>This destination was left unchanged.</p>
        <div class="dialog-actions"><button class="primary" onclick={() => surface = ''}>Back to document</button></div>
      {:else if surface === 'properties'}
        <PropertiesEditor text={doc.text} onReview={(text:string) => review({id:doc.id, revision:doc.revision, text, actor:'You', source:doc.name, reason:'Edit properties'})}/>
      {:else if surface === 'compare-tabs'}
        <CompareFiles {docs} {doc}/>
      {:else if surface === 'embed'}
        <input type="search" aria-label="Search vault embeds" placeholder="Search notes and images" bind:value={query}/>
        <div class="dialog-list embed-list" aria-label="Vault items">
          {#each (vault?.files ?? []).filter(file => file.path !== doc.path && file.relative.toLowerCase().includes(query.trim().toLowerCase())) as file (file.path)}
            <button onclick={() => void insertEmbed(file)}>{file.relative}</button>
          {:else}<p>No matching notes or images.</p>{/each}
        </div>
      {:else if surface === 'vault-choices'}
        <p>Choose which note or attachment to open.</p>
        <div class="dialog-list">{#each vaultChoices as file}<button onclick={() => void openVaultFile(file, vaultFragment).catch(report)}>{file.relative}</button>{/each}</div>
      {:else if surface === 'vault-image'}
        <img src={vaultImage} alt={vaultImageName} style="max-width:100%;height:auto"/>
      {:else if surface === 'shortcuts'}
        <input type="search" aria-label="Search shortcuts" placeholder="Find a command or key" bind:value={query}/>
        <div class="shortcut-list">
          {#each Object.entries(menus) as [category, items]}
            {@const matching = items.filter(([id,label]) => shortcutLabel(id,mac) && (category+' '+label+' '+shortcutLabel(id,mac)).toLowerCase().includes(query.trim().toLowerCase()))}
            {#if matching.length}
              <h3>{category}</h3>
              {#each matching as [id,label]}<div><span>{label}</span><kbd>{shortcutLabel(id,mac)}</kbd></div>{/each}
            {/if}
          {/each}
        </div>
      {:else if surface === 'palette'}
        <input aria-label="Search files and commands" placeholder="Search files and commands" bind:value={query}/>
        <div class="dialog-list">
          {#each docs.filter(item => tabName(item).toLowerCase().includes(query.toLowerCase())) as item}<button onclick={() => { select(item.id); surface = ''; }}>{tabName(item)}</button>{/each}
          {#if vault}
            {#each vault.files.filter(file => file.kind === 'note' && !docs.some(item => item.path === file.path) && [file.relative, ...file.aliases].some(value => value.toLowerCase().includes(query.toLowerCase()))).slice(0,30) as file (file.path)}
              <button onclick={() => void openVaultFile(file).catch(report)}>{file.relative}</button>
            {/each}
          {:else}
            {#each visibleEntries.filter(entry => entry.name.toLowerCase().includes(query.toLowerCase())).slice(0,30) as entry}<button onclick={() => { surface = ''; openEntry(entry); }}>{entry.name}</button>{/each}
          {/if}
          {#each Object.values(menus).flat().filter(([,label]) => label.toLowerCase().includes(query.toLowerCase())) as [id,label]}<button onclick={() => { surface = ''; void run(id); }}>{label}</button>{/each}
        </div>
      {:else if surface === 'recent'}
        <div class="dialog-list">{#each recent as path}<button title={path} onclick={() => { surface = ''; void openFiles([path]).catch(report); }}>{path}</button>{:else}<p>No recent files</p>{/each}</div>
      {:else if surface === 'close'}
        <p>Save changes to {docs.find(item => item.id === targetId)?.name} before closing?</p>
        {#if closeError}<p role="alert">{closeError}</p>{/if}
        <div class="dialog-actions"><button disabled={fileBusy} onclick={() => surface = ''}>Cancel</button><button disabled={fileBusy || saving.has(targetId)} onclick={() => void discardTab(targetId)}>Discard</button><button disabled={fileBusy} class="primary" onclick={async () => { const id = targetId; if (await saveOne(id)) { surface = ''; closeTab(id); } }}>Save</button></div>
      {:else if surface === 'conflict' || surface === 'missing' || surface === 'encoding'}
        <p>{notice}</p><div class="dialog-actions">
          <button onclick={() => surface = ''}>Keep draft</button>
          {#if surface === 'conflict'}<button onclick={() => compareDisk(targetId).catch(report)}>Compare</button><button onclick={() => compareDisk(targetId, true).catch(report)}>Reload</button>{:else if surface === 'missing'}<button onclick={() => locateMissing(targetId).catch(report)}>Locate</button>{/if}
          <button class="primary" onclick={async () => { if (await saveOne(targetId, surface === 'missing' ? 'save-as' : 'save-copy', surface === 'encoding' ? 'utf8' : undefined)) surface = ''; }}>{surface === 'missing' ? 'Save As…' : 'Save a Copy…'}</button>
        </div>
      {:else if surface === 'review' && proposal}
        <p>{proposal.actor} · {proposal.source} · {proposal.reason}</p>
        {@const reviewTarget=docs.find(item=>item.id===proposal?.id)}
        {#if proposal.actor==='Local snapshot' && ['Insert static period report','Update static period report'].includes(proposal.reason)}
          <p class="period-report-path">Target: {reviewTarget?.path ?? 'Closed document'}</p>
        {:else}<p>Target: {reviewTarget?.name ?? 'Closed document'}</p>{/if}
        <div class="comparison"><div><h3>Before</h3><pre>{docs.find(item => item.id === proposal?.id)?.text}</pre></div><div><h3>After</h3><pre>{proposal.text}</pre></div></div>
        {#if reviewError}<p role="alert">{reviewError}</p>{/if}
        <div class="dialog-actions">
          <button disabled={applyingReview} onclick={() => { declineReview(); surface = ''; }}>Keep original</button>
          <button class="primary" disabled={applyingReview} onclick={applyReview}>{applyingReview ? 'Applying…' : 'Apply'}</button>
        </div>
      {:else if surface === 'compare'}
        <div class="comparison"><div><h3>Current draft</h3><pre>{docs.find(item => item.id === targetId)?.text}</pre></div><div><h3>On disk</h3><pre>{inputValue}</pre></div></div>
        <div class="dialog-actions"><button onclick={() => surface = ''}>Keep draft</button><button class="primary" onclick={() => compareDisk(targetId, true).catch(report)}>Reload from disk</button></div>
      {:else if surface === 'history'}
        <div class="dialog-list">{#each [...(checkpoints[doc.id] ?? [])].reverse() as item}<button onclick={() => review({ id: doc.id, revision: doc.revision, text: item.text, actor: 'You', source: doc.name, reason: 'Restore revision ' + item.revision })}>{item.label} · Revision {item.revision}</button>{:else}<p>No checkpoints</p>{/each}</div>
        <div class="dialog-actions"><button class="primary" onclick={() => { surface = ''; void run('checkpoint'); }}>Create Checkpoint</button></div>
      {:else if surface === 'notes'}
        <textarea aria-label="New note" placeholder="Write a note" bind:value={inputValue}></textarea>
        <div class="dialog-actions"><button class="primary" onclick={() => { addNote(inputValue); inputValue = ''; }}>Add note</button></div>
        <div class="dialog-list">{#each notes as note}<article><p>{note.text}</p><small>{note.source} · Revision {note.revision}</small><button onclick={() => review({ id: doc.id, revision: doc.revision, actor:'You', source: note.source, reason:'Insert note', text: doc.text + '\n\n' + note.text })}>Review insertion</button></article>{/each}</div>
      {:else if surface === 'file-commands'}
        <div class="dialog-list">{#each fileCommands as [id, label]}<button onclick={() => { surface = ''; void fileCommand(id, targetPath).catch(report); }}>{label}</button>{/each}</div>
      {:else if ['rename','move','duplicate','new-folder','trash'].includes(surface)}
        {#if surface === 'new-folder'}<p>Inside <strong>{destinationRoot}</strong></p>{/if}
        {#if surface === 'trash'}<p>Move {leaf(targetPath)} to the system Trash?</p>{:else}<input aria-label="Destination" disabled={fileBusy} oninput={()=>moveReview=null} placeholder={surface === 'rename' || surface === 'new-folder' ? 'Name' : 'Full destination path'} bind:value={inputValue}/>{/if}
        {#if moveReview}
          <p>Move <strong title={moveReview.source.path}>{moveReview.source.path.slice(moveReview.root.length+1)}</strong> to <strong title={moveReview.destination}>{moveReview.destination.slice(moveReview.root.length+1)}</strong></p>
          <p>This writes the following changes to disk. Close or save affected drafts first.</p>
          {#each moveReview.repairs as repair}
            <h3 title={repair.snapshot.path}>{repair.snapshot.path.slice(moveReview.root.length+1)}</h3>
            <pre style="white-space:pre-wrap;overflow-wrap:anywhere">{#each diffLines(repair.snapshot.text,repair.text) as part}{#if part.added}<ins>{part.value}</ins>{:else if part.removed}<del>{part.value}</del>{/if}{/each}</pre>
          {/each}
        {:else if linkedDestination && (surface === 'rename' || surface === 'move')}
          <p>Review the affected notes before moving this file.</p>
          <ul>{#each vaultBacklinks(vault!,targetPath) as hit}<li>{hit.file.relative} · line {hit.link.line} — {hit.link.context}</li>{/each}</ul>
        {/if}
        {#if fileError}<p role="alert">{fileError}</p>{/if}
        <div class="dialog-actions"><button disabled={fileBusy} onclick={() => surface = ''}>Cancel</button><button disabled={fileBusy} class="primary" onclick={() => confirmFile().catch(report)}>{surface === 'trash' ? 'Move to Trash' : moveReview ? (moveReview.repairs.length ? 'Move and update '+moveReview.repairs.length+(moveReview.repairs.length===1?' note':' notes') : 'Move file') : 'Continue'}</button></div>
      {:else}
        <form onsubmit={event => {
          event.preventDefault();
          const command = surface;
          if (command === 'image') { void insertImage(); return; }
          if (command === 'link') {
            inputValue = inputValue.trim().replaceAll(' ', '%20');
            if (!webLink(inputValue) && !localLink(inputValue, vaultApplies)) {
              insertError = 'Enter a web address or a relative document path.';
              return;
            }
          }
          surface = '';
          if (command === 'folder-search') {
            if (folder && !vault) void browse(folder, inputValue).then(() => toggle('navigation', true)).catch(report);
            else notice = 'Open a folder first';
          } else if (command === 'go-to-line') { setMode('Source'); void tick().then(() => editor?.command('goToLine', inputValue)); }
          else editor?.command(command, inputValue);
        }}>
          {#if surface === 'folder-search'}
            <p>{folder}</p>
            <label>Find text<input required bind:value={inputValue}/></label>
            <label><input type="checkbox" style="width:auto" bind:checked={regex}/> Regular expression</label>
            <label><input type="checkbox" style="width:auto" bind:checked={matchCase}/> Match case</label>
          {:else if surface === 'image'}
            <label>Local image path
              <input placeholder="images/Map.png" required bind:value={inputValue} disabled={imageBusy}/>
            </label>
            <label>Alt text<input bind:value={imageAlt} disabled={imageBusy} placeholder="Describe this image"/></label>
            <p>Use a path relative to the saved document’s folder. PNG, JPEG, GIF and WebP are supported.</p>
            {#if insertError}<p class="insert-error" role="alert">{insertError}</p>{/if}
          {:else}
            {#if surface === 'link'}
              <label>Link address<input placeholder="https://…" required bind:value={inputValue}/></label>
              {#if insertError}<p class="insert-error" role="alert">{insertError}</p>{/if}
            {:else}
              <input aria-label={surface} bind:value={inputValue}/>
            {/if}
          {/if}
          <div class="dialog-actions">
            {#if surface === 'image'}<button type="button" disabled={imageBusy} onclick={() => void chooseImage()}>Browse…</button>{/if}
            <button class="primary" type="submit" disabled={surface === 'image' && imageBusy}>Continue</button>
          </div>
        </form>
      {/if}
    </div>
  </div>
{/if}

<style>
  .recovery-paused{display:flex;flex-wrap:wrap;align-items:center;gap:8px;flex:none;padding:8px 12px;background:#fff4e4;color:#774114;border-bottom:1px solid #e8c99c}
  .recovery-paused div{flex:1;min-width:130px;overflow-wrap:anywhere}
  .recovery-paused span{display:block}
  .recovery-paused button{padding:6px 10px;border:1px solid #d6af80;background:#fffaf3;font-weight:600}
  .recovery-paused button:hover{background:#fae8cf}
  .period-report-choice{width:100%;max-width:100%;min-width:0}
  .period-report-path{overflow-wrap:anywhere}
  .period-report-consent{display:flex;align-items:center;gap:6px}
  .period-report-consent input{width:auto;flex:none}
  .cancel-hidden{flex:none;padding:3px 8px;background:var(--light-teal);color:#145449;font-weight:600}
  .cancel-hidden:hover{background:#d5e8e5}
  @media(max-width:640px){
    .status-bar:has(.cancel-hidden) > span:not(.save-state){display:none}
    .status-bar:has(.cancel-hidden){padding-inline:6px;gap:5px}
  }
</style>
