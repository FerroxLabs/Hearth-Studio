// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest'
import { makeDocument, type Native, type Session } from '../src/shell-types'
import { createRecovery, restoreSession } from '../src/recovery'

afterEach(() => vi.useRealTimers())

function setup(transient = false, scopedErrors = false) {
  const a = { ...makeDocument(), id:'a', text:'changes', revision:1, undo:['x'], redo:['y'] }
  const b = { ...a, id:'b', text:'other changes' }
  const session: Session = { docs:[a,b], activeId:b.id, folder:'A', preferences:{}, notes:[], checkpoints:{} }
  const excluded = new Set(['b'])
  let writable = true
  const report = vi.fn()
  const paused = vi.fn()
  const recoveryError = vi.fn()
  const capture = vi.fn(structuredClone)
  const journal = vi.fn<Native['journal']>(async ({id,revision}) => ({id,revision}))
  const sessionSave = vi.fn<Native['sessionSave']>(async () => {})
  const native = {journal, sessionSave}
  const api = createRecovery(native, () => session, () => writable, excluded, capture as typeof structuredClone, report,
    transient ? paused : undefined, scopedErrors ? recoveryError : undefined)
  return { ...api, a, b, session, report, journal, sessionSave, paused, recoveryError, capture, lock: () => writable = false }
}

test('metadata captures a snapshot, excludes vault tabs and content, and respects write inhibition', async () => {
  const f = setup()
  f.persist()
  f.a.name = 'changed.md'
  f.session.folder = 'B'
  f.persist()
  f.lock()
  f.persist()
  await f.flushSession()
  expect(f.sessionSave.mock.calls.map(([s])=>s.folder)).toEqual(['A','B'])
  expect(f.sessionSave.mock.calls[0][0].docs).toEqual([{...f.a,name:'Untitled.md',text:'',saved:'',undo:[],redo:[]}])
  expect(f.sessionSave.mock.calls[0][0].activeId).toBe('b')
})

test('continuous edits keep the first deadline and resolve the current inactive draft by ID', async () => {
  vi.useFakeTimers()
  const f = setup()
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(1100)
  f.a.text = 'newer'
  f.a.revision++
  f.enqueueRecovery(f.a)
  expect(f.journal).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(100)
  expect(f.journal).toHaveBeenCalledExactlyOnceWith({...f.a,undo:[],redo:[]})
  f.enqueueRecovery(f.b)
  f.cancelRecovery('b')
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.journal).toHaveBeenCalledOnce()
})

test('saves and removes serialize per ID while an independent tab proceeds', async () => {
  const f = setup()
  const gate = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(gate.promise)
  const pending = f.recover('a')
  const remove = vi.fn(async () => {})
  const done = f.queueRecoveryOperation('a', remove)
  f.a.revision++
  await f.recover('b')
  expect(f.journal.mock.calls.map(([d])=>[d.id,d.revision])).toEqual([['a',1],['b',1]])
  expect(remove).not.toHaveBeenCalled()
  gate.resolve({id:'a',revision:1})
  await Promise.all([pending,done])
  expect(remove).toHaveBeenCalledOnce()
})

test.each([{id:'wrong',revision:1},{id:'a',revision:0}])('retries stale acknowledgements and clears the warning on success', async ack => {
  vi.useFakeTimers()
  const f = setup()
  f.journal.mockResolvedValueOnce(ack)
  await f.recover('a')
  expect(f.a.status).toBe('Recovery paused')
  expect(f.report).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.journal).toHaveBeenCalledTimes(2)
  expect(f.a.status).toBe('Unsaved')
})

test('journal failure details are scoped to the affected document while metadata failures still report globally', async () => {
  vi.useFakeTimers()
  const f = setup(true, true)
  const journalError = Error('Journal write failed')
  f.journal.mockRejectedValueOnce(journalError)
  expect(await f.recover('a')).toBe(false)
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a,true)
  expect(f.recoveryError).toHaveBeenCalledExactlyOnceWith(f.a,journalError)
  expect(f.report).not.toHaveBeenCalled()
  expect(await f.recover('b')).toBe(true)
  expect(f.paused).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false]])
  expect(f.recoveryError).toHaveBeenCalledOnce()
  const sessionError = Error('Session write failed')
  f.sessionSave.mockRejectedValueOnce(sessionError)
  f.persist()
  await f.flushSession()
  expect(f.report).toHaveBeenCalledExactlyOnceWith(sessionError)
  expect(f.recoveryError).toHaveBeenCalledOnce()
})

test('missing and clean drafts are skipped', async () => {
  const f = setup()
  f.a.text = ''
  await f.recover('missing')
  await f.recover('a')
  expect(f.journal).not.toHaveBeenCalled()
})

test('the oldest uncovered edit drives a separate deadline while a write stalls', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const first = Promise.withResolvers<{id:string;revision:number}>()
  const second = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(first.promise)
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.journal).toHaveBeenCalledOnce()
  const waiting = f.recover('a')
  for (let i = 0; i < 3; i++) {
    f.a.text += 'x'
    f.a.revision++
    f.enqueueRecovery(f.a)
    await vi.advanceTimersByTimeAsync(1000)
  }
  await vi.advanceTimersByTimeAsync(299)
  expect(f.paused).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a, true)
  expect(await waiting).toBe(false)
  expect(await f.waitForRecovery('a')).toBe(false)
  f.a.text += 'y'
  f.a.revision++
  f.enqueueRecovery(f.a)
  expect(await f.recover('a')).toBe(false)
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.journal).toHaveBeenCalledOnce()
  expect(f.capture).toHaveBeenCalledOnce()
  // Another document has an independent write lane and warning.
  expect(await f.recover('b')).toBe(true)
  expect(f.journal.mock.calls.map(([d])=>d.id)).toEqual(['a','b'])
  expect(f.paused).toHaveBeenCalledOnce()
  f.journal.mockReturnValueOnce(second.promise)
  first.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(10)
  expect(f.journal.mock.calls.map(([d])=>[d.id,d.revision])).toEqual([['a',1],['b',1],['a',f.a.revision]])
  expect(f.paused).toHaveBeenCalledOnce()
  second.resolve({id:'a',revision:f.a.revision})
  await vi.advanceTimersByTimeAsync(1)
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false]])
  expect(await f.waitForRecovery('a')).toBe(true)
  expect(f.a.status).toBe('New document')
  await vi.advanceTimersByTimeAsync(5000)
  expect(f.paused).toHaveBeenCalledTimes(2)
})

test('a timely earlier acknowledgement moves the watchdog to the first subsequent edit', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const first = Promise.withResolvers<{id:string;revision:number}>()
  const second = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(1500)
  f.a.revision++
  f.a.text += ' newer'
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(2000)
  f.a.revision++
  f.a.text += ' latest'
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(900)
  first.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(1599)
  expect(f.journal).toHaveBeenCalledTimes(2)
  expect(f.paused).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a,true)
  second.resolve({id:'a',revision:3})
  await vi.advanceTimersByTimeAsync(1)
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false]])
})

test('ordinary save or clean Undo credits current text without waiting for old IPC', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const held = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(held.promise)
  const waiting = f.recover('a')
  await vi.advanceTimersByTimeAsync(100)
  f.a.saved = f.a.text
  f.a.status = 'Saved'
  f.creditSave('a',f.a.revision)
  expect(await waiting).toBe(false)
  const removal = vi.fn(async()=>{})
  const removed = f.queueRecoveryOperation('a',removal)
  f.a.text += ' after saving'
  f.a.revision++
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(1200)
  expect(removal).not.toHaveBeenCalled()
  held.reject(Error('old attempt failed'))
  await removed
  await vi.advanceTimersByTimeAsync(10)
  expect(f.paused).not.toHaveBeenCalled()
  expect(f.report).not.toHaveBeenCalled()
  expect(f.journal.mock.calls.map(([d])=>d.revision)).toEqual([1,2])
  await vi.advanceTimersByTimeAsync(5000)
  expect(f.paused).not.toHaveBeenCalled()
})

test('partial save leaves a degraded warning until the complete current revision is covered', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const held = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(held.promise)
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(1200)
  const savedText = f.a.text
  f.a.text += ' newer'
  f.a.revision++
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(3300)
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a,true)
  f.a.saved = savedText
  f.a.savedRevision = 1
  f.creditSave('a',1)
  expect(f.paused).toHaveBeenCalledOnce()
  f.a.text = savedText
  f.a.revision++
  f.creditSave('a',f.a.revision)
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false]])
  held.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(6000)
  expect(f.paused).toHaveBeenCalledTimes(2)
  expect(f.journal).toHaveBeenCalledOnce()
})

test('save credit covers newer revisions when the live text is already clean', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const held = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(held.promise)
  f.enqueueRecovery(f.a)
  const savedText = f.a.text
  await vi.advanceTimersByTimeAsync(1200)
  f.a.text += ' changed'
  f.a.revision++
  f.enqueueRecovery(f.a)
  f.a.text = savedText
  f.a.revision++
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(3300)
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a,true)
  f.a.saved = savedText
  f.a.savedRevision = 1
  f.a.status = 'Saved'
  f.creditSave('a',1)
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false]])
  held.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(5000)
  expect(f.journal).toHaveBeenCalledOnce()
  expect(f.paused).toHaveBeenCalledTimes(2)
})

test('late acknowledgement from a closed tab cannot clear the new lifetime with the same ID', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const first = Promise.withResolvers<{id:string;revision:number}>()
  const second = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(4500)
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a,true)
  f.forgetRecovery('a')
  const reopened = {...makeDocument(),id:'a',revision:1,text:'new lifetime'}
  f.session.docs[0] = reopened
  f.enqueueRecovery(reopened)
  await vi.advanceTimersByTimeAsync(4500)
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false],[reopened,true]])
  expect(f.journal).toHaveBeenCalledOnce()
  first.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(1)
  expect(f.journal).toHaveBeenCalledTimes(2)
  expect(f.paused).toHaveBeenCalledTimes(3)
  second.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(1)
  expect(f.paused.mock.calls.at(-1)).toEqual([reopened,false])
})

test('an Apply waiting on an overdue ordinary journal fails without a late stage', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const old = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(old.promise)
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(1200)
  f.a.text += ' newer'
  f.a.revision++
  f.enqueueRecovery(f.a)
  const rejected = expect(f.commitReview(f.a,'reviewed','Before revision',()=>true)).rejects.toThrow(/Recovery/)
  await vi.advanceTimersByTimeAsync(3300)
  await rejected
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a,true)
  expect(f.journal).toHaveBeenCalledOnce()
  old.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.journal.mock.calls[1][0]).toMatchObject({revision:2,text:'changes newer'})
  expect(f.journal.mock.calls[1][0]).not.toHaveProperty('pendingApply')
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false]])
  expect(f.session.checkpoints).toEqual({})
  expect(f.sessionSave).not.toHaveBeenCalled()
})

test('a staged review keeps the oldest edit deadline and cannot commit after an aborted wait', async () => {
  vi.useFakeTimers()
  const f = setup(true)
  const staged = Promise.withResolvers<{id:string;revision:number}>()
  f.journal.mockReturnValueOnce(staged.promise)
  f.enqueueRecovery(f.a)
  await vi.advanceTimersByTimeAsync(1000)
  const rejected = expect(f.commitReview(f.a,'reviewed','Before revision',()=>true)).rejects.toThrow(/Recovery/)
  await vi.advanceTimersByTimeAsync(3499)
  expect(f.paused).not.toHaveBeenCalled()
  expect(f.journal).toHaveBeenCalledOnce()
  expect(f.journal.mock.calls[0][0]).toMatchObject({revision:1,text:'changes',pendingApply:{text:'reviewed'}})
  await vi.advanceTimersByTimeAsync(1)
  await rejected
  expect(f.paused).toHaveBeenCalledExactlyOnceWith(f.a,true)
  await expect(f.commitReview(f.a,'another','Before revision',()=>true)).rejects.toThrow(/Recovery/)
  expect(await f.waitForRecovery('a')).toBe(false)
  staged.resolve({id:'a',revision:1})
  await vi.advanceTimersByTimeAsync(1200)
  expect(f.journal).toHaveBeenCalledTimes(2)
  expect(f.journal.mock.calls[1][0]).not.toHaveProperty('pendingApply')
  expect(f.paused.mock.calls).toEqual([[f.a,true],[f.a,false]])
  expect(f.session.checkpoints).toEqual({})
  expect(f.sessionSave).not.toHaveBeenCalled()
})

test.each(['same','different','corrupt'])('restore preserves identity when disk token is %s', async mode => {
  const snapshot = {path:'/tmp/fake.md', token:'A', text:'disk', encoding:'utf8'}
  const item = {...makeDocument(snapshot),id:'doc'}
  const draft = {...item, text:'changes', revision:7}
  const journal = vi.fn(async (doc:typeof item)=>({id:doc.id,revision:doc.revision}))
  const api = {
    sessionLoad: async () => {
      if(mode==='corrupt') throw Error()
      return {docs:[item],activeId:'doc'}
    },
    journalLoad: async () => ({drafts:[draft],skipped:['broken']}),
    read: async () => ({...snapshot,token:mode==='same'?'A':'B'}),
    journal,
  }
  const result = await restoreSession(api, new Map(), vi.fn())
  expect(result.sessionWritable).toBe(mode!=='corrupt')
  expect(result.recoveryWarning).toContain('1 recovery draft')
  expect(result.restored.find(d=>d.id==='doc')).toMatchObject({text:'changes',revision:7,status:'Recovered',path:mode==='same'?snapshot.path:null})
  expect(result.restored.length).toBe(mode==='different'?2:1)
  if(mode==='different') expect(result.restored[0]).toMatchObject({text:'disk',token:'B',status:'Saved'})
  expect(journal).toHaveBeenCalledTimes(mode==='same'?0:1)
})

test('Apply commits only after both journal and checkpoint and survives immediately restarted session',async()=>{
  const f=setup()
  const saved=Promise.withResolvers<void>()
  f.sessionSave.mockImplementationOnce(()=>saved.promise)
  const finished=vi.fn()
  const commit=f.commitReview(f.a,'reviewed','Before revision',()=>true).then(finished)
  await vi.waitFor(()=>expect(f.sessionSave).toHaveBeenCalledOnce())
  expect(finished).not.toHaveBeenCalled()
  expect(f.a.text).toBe('changes')
  const restart=async(session: Partial<Session>)=>restoreSession({
    sessionLoad:async()=>session, journalLoad:async()=>({drafts:[f.journal.mock.calls[0][0]],skipped:[]}),
    journal:f.journal, read:vi.fn(),
  },new Map(),f.report)
  expect((await restart({})).restored[0].text).toBe('changes')
  f.persist()
  saved.resolve()
  await commit
  await f.flushSession()
  for (const [session] of f.sessionSave.mock.calls) {
    expect(session.checkpoints.a[0]).toMatchObject({text:'changes',revision:1})
    expect((await restart(session)).restored[0]).toMatchObject({id:'a',text:'reviewed',revision:2,status:'Recovered'})
  }
})

test.each(['journal','session','ack','blocked'])('Apply failure before commit (%s) changes neither draft nor checkpoint',async mode=>{
  vi.useFakeTimers()
  const f=setup()
  if(mode==='journal') f.journal.mockRejectedValueOnce(Error('full'))
  if(mode==='ack') f.journal.mockResolvedValueOnce({id:'a',revision:2})
  if(mode==='session') f.sessionSave.mockRejectedValueOnce(Error('full'))
  if(mode==='blocked') f.lock()
  await expect(f.commitReview(f.a,'reviewed','Before',()=>true)).rejects.toThrow()
  expect(f.session.checkpoints).toEqual({})
  expect(f.a.text).toBe('changes')
  if(mode!=='session') expect(f.sessionSave).not.toHaveBeenCalled()
})

test.each(['journal','session'])('revocation during %s rejects late acknowledgement',async phase=>{
  const f=setup()
  let allowed=true
  if(phase==='journal') f.journal.mockImplementationOnce(async()=>{allowed=false;return {id:'a',revision:1}})
  else f.sessionSave.mockImplementationOnce(async()=>{allowed=false})
  await expect(f.commitReview(f.a,'reviewed','Before',()=>allowed)).rejects.toThrow(/permission/)
  expect(f.session.checkpoints).toEqual({})
  expect(f.sessionSave.mock.calls.at(-1)?.[0].checkpoints.a).toBeUndefined()
  f.cancelRecovery('a')
})

test.each(['missing','locked','invalid'])('ambiguous named vault Apply survives %s metadata alongside healthy recovery', async mode => {
  const staged = {...makeDocument({path:'/fixture/vault/note.md',text:'disk',encoding:'utf8',token:'a'}),
    id:'vault', revision:8, text:'draft', pendingApply:{id:'approval',text:'reviewed'}}
  const healthy = {...makeDocument(), id:'other', text:'independent'}
  const journal = vi.fn()
  const api = {
    sessionLoad:async ():Promise<Partial<Session>|null>=>{
      if(mode==='locked') throw Error('locked')
      if(mode==='invalid') return {docs:[staged],checkpoints:{vault:{} as never}}
      return null
    },
    journalLoad:async()=>({drafts:[staged,healthy],skipped:[]}),journal,read:vi.fn(),
  }
  const result=await restoreSession(api,new Map(),vi.fn())
  expect(journal).not.toHaveBeenCalled()
  expect(result.sessionWritable).toBe(false)
  expect(result.recoveryWarning).toMatch(/Apply.*preserved/)
  expect(result.restored.map(item=>item.id)).toEqual(['other'])
  const checkpoint = {applyId:'approval',text:'draft',revision:8,label:'Before'}
  const retried=await restoreSession({...api,sessionLoad:async()=>({docs:[],checkpoints:{vault:[checkpoint]}})},new Map(),vi.fn())
  expect(retried.restored.find(item=>item.id==='vault')).toMatchObject({text:'reviewed',path:null,revision:9,status:'Recovered'})
})

test('restores legacy array replies without a flatMap error and preserves unknown recovery responses', async()=>{
  const legacy = {id:'a',name:'A.md',text:'untitled draft',revision:3,path:null}
  const api = {sessionLoad:async()=>null,journalLoad:async()=>[legacy],read:vi.fn(),journal:vi.fn()}
  const result=await restoreSession(api as any,new Map(),vi.fn())
  expect(result.restored[0]).toMatchObject({text:legacy.text,status:'Recovered'})
  const malformed=await restoreSession({...api,journalLoad:async()=>({})} as any,new Map(),vi.fn())
  expect(malformed.sessionWritable).toBe(false)
  expect(malformed.recoveryWarning).toContain('preserved')
})
