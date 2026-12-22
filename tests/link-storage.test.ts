import { expect, test, vi } from 'vitest'
import { createLinkStore } from '../src/link-storage'
import { findLinkedValue, MAX_PREVIOUS_ANCHORS, type LinkRecord } from '../src/data/links'

const base: LinkRecord = {
  id:'a',sourceId:'s',sourcePath:'example.csv',targetId:'t',targetPath:null,
  range:{column:'Amount'},divisor:1,previous:'1',before:'',units:'',digits:2,
}
function setup(old: string | null, saved: string | null = null) {
  const legacy = {getItem: () => old, removeItem: vi.fn(() => { old = null })}
  const api = {loadLinks: vi.fn(async () => saved), storeLinks: vi.fn(async (value:string) => { saved = value })}
  const store = createLinkStore(api,legacy)
  return {legacy,api,store}
}

test('migrate only after verified reload',async () => {
  const old = JSON.stringify([base])
  const {legacy,api,store} = setup(old)
  api.loadLinks.mockResolvedValueOnce(null).mockResolvedValueOnce('[]')
  await store.update()
  expect(legacy.removeItem).not.toHaveBeenCalled()
  expect(api.storeLinks).toHaveBeenCalledWith(old)
  await store.update()
  expect(legacy.removeItem).toHaveBeenCalledOnce()
  expect(api.storeLinks).toHaveBeenCalledOnce()
})

test('locked, malformed and conflicting data never fall back to cleartext or overwrite a version',async () => {
  for (const current of [null, '[]','corrupt']) {
    const {legacy,api,store} = setup(JSON.stringify([base]),current)
    if (current === null) api.loadLinks.mockRejectedValue(new Error('locked'))
    const onRead = vi.fn()
    store.subscribe(onRead)
    await store.update(()=>[])
    expect(onRead).toHaveBeenLastCalledWith(null,expect.stringContaining('unavailable'))
    expect(api.storeLinks).not.toHaveBeenCalled()
    expect(legacy.removeItem).not.toHaveBeenCalled()
  }
})

test('newly mounted panel observes slow earlier updates in order',async () => {
  const {store,api} = setup(null)
  let release!: () => void
  const gate = new Promise<void>(resolve=>{release=resolve})
  const save = api.storeLinks.getMockImplementation()!
  api.storeLinks.mockImplementationOnce(async text => { await gate; await save(text) })
  const first = vi.fn()
  const stop = store.subscribe(first)
  void store.update(items=>[...items,base])
  await vi.waitFor(()=>expect(api.storeLinks).toHaveBeenCalledOnce())
  stop()
  const next = vi.fn()
  store.subscribe(next)
  const completed = store.update(items=>[...items,{...base,id:'b'}])
  release()
  await completed
  expect(next).toHaveBeenLastCalledWith([base,{...base,id:'b'}],'')
  expect(first).toHaveBeenLastCalledWith([],'')
})

test('own saves advance only the matching physical binding, including the first save of a new report',async()=>{
  const {rebindRecords}=await import('../src/link-storage')
  const record={...base,sourceIdentity:'first'}
  const items=[record]
  expect(rebindRecords(items,'s','copy.csv','next','example.csv','first')).toBe(items)
  expect(rebindRecords(items,'s','example.csv','next','example.csv','other')).toBe(items)
  expect(rebindRecords(items,'s','example.csv','next','example.csv','first')[0].sourceIdentity).toBe('next')
  expect(rebindRecords(items,'other','report.md','next',null)).toBe(items)
  expect(rebindRecords(items,'t','report.md','next',null)[0]).toMatchObject({targetPath:'report.md',targetIdentity:'next'})
})


test('approved anchor tuples survive a protected save, verified reload, and physical report rebinding',async()=>{
  const {rebindRecords}=await import('../src/link-storage')
  const oldIdentity='a'.repeat(64)
  const nextIdentity='b'.repeat(64)
  const record:LinkRecord={...base,targetPath:'/report.md',targetIdentity:oldIdentity,
    before:'Total 900\nShare ',previous:'225',after:' USD',
    previousAnchors:[{before:'Total 840\nShare ',value:'210',after:' USD'},
      {before:'Total 900\nShare ',value:'210',after:' USD'}]}
  const {api,store}=setup(null)
  await store.update(()=>[record])
  expect(api.storeLinks).toHaveBeenCalledWith(JSON.stringify([record]))
  await store.update(items=>rebindRecords(items,'t','/report.md',nextIdentity,'/report.md',oldIdentity))
  const stored=JSON.stringify([{...record,targetIdentity:nextIdentity}])
  expect(api.storeLinks).toHaveBeenLastCalledWith(stored)
  const reopened=setup(null,stored)
  const reader=vi.fn()
  reopened.store.subscribe(reader)
  await reopened.store.update()
  const [restored]=reader.mock.lastCall![0] as LinkRecord[]
  expect(restored).toEqual({...record,targetIdentity:nextIdentity})
  expect(findLinkedValue('Total 840\nShare 210 USD',restored)?.value).toBe('210')
  expect(findLinkedValue('Total 900\nShare 225 USD',restored)?.value).toBe('225')
  expect(findLinkedValue('Total 840\nShare 225 USD',restored)).toBeUndefined()
  expect(reopened.api.storeLinks).not.toHaveBeenCalled()
})

test('malformed or oversized historical anchor tuples cannot be loaded, migrated or written',async()=>{
  const valid={before:'Total ',value:'840'}
  for(const previousAnchors of [null,'history',[null],[{}],[{...valid,before:42}],[{...valid,value:42}],
    [{...valid,value:''}],[{...valid,after:42}],Array.from({length:MAX_PREVIOUS_ANCHORS+1},(_,i)=>({...valid,value:String(i+1)}))]){
    const malformed={...base,previousAnchors} as LinkRecord
    const serialized=JSON.stringify([malformed])
    for(const [old,saved] of [[serialized,null],[null,serialized]]){
      const {legacy,api,store}=setup(old,saved)
      const read=vi.fn()
      const change=vi.fn(()=>[])
      store.subscribe(read)
      await store.update(change)
      expect(change).not.toHaveBeenCalled()
      expect(read).toHaveBeenLastCalledWith(null,expect.stringContaining('unavailable'))
      expect(api.storeLinks).not.toHaveBeenCalled()
      expect(legacy.removeItem).not.toHaveBeenCalled()
    }
    const {api,store}=setup(null,JSON.stringify([base]))
    const read=vi.fn()
    store.subscribe(read)
    await store.update(()=>[malformed])
    expect(read).toHaveBeenLastCalledWith(null,expect.stringContaining('unavailable'))
    expect(api.storeLinks).not.toHaveBeenCalled()
  }
})

test('an older writer may preserve obsolete historical tuples, but only its legacy anchors retain authority',async()=>{
  const record={...base,previous:'900',before:'Trips\n\n',
    previousAnchors:[{before:'Trips\n\n',value:'840'}]}
  // The 0.1.32 Refresh spreads the record and sets previousValues. Relink
  // also spreads the old record but establishes a fresh context and prior value.
  const refreshed={...record,previous:'960',previousValues:[record.previous]}
  const relinked={...refreshed,previous:'1,200',previousValues:['1,000'],
    before:'New trips: ',after:' USD'}
  for(const {saved,approved,refused} of [
    {saved:refreshed,approved:['Trips\n\n900','Trips\n\n960'],refused:['Trips\n\n840']},
    {saved:relinked,approved:['New trips: 1,000 USD','New trips: 1,200 USD'],
      refused:['Trips\n\n840','Trips\n\n900','New trips: 840 USD']},
  ]){
    const serialized=JSON.stringify([saved])
    const {api,store}=setup(null,serialized)
    const read=vi.fn()
    store.subscribe(read)
    await store.update()
    const [restored]=read.mock.lastCall![0] as LinkRecord[]
    expect(restored).toEqual(saved)
    for(const text of approved)expect(findLinkedValue(text,restored)).toBeDefined()
    for(const text of refused)expect(findLinkedValue(text,restored)).toBeUndefined()
    expect(api.storeLinks).not.toHaveBeenCalled()
    expect(await api.loadLinks()).toBe(serialized)
  }
})
