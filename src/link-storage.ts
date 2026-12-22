import { MAX_PREVIOUS_ANCHORS, type LinkRecord } from './data/links'

interface Bridge {
  loadLinks(): Promise<string | null>
  storeLinks(text: string): Promise<void>
}

const legacyKey = 'hearth.studio.links.v1'

function validAnchor(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const anchor = value as Record<string, unknown>
  return typeof anchor.before === 'string' && typeof anchor.value === 'string' && !!anchor.value &&
    (anchor.after === undefined || typeof anchor.after === 'string')
}

function decode(text: string | null): LinkRecord[] {
  const records = text === null ? [] : JSON.parse(text)
  const ids = new Set<string>()
  if (!Array.isArray(records)) throw new Error()
  for (const entry of records) {
    if (!entry || typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) ||
        typeof entry.range?.column !== 'string' || typeof entry.previous !== 'string' || !entry.previous ||
        [entry.sourceIdentity,entry.targetIdentity].some(v=>v!==undefined && !/^[a-f0-9]{64}$/.test(v)) ||
        (entry.after!==undefined && typeof entry.after!=='string') ||
        typeof entry.before !== 'string' || typeof entry.sourcePath !== 'string' ||
        typeof entry.targetId !== 'string' || typeof entry.sourceId !== 'string' ||
        (entry.targetPath !== null && typeof entry.targetPath !== 'string') ||
        !Number.isFinite(entry.divisor) || entry.divisor <= 0 ||
        (entry.previousValues !== undefined && (!Array.isArray(entry.previousValues) ||
        entry.previousValues.some((v: unknown) => typeof v !== 'string' || !v))) ||
        (entry.previousAnchors !== undefined && (!Array.isArray(entry.previousAnchors) ||
        entry.previousAnchors.length > MAX_PREVIOUS_ANCHORS || !entry.previousAnchors.every(validAnchor)))) throw new Error()
    ids.add(entry.id)
  }
  return records
}

type Listener = (records: LinkRecord[] | null, failure: string) => void

// One queue per renderer, independent of Copilot mount/unmount. Apply each
// mutation against the most recently verified snapshot, never a view's copy.
export function createLinkStore(api: Bridge, legacy: Pick<Storage, 'getItem' | 'removeItem'>) {
  const listeners = new Set<Listener>()
  let queue = Promise.resolve()
  let records: LinkRecord[] | null = null
  let failure = ''
  let pending = 0

  async function write(text: string) {
    await api.storeLinks(text)
    if (await api.loadLinks() !== text) throw new Error()
  }

  async function read() {
    const current = await api.loadLinks()
    const prior = legacy.getItem(legacyKey)
    if (prior === null) return decode(current)
    const validated = decode(prior)
    // Interrupted migration may have left the same verified payload in both
    // stores. Preserve both and report failure if the two versions disagree.
    if (current !== null && current !== prior) throw new Error()
    if (current === null) await write(prior)
    if (legacy.getItem(legacyKey) !== prior) throw new Error()
    legacy.removeItem(legacyKey)
    return validated
  }

  function schedule(change?: (items: LinkRecord[]) => LinkRecord[]) {
    pending++
    queue = queue.then(async () => {
      try {
        if (!records) records = await read()
        if (change) {
          const next = change(records)
          if (next !== records) {
            const text = JSON.stringify(next)
            const validated = decode(text)
            await write(text)
            records = validated
          }
        }
        failure = ''
      } catch {
        records = null
        failure = 'Linked values unavailable. Unlock profile storage or check the saved link data before retrying.'
      }
      pending--
      for (const notify of listeners) notify(records, failure)
    })
    return queue
  }
  return {
    subscribe(listener: Listener) {
      listeners.add(listener)
      listener(records, failure)
      if (!records && !failure) void schedule()
      return () => { listeners.delete(listener) }
    },
    update: schedule,
    matches: (validate: (items: LinkRecord[]) => boolean) => pending === 0 && records !== null && validate(records),
  }
}

let shared: ReturnType<typeof createLinkStore> | undefined
export function linkStore() {
  return shared ??= createLinkStore((window as unknown as { hearth: Bridge }).hearth, {
    getItem: key => localStorage.getItem(key),
    removeItem: key => localStorage.removeItem(key),
  })
}

// Atomic saves replace the inode. Advance only links bound to the verified
// original at that path. A Save As or an unrelated replacement cannot inherit.
export function rebindRecords(items:LinkRecord[],id:string,path:string,identity:string,oldPath:string|null,oldIdentity?:string) {
  if(oldPath!==null && (oldPath!==path || !oldIdentity))return items
  let changed=false
  const next=items.map(record=>{
    if(oldPath && record.sourcePath===oldPath && record.sourceIdentity===oldIdentity){
      changed=true
      return {...record,sourceId:id,sourceIdentity:identity}
    }
    if(record.targetPath===oldPath && (oldPath ? record.targetIdentity===oldIdentity : record.targetId===id)){
      changed=true
      return {...record,targetPath:path,targetId:id,targetIdentity:identity}
    }
    return record
  })
  return changed?next:items
}

export async function rebindSavedLinks(item:import('./shell-types').Doc,oldPath:string|null,oldIdentity?:string){
  const {id,path,linkIdentity}=item
  if(!path || !linkIdentity || !/\.(md|markdown|csv|tsv)$/i.test(path))return
  await linkStore().update(items=>rebindRecords(items,id,path,linkIdentity,oldPath,oldIdentity))
}
