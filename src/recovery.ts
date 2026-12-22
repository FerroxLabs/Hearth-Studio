import { dirty, makeDocument, type AgentApproval, type Checkpoint, type Doc, type Native, type Session } from './shell-types';

type Staged = Doc & { pendingApply?: { id: string; text: string } };
type Committed = Checkpoint & { applyId?: string };
type Change = Pick<Doc, 'revision' | 'path' | 'token' | 'linkIdentity' | 'encoding' | 'savedRevision'> & {
  sequence: number; at: number;
};
type Attempt = { result: Promise<boolean>; overdue: () => void };
type DraftState = {
  item: Doc;
  changes: Change[];
  sequence: number;
  paused: boolean;
  batch?: ReturnType<typeof setTimeout>;
  deadline?: ReturnType<typeof setTimeout>;
  attempt?: Attempt;
  reviewing: boolean;
  reviewPending: boolean;
};
const batchMs = 1200;
const deadlineMs = 4500;

function acknowledgedDraft(entry: Staged, session: Partial<Session> | null): Doc[] {
  if (!entry.pendingApply) return [entry];
  const { pendingApply, ...before } = entry;
  const confirmed = typeof pendingApply.id === 'string' && !!pendingApply.id && typeof pendingApply.text === 'string' && session?.checkpoints?.[before.id]?.some((checkpoint: Committed) =>
    checkpoint.applyId === pendingApply.id && checkpoint.revision === before.revision && checkpoint.text === before.text);
  if (!confirmed) return dirty(before) ? [before] : [];
  return [{ ...before, text: pendingApply.text, revision: before.revision + 1, status: 'Unsaved' }];
}

export function createRecovery(
  native: Pick<Native, 'journal' | 'sessionSave'> | undefined,
  current: () => Session,
  enabled: () => boolean,
  vaultDocuments: ReadonlySet<string>,
  capture: <T>(value: T) => T,
  report: (error: unknown) => void,
  pauseChanged?: (item: Doc, paused: boolean) => void,
  recoveryError?: (item: Doc, error: unknown) => void,
) {
  const drafts = new Map<string, DraftState>();
  const recoveryWrites = new Map<string, Promise<void>>();
  let sessionWrite = Promise.resolve();

  let applying = false;
  let deferred = false;

  function metadataSnapshot() {
    const { docs, activeId, folder, preferences, notes, checkpoints } = current();
    const metadata = docs.filter(item => !vaultDocuments.has(item.id)).map(item => ({
      ...item, status: item.status === 'Recovery paused' ? 'Unsaved' : item.status, text: '', saved: '', undo: [], redo: [],
    }));
    return capture({ docs: metadata, activeId, folder, preferences, notes, checkpoints }) as Session;
  }

  function persist() {
    if (!enabled() || !native) return;
    if (applying) { deferred = true; return; }
    const session = metadataSnapshot();
    sessionWrite = sessionWrite.catch(() => {}).then(() => native.sessionSave(session)).catch(report);
  }

  const find = (id: string) => current().docs.find(tab => tab.id === id);
  const live = (state: DraftState) => drafts.get(state.item.id) === state && find(state.item.id) === state.item;

  function setPaused(state: DraftState, paused: boolean) {
    if (state.paused === paused) return;
    state.paused = paused;
    if (paused) {
      // Once displayed, keep the warning until the current draft is covered.
      // No earlier timestamps need to be retained while it is displayed.
      state.changes = state.changes.slice(-1);
      clearTimeout(state.deadline);
      state.deadline = undefined;
      state.attempt?.overdue();
    }
    if (pauseChanged) pauseChanged(state.item, paused);
    else if (paused) state.item.status = 'Recovery paused';
    else if (state.item.status === 'Recovery paused') state.item.status = dirty(state.item) ? 'Unsaved' : 'Saved';
  }

  function cancelRecovery(id: string) {
    const state = drafts.get(id);
    if (!state) return;
    clearTimeout(state.batch);
    state.batch = undefined;
  }

  function forgetRecovery(id: string) {
    const state = drafts.get(id);
    if (!state) return;
    cancelRecovery(id);
    clearTimeout(state.deadline);
    state.attempt?.overdue();
    setPaused(state, false);
    drafts.delete(id);
  }

  function stateFor(item: Doc) {
    const existing = drafts.get(item.id);
    if (existing?.item === item) return existing;
    if (existing) forgetRecovery(item.id);
    const state: DraftState = { item, changes: [], sequence: 0, paused: false, reviewing: false, reviewPending: false };
    drafts.set(item.id, state);
    return state;
  }

  function watchDeadline(state: DraftState) {
    clearTimeout(state.deadline);
    state.deadline = undefined;
    if (state.paused || !state.changes.length) return;
    state.deadline = setTimeout(() => {
      state.deadline = undefined;
      if (live(state) && dirty(state.item) && state.changes.length) setPaused(state, true);
    }, Math.max(0, state.changes[0].at + deadlineMs - performance.now()));
  }

  // Record only small revision/timing information. Full draft snapshots are
  // captured once the serialized journal lane can actually start a write.
  function observeChange(state: DraftState) {
    if (!dirty(state.item)) return;
    const { revision, path, token, linkIdentity, encoding, savedRevision } = state.item;
    const last = state.changes.at(-1);
    if (last && last.revision === revision && last.path === path && last.token === token &&
      last.linkIdentity === linkIdentity && last.encoding === encoding && last.savedRevision === savedRevision) return;
    const change = { revision, path, token, linkIdentity, encoding, savedRevision, sequence: ++state.sequence, at: performance.now() };
    if (state.paused) state.changes = [change];
    else state.changes.push(change);
    if (!state.deadline && !state.paused) watchDeadline(state);
  }

  function cover(state: DraftState, covered: (change: Change) => boolean) {
    state.changes = state.changes.filter(change => !covered(change));
    if (!state.changes.length) {
      cancelRecovery(state.item.id);
      setPaused(state, false);
    }
    watchDeadline(state);
  }

  function creditSave(id: string, revision: number) {
    const state = drafts.get(id);
    if (!state || !live(state)) return;
    // Account for an edit made before a slower ordinary save finished.
    if (!dirty(state.item)) revision = Math.max(revision, state.item.revision);
    if (dirty(state.item) && state.item.revision > revision) observeChange(state);
    cover(state, change => change.revision <= revision);
    // A save or clean Undo may supersede the in-flight journal, but the
    // serialized removal still has to wait for that IPC. Cancel any waiting
    // quit flush promptly rather than letting it authorize a late close.
    if (!state.changes.length) state.attempt?.overdue();
  }

  function scheduleRecovery(state: DraftState, delay = batchMs) {
    if (!state.changes.length || state.attempt || state.reviewing || state.batch !== undefined) return;
    state.batch = setTimeout(() => {
      state.batch = undefined;
      if (live(state)) void recover(state.item.id);
    }, delay);
  }

  function enqueueRecovery(item: Doc) {
    const currentItem = find(item.id);
    if (!native || !currentItem || !dirty(currentItem)) return;
    const state = stateFor(currentItem);
    observeChange(state);
    scheduleRecovery(state);
  }

  function queueRecoveryOperation(id: string, operation: () => Promise<void>) {
    const promise = (recoveryWrites.get(id) ?? Promise.resolve()).catch(() => {}).then(operation);
    recoveryWrites.set(id, promise);
    const settled = () => { if (recoveryWrites.get(id) === promise) recoveryWrites.delete(id); };
    void promise.then(settled, settled);
    return promise;
  }

  async function recover(id: string): Promise<boolean> {
    const item = find(id);
    if (!item || !dirty(item)) return true;
    if (!native) return false;
    const state = stateFor(item);
    observeChange(state);
    cancelRecovery(id);
    if (state.reviewing) return false;
    if (state.attempt) return state.paused ? false : state.attempt.result;

    let overdue!: () => void;
    const deadline = new Promise<boolean>(resolve => { overdue = () => resolve(false); });
    let failed = false;
    const draft = () => ({
      ...item, status: item.status === 'Recovery paused' ? 'Unsaved' : item.status, undo: [], redo: [],
    });
    const immediate = recoveryWrites.has(id) ? undefined : { through: state.sequence, draft: draft() };
    const write = queueRecoveryOperation(id, async () => {
      if (!live(state) || !dirty(item) || !state.changes.length) return;
      observeChange(state);
      const through = immediate?.through ?? state.sequence;
      try {
        const snapshot = capture(immediate?.draft ?? draft());
        const acknowledgement = await native.journal(snapshot);
        if (acknowledgement.id !== id || acknowledgement.revision < snapshot.revision) throw new Error('Recovery acknowledgement did not match this draft.');
        if (!live(state)) return;
        if (state.changes.length) observeChange(state);
        // Credit the snapshot we submitted. A late reply cannot protect
        // edits or metadata changes made while IPC was outstanding.
        cover(state, change => change.sequence <= through);
      } catch (error) {
        if (!live(state) || (!state.paused && !state.changes.some(change => change.sequence <= through))) return;
        failed = true;
        if (state.changes.length) {
          setPaused(state, true);
          if (recoveryError) recoveryError(item, error);
          else report(error);
        }
      }
    });
    const result = write.then(() => {
      if (!live(state)) return false;
      state.attempt = undefined;
      if (state.changes.length && dirty(item)) {
        // The edit might already have waited the full batching interval
        // behind a stalled write. Rejections keep the normal retry cadence.
        scheduleRecovery(state, failed ? batchMs : Math.max(0, state.changes[0].at + batchMs - performance.now()));
        return false;
      }
      return true;
    });
    state.attempt = { result: Promise.race([result, deadline]), overdue };
    return state.paused ? false : state.attempt.result;
  }

  async function waitForRecovery(id: string): Promise<boolean> {
    const state = drafts.get(id);
    if (!state || !live(state)) return !recoveryWrites.has(id);
    if (state.reviewPending) return false;
    if (!state.attempt) return !recoveryWrites.has(id);
    return state.paused ? false : state.attempt.result;
  }

  // Stage the proposed text separately from the durable original. Only the
  // matching atomic session checkpoint commits it. Interruption before that
  // boundary leaves the previous draft authoritative, including on retry.
  async function commitReview(item: Doc, text: string, label: string, valid: () => boolean, proof?: AgentApproval, verifyFiles?:()=>Promise<void>) {
    if (!enabled() || !native || applying) throw new Error('Recovery unavailable. Unlock storage and retry.');
    let aborted = false;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const protectionError = 'Recovery could not protect this change. Retry when storage is available.';
    const requireCurrent = () => {
      if (aborted) throw new Error(protectionError);
      if (!enabled() || find(item.id) !== item || !valid()) throw new Error('The document or permission changed. Create a new proposal.');
    };
    requireCurrent();
    const id = item.id;
    const state = stateFor(item);
    if (state.reviewPending) throw new Error(protectionError);
    observeChange(state);
    applying = true;
    state.reviewing = true;
    cancelRecovery(id);
    try {
      if (!await waitForRecovery(id)) throw new Error(protectionError);
      requireCurrent();
      observeChange(state);
      const through = state.sequence;
      const applyId = crypto.randomUUID();
      const checkpoint: Committed = { revision: item.revision, text: item.text, label, applyId };
      const staged: Staged = capture({
        ...item, status: item.status === 'Recovery paused' ? 'Unsaved' : item.status,
        undo: [], redo: [], pendingApply: { id: applyId, text },
      });
      const until = state.paused ? deadlineMs : Math.max(0, (state.changes[0]?.at ?? performance.now()) + deadlineMs - performance.now());
      const deadline = new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => {
          aborted = true;
          reject(new Error(protectionError));
        }, until);
      });
      state.reviewPending = true;
      const operation = queueRecoveryOperation(id, async () => {
        await sessionWrite;
        requireCurrent();
        const ack = await native.journal(staged);
        if (ack.id !== id || ack.revision !== staged.revision) throw new Error('Recovery acknowledgement did not match this draft.');
        requireCurrent();
        if (live(state)) cover(state, change => change.sequence <= through);
        const session = metadataSnapshot();
        const entries = [...(session.checkpoints[id] ?? []), checkpoint];
        session.checkpoints[id] = entries;
        requireCurrent();
        if (verifyFiles) {
          await verifyFiles();
          requireCurrent();
        }
        // Up to the checkpoint write, a bounded foreground abort prevents
        // any late acknowledgement from applying an abandoned proposal.
        // After entering the atomic commit, await its actual result.
        clearTimeout(timeout);
        // Revoke and Apply are ordered at the database write for agent requests.
        await native.sessionSave(session, proof && capture(proof));
        if (!proof && !valid()) {
          // A grant may have been revoked during the IPC. Withdraw the
          // checkpoint before unblocking the old draft and suppress Apply.
          await native.sessionSave(metadataSnapshot());
          throw new Error('The document or permission changed. Create a new proposal.');
        }
        current().checkpoints[id] = entries;
      });
      const settled = () => { state.reviewPending = false; };
      void operation.then(settled, settled);
      await Promise.race([operation, deadline]);
    } catch (error) {
      if (live(state) && dirty(item)) enqueueRecovery(item);
      throw error;
    } finally {
      clearTimeout(timeout);
      state.reviewing = false;
      if (live(state)) scheduleRecovery(state);
      applying = false;
      if (deferred) { deferred = false; persist(); }
    }
  }

  return { commitReview, persist, enqueueRecovery, queueRecoveryOperation, recover, waitForRecovery, cancelRecovery, creditSave, forgetRecovery, flushSession: () => sessionWrite };
}

export async function restoreSession(
  native: Pick<Native, 'sessionLoad' | 'read' | 'journal'> & {
    journalLoad(report: true, options?: { intendedHashes: true }): Promise<Doc[] | {drafts: Doc[]; skipped: string[]; intendedHashes?: Record<string,string>}>;
  },
  missingPlaceholders: Map<string, number>,
  report: (error: unknown) => void,
) {
  let sessionWritable = false;
  const [metadataResult, journalResult] = await Promise.allSettled([native.sessionLoad(), native.journalLoad(true, { intendedHashes: true })]);
  const warnings: string[] = [];
  const session = metadataResult.status === 'fulfilled' ? metadataResult.value : null;
  if (metadataResult.status === 'rejected') warnings.push('Session metadata could not be loaded and was preserved.');
  else sessionWritable = true;
  // Never bind a tab to an ambiguous journal ID. Normal tab close or
  // autosave would otherwise remove the only surviving staged transaction.
  const held = new Set<string>();
  const reply = journalResult.status === 'fulfilled' ? journalResult.value : null;
  // Older preload bridges returned a bare list, even for a diagnostic request.
  const reportData = Array.isArray(reply) ? {drafts:reply,skipped:[],intendedHashes:undefined} : reply;
  if (!Array.isArray(reportData?.drafts) || !Array.isArray(reportData?.skipped)) {
    return {sessionWritable:false, recoveryWarning:'Recovery information unavailable. Reopen Hearth before editing these files. Previous recovery data was preserved.',
      restored:[], session:null};
  }
  const journals = reportData.drafts.flatMap((entry: Staged) => {
    if (entry.pendingApply) {
      const history = session?.checkpoints?.[entry.id];
      const readable = history === undefined || (Array.isArray(history) && history.every(checkpoint =>
        checkpoint && typeof checkpoint.text === 'string' && Number.isSafeInteger(checkpoint.revision)));
      if (!session || !readable) {
        held.add(entry.id);
        return [];
      }
    }
    return acknowledgedDraft(entry, session);
  });
  if (held.size) {
    sessionWritable = false;
    warnings.push('Apply status could not be verified. ' + held.size + ' pending journal(s) preserved. Unlock or restore session metadata and restart.');
  }
  if (reportData.skipped.length) {
    const count = reportData.skipped.length;
    warnings.push(count + (count === 1 ? ' recovery draft could not be read and was preserved.' : ' recovery drafts could not be read and were preserved.'));
  }
  const recoveryWarning = warnings.join(' ');
  const restored: Doc[] = [];
  const recoveredIds = new Set(journals.map(entry => entry.id));
  if (session) {
    for (const item of session.docs ?? []) {
      if (held.has(item.id)) continue;
      const recovered = recoveredIds.has(item.id);
      if (!item.path) { if (!recovered && item.status === 'New document') restored.push(item); continue; }
      try {
        const disk = await native.read(item.path, item.encoding);
        restored.push({ ...item, ...disk, saved: disk.text, status: 'Saved' });
      } catch {
        if (!recovered) {
          missingPlaceholders.set(item.id, item.revision);
          restored.push({ ...item, status: 'File missing' });
        }
      }
    }
  }
  for (const entry of journals) {
    const recovered = { ...makeDocument(), ...entry };
    const index = restored.findIndex(item => item.id === recovered.id);
    const item = restored[index];
    if (item && item.token === recovered.token) restored[index] = { ...recovered, status: 'Recovered' };
    else if (item && recovered.path && item.path === recovered.path && item.text === recovered.text && item.encoding === recovered.encoding &&
      item.token?.match(/:([0-9a-f]{64})$/)?.[1] === reportData.intendedHashes?.[entry.id] && typeof reportData.intendedHashes?.[entry.id] === 'string') {
      // The actual disk bytes are exactly the intended save bytes. Reconcile
      // the token without crediting an acknowledgement that never arrived.
      // Keep the recovery journal and its last acknowledged saved revision.
      restored[index] = { ...recovered, token: item.token, linkIdentity: item.linkIdentity, status: 'Recovered' };
    }
    else if (recovered.path) {
      if (item) item.id = crypto.randomUUID();
      const draft: Doc = { ...recovered, path: null, token: undefined, name: 'Recovered ' + recovered.name, status: 'Recovered' };
      restored.push(draft);
      try { await native.journal(draft); }
      catch (error) { report(error); }
    }
    else restored.push({ ...recovered, status: 'Recovered' });
  }
  return { sessionWritable, recoveryWarning, restored, session };
}
