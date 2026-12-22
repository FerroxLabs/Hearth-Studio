import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import connector from '../electron/ai.cjs'

let profile, ai, stop, config, posts, route, receipt, hold, price
const source={id:'s1',kind:'source',text:'The ferry is cancelled.'}
const merge={id:'m3',kind:'merge',children:['s1','s2']}
const begin=(stages=[source], patch={})=>ai.bookBegin({...config,stages,...patch})
beforeEach(async()=>{
  profile=await fs.mkdtemp(path.join(os.tmpdir(),'hearth-book-native-'))
  posts=[]
  ai={}
  hold=undefined
  price='Autopilot never bills above $2.24 in and $8.96 out per 1M tokens.'
  route={id:'flux-auto',capability:'chat',entitlement:'open',max_input_tokens:129024,max_output_tokens:64000}
  receipt={'x-flux-model':'fixture','x-flux-cost-usd':'0.001'}
  stop=connector.registerAI({profile,handle:(name,fn)=>ai[name.slice(3)]=fn,
    safeStorage:{isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'gnome_libsecret',
      encryptString:value=>Buffer.from(value),decryptString:value=>value.toString()},
    request:async(url,options)=>{
      if(url==='https://fluxrouter.ai/pricing'){
        expect(options.headers).toBeUndefined()
        expect(options.method).toBe('GET')
        expect(options.redirect).toBe('error')
        return new Response(price)
      }
      if(url.endsWith('/models'))return Response.json({data:[route]})
      posts.push(JSON.parse(options.body))
      if(hold)await hold(options.signal)
      return Response.json({choices:[{message:{content:'{"claims":[]}'}}]},{headers:receipt})
    }})
  config=await ai.configure({provider:'flux',key:'sk-flux-book-fixture',model:'flux-auto',maxChars:16000,maxOutputTokens:512})
})
afterEach(async()=>{stop();await fs.rm(profile,{recursive:true,force:true})})

it('binds source and ordered merge to one review and rejects stage replay',async()=>{
  const {batchId}=await begin([source,merge])
  const input={batchId,id:'s1',text:source.text}
  await expect(ai.bookStage({...input,text:'Unrelated'})).rejects.toThrow()
  await expect(ai.bookStage({...input,id:'m3'})).rejects.toThrow()
  expect(posts).toHaveLength(0)
  await ai.bookStage(input)
  await expect(ai.bookStage(input)).rejects.toThrow()
  const children=merge.children.map(id=>({id,claims:[{text:'Cancelled',citations:['c1-0-23']}]}))
  const send=items=>ai.bookStage({batchId,id:'m3',text:JSON.stringify({children:items})})
  await expect(send([...children].reverse())).rejects.toThrow()
  await expect(send(children.map(c=>({...c,path:'unexpected'})))).rejects.toThrow()
  await send(children)
  expect(posts).toHaveLength(2)
  expect(JSON.parse(posts[0].messages[1].content).source).toBe(source.text)
  expect(posts[0].messages[0].content).toContain('unique exact')
  expect(posts[1].messages[0].content).toContain('earliest and latest')
  ai.bookEnd(batchId)
  await expect(send(children)).rejects.toThrow()
})
it('rejects stale, unsupported, duplicate and over-budget grants',async()=>{
  for(const grant of [{generation:'old'},{model:'flux-pinned-x'},{provider:'anthropic'}])
    await expect(begin([source],grant)).rejects.toThrow()
  for(const stages of [[source,source],[{...source,text:'é'.repeat(8001)}],
    Array.from({length:51},(_,i)=>({...source,id:'s'+(i+1)}))])
    await expect(begin(stages)).rejects.toThrow()
  const {batchId}=await begin()
  await ai.configure({provider:null})
  await expect(ai.bookStage({batchId,...source})).rejects.toThrow()
  expect(posts).toHaveLength(0)
})
it('stops before sending on catalogue drift',async()=>{
  const {batchId}=await begin()
  route.max_output_tokens++
  await expect(ai.bookStage({batchId,...source})).rejects.toThrow()
  expect(posts).toHaveLength(0)
})
it.each(['','-0.1','1.01','unknown'])('stops the batch after an invalid cost %s',async cost=>{
  receipt['x-flux-cost-usd']=cost
  const second={...source,id:'s2'}
  const {batchId}=await begin([source,second])
  await expect(ai.bookStage({batchId,...source})).rejects.toThrow(/receipt/)
  await expect(ai.bookStage({batchId,...second})).rejects.toThrow()
  expect(posts).toHaveLength(1)
})
it('aborts in-flight requests, blocks concurrent stages and ignores late replies',async()=>{
  const {batchId}=await begin()
  let started,release
  const sending=new Promise(resolve=>started=resolve)
  hold=signal=>new Promise(resolve=>{release=resolve;started(signal)})
  const result=ai.bookStage({batchId,...source})
  const signal=await sending
  await expect(ai.bookStage({batchId,...source})).rejects.toThrow()
  ai.bookEnd(batchId)
  expect(signal.aborted).toBe(true)
  release()
  await expect(result).rejects.toThrow(/cancelled/)
  expect(posts).toHaveLength(1)
})

it.each(['','Autopilot never bills above $3.24 in and $8.96 out per 1M tokens.'])('fails closed on unverifiable tariff %s',async value=>{
  price=value
  const {batchId}=await begin()
  await expect(ai.bookStage({batchId,...source})).rejects.toThrow(/pricing/)
  expect(posts).toHaveLength(0)
})


it('accepts larger configured source stages including escaped Unicode and bounds the actual final frame',async()=>{
  config=await ai.configure({provider:'flux',model:'flux-auto',maxChars:180000,maxOutputTokens:2048})
  const large={...source,text:'A chapter. 漢字🙂 \" \\ \r\n'.repeat(4000)}
  expect(Buffer.byteLength(large.text)).toBeGreaterThan(16000)
  const {batchId}=await begin([large])
  await ai.bookStage({batchId,...large})
  expect(JSON.parse(posts[0].messages[1].content).source).toBe(large.text)
  expect(Buffer.byteLength(JSON.stringify(posts[0]))+2048*4).toBeLessThanOrEqual(200000)
  expect(posts[0].max_tokens).toBe(2048)
  ai.bookEnd(batchId)
})

it('rejects an oversized later stage before any manuscript transmission',async()=>{
  config=await ai.configure({provider:'flux',model:'flux-auto',maxChars:180000,maxOutputTokens:2048})
  const second={...source,id:'s2',text:'\u0000'.repeat(30000)+'End.'}
  expect(Buffer.byteLength(second.text)).toBeLessThan(config.maxChars)
  await expect(begin([source,second])).rejects.toThrow(/stage/)
  expect(posts).toHaveLength(0)
  config=await ai.configure({provider:'flux',model:'flux-auto',maxChars:700,maxOutputTokens:512})
  await expect(begin([source,{...merge,children:['s1','s2','s3','s4'],id:'m5'}])).rejects.toThrow(/stage/)
  expect(posts).toHaveLength(0)
})
