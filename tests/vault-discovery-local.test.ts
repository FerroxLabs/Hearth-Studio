import { describe, expect, it, vi } from 'vitest'
import { runDiscovery } from '../src/vault-discovery-local'
import type { VaultFile, VaultIndex } from '../src/vault-resolve'
const note = (name:string, aliases:string[] = []):VaultFile => ({path:'/vault/'+name+'.md',relative:name+'.md',name,aliases,kind:'note',digest:'fake',links:[]})
const source = note('Source'), target = note('Harbour',['Old Port']), decoy = note('Decoy')
const index:VaultIndex = {root:'/vault',files:[source,target,decoy],failures:[]}
describe('local discovery', () => {
  it('only reads selected sources and skips linked and code mentions', async () => {
    const read = vi.fn(async () => '---\nalias: Harbour\n---\nHarbours\n[[Harbour]]\n`Harbour`\n\`\`\`\nOld Port\n\`\`\`\nVisit Old Port.\nHarbour is nearby.\n[Harbour][ref]\n[Old Port][]')
    const result = await runDiscovery(index,[source.path],{kind:'mentions',target:target.path},read,()=>true)
    expect(result.hits.map(hit=>hit.line)).toEqual([10,11])
    expect(read).toHaveBeenCalledExactlyOnceWith(source)
  })
  it('refuses target-only scope and excessive aliases before any read', async () => {
    const read = vi.fn(async () => 'Harbour')
    await expect(runDiscovery(index,[target.path],{kind:'mentions',target:target.path},read,()=>true)).rejects.toThrow('another note')
    const many = {...target, aliases:Array.from({length:33},(_,i)=>'Alias '+i)}
    await expect(runDiscovery({...index,files:[source,many]},[source.path],{kind:'mentions',target:many.path},read,()=>true)).rejects.toThrow('too many')
    expect(read).not.toHaveBeenCalled()
  })
  it('matches top-level scalar properties by exact value or presence', async () => {
    const read = async () => '---\nstatus: "In progress"\npriority: high\n---\nstatus: done'
    expect((await runDiscovery(index,[source.path],{kind:'property',key:'status',value:'in progress'},read,()=>true)).hits[0]?.line).toBe(2)
    expect((await runDiscovery(index,[source.path],{kind:'property',key:'status',value:''},read,()=>true)).hits).toHaveLength(1)
    expect((await runDiscovery(index,[source.path],{kind:'property',key:'status',value:'done'},read,()=>true)).hits).toEqual([])
  })
  it('caps results, refuses out-of-scope paths, and discards invalidated responses', async () => {
    const read = vi.fn(async ()=>'Harbour\n'.repeat(100))
    const query = {kind:'mentions' as const,target:target.path}
    const result = await runDiscovery(index,[source.path],query,read,()=>true)
    expect(result.hits).toHaveLength(60); expect(result.more).toBe(true)
    await expect(runDiscovery(index,['/private/file.md'],query,read,()=>true)).rejects.toThrow()
    expect(read).toHaveBeenCalledTimes(1)
    let current=true
    await expect(runDiscovery(index,[source.path],query,async()=>{current=false;return 'Harbour'},()=>current)).rejects.toThrow('superseded')
    expect((await runDiscovery(index,[source.path],query,async()=>{throw Error('denied')},()=>true)).skipped).toBe(1)
  })
})
