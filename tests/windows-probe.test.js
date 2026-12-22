import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { expect, it, vi, afterEach } from 'vitest'
import metadata from '../electron/windows-metadata.cjs'

const first = 'C:\\Synthetic\\資料 [draft] 1.md'
const second = 'C:\\Synthetic\\second.md'
const encode = text => Buffer.from(text, 'utf16le').toString('base64')
const response = (id, text) => id+'\tOK\t'+encode(text)+'\r\n'
afterEach(()=>vi.unstubAllEnvs())

function fixture(deadline=1000){
  vi.stubEnv('SystemRoot','C:\\Windows')
  const child=new EventEmitter()
  child.stdin=new PassThrough()
  child.stdout=new PassThrough()
  child.stderr=new PassThrough()
  child.exitCode=child.signalCode=null
  let closed=false
  function close(code,signal=null){
    if(closed)return
    closed=true
    child.exitCode=code
    child.signalCode=signal
    child.emit('exit',code,signal)
    child.emit('close',code,signal)
  }
  child.kill=vi.fn(()=>{queueMicrotask(()=>close(null,'SIGTERM'));return true})
  child.stdin.once('finish',()=>queueMicrotask(()=>close(0)))
  const lines=[]
  let buffer=''
  child.stdin.on('data',chunk=>{
    buffer+=chunk.toString()
    const parts=buffer.split('\n')
    buffer=parts.pop()
    for(const line of parts)lines.push(line.trimEnd().split('\t'))
  })
  const spawn=vi.fn(()=>child)
  const probe=metadata.createProbe({spawn,deadline})
  return {probe,child,lines,spawn,close,closed:()=>closed}
}

it('uses one private worker for paired checks and correlates fragmented replies',async()=>{
  const {probe,lines,spawn,child,closed}=fixture()
  expect(spawn).not.toHaveBeenCalled()
  const one=probe.request(first)
  const two=probe.request(second)
  await vi.waitFor(()=>expect(lines).toHaveLength(1))
  expect(lines[0].slice(1)).toEqual(['F',encode(first)])
  expect(JSON.stringify(spawn.mock.calls)).not.toContain('資料')
  const descriptor='O:SYG:SYD:AI(A;;FA;;;SY)'
  const reply=response(lines[0][0],descriptor)
  child.stdout.write(reply.slice(0,3))
  child.stdout.write(reply.slice(3))
  expect(await one).toBe(descriptor)
  await vi.waitFor(()=>expect(lines).toHaveLength(2))
  expect(lines[1].slice(1)).toEqual(['F',encode(second)])
  expect(lines[1][0]).not.toBe(lines[0][0])
  child.stdout.write(response(lines[1][0],descriptor))
  expect(await two).toBe(descriptor)
  expect(spawn).toHaveBeenCalledTimes(1)
  await probe.close()
  expect(closed()).toBe(true)
})

it.each(['wrong-id','malformed','provider-error','stderr','exit','pipe','timeout','oversize'])(
  'fails closed on %s and rejects the queued check without a fallback',async fault=>{
    const {probe,lines,spawn,child,close,closed}=fixture(fault==='timeout'?120:1500)
    const result=Promise.allSettled([probe.request(first),probe.request(second)])
    await vi.waitFor(()=>expect(lines).toHaveLength(1))
    const id=lines[0][0]
    if(fault==='wrong-id')child.stdout.write(response('999999','O:SYG:SYD:AI(A;;FA;;;SY)'))
    if(fault==='malformed')child.stdout.write(id+'\tOK\t!!!!\r\n')
    if(fault==='provider-error')child.stdout.write(id+'\tERR\r\n')
    if(fault==='stderr')child.stderr.write(first)
    if(fault==='exit')close(1)
    if(fault==='pipe')child.stdin.emit('error',Error(first))
    if(fault==='oversize')child.stdout.write('X'.repeat(1048577))
    if(fault!=='timeout')await vi.waitFor(()=>expect(closed()).toBe(true),{timeout:700})
    const outcomes=await result
    expect(outcomes.map(entry=>entry.status)).toEqual(['rejected','rejected'])
    for(const entry of outcomes)expect(entry.reason.message).not.toContain(first)
    expect(spawn).toHaveBeenCalledTimes(1)
    expect(lines).toHaveLength(1)
    await probe.close().catch(()=>{})
    expect(closed()).toBe(true)
  })
