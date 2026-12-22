// node --test runs this file in its own process. Observe real worker lifetimes
// without replacing Worker or exercising the Electron utility-process branch.
const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const {DatabaseSync} = require('node:sqlite')
const search = require('../electron/search.cjs')
const {createSourceReader} = require('../electron/source-reader.cjs')

async function fixture(t) {
  await fs.mkdir('test-results',{recursive:true})
  const root = await fs.mkdtemp(path.join(await fs.realpath('test-results'),'beta-worker-'))
  t.after(()=>fs.rm(root,{recursive:true,force:true}))
  return root
}

async function cancelAtStartup(t,start,cancel,expected) {
  let workers=0, messages=0, cancelledAt, stoppedAt, exited
  function observe(worker) {
    workers++
    if(workers!==1) return
    worker.on('message',()=>messages++)
    exited=new Promise(resolve=>worker.once('exit',()=>{
      stoppedAt=performance.now()
      resolve()
    }))
    worker.once('online',()=>{
      cancelledAt=performance.now()
      cancel()
    })
  }
  process.on('worker',observe)
  try {
    await assert.rejects(start(),expected)
    const rejectionMs=performance.now()-cancelledAt
    assert.ok(Number.isFinite(rejectionMs),'Cancellation must follow worker startup')
    await exited
    const exitMs=stoppedAt-cancelledAt
    t.diagnostic('Cancel to rejection '+rejectionMs.toFixed(2)+' ms, worker exit '+exitMs.toFixed(2)+' ms, messages '+messages)
    assert.equal(workers,1)
    assert.equal(messages,0)
    assert.ok(exitMs>=0 && exitMs<=2000,'Worker must stop within two seconds of cancellation')
  } finally {
    process.off('worker',observe)
  }
}

test('cancel an online folder search worker and retry against the unchanged source',{timeout:15000},async t=>{
  const root=await fixture(t)
  const file=path.join(root,'Trips.md')
  const original='Departures\nBlue ferry'
  await fs.writeFile(file,original)
  const controller=new AbortController()
  await cancelAtStartup(t,()=>search(root,'ferry',false,false,controller.signal),
    ()=>controller.abort(),/Folder search cancelled/)
  const matches=await search(root,'ferry')
  assert.deepEqual(matches.map(({path,line,excerpt})=>({path,line,excerpt})),[{path:file,line:2,excerpt:'Blue ferry'}])
  assert.equal(await fs.readFile(file,'utf8'),original)
  assert.deepEqual(await fs.readdir(root),['Trips.md'])
})

test('cancel an online SQLite preview worker and retry with an unchanged source',{timeout:15000},async t=>{
  const root=await fixture(t)
  const profile=path.join(root,'profile')
  await fs.mkdir(profile)
  const file=path.join(root,'Trips.sqlite')
  const db=new DatabaseSync(file)
  try { db.exec("CREATE TABLE routes (code TEXT); INSERT INTO routes VALUES ('0004')") }
  finally { db.close() }
  const original=await fs.readFile(file)
  const reader=createSourceReader(profile)
  reader.allow(file)
  try {
    const {token}=await reader.request(file,{})
    const preview=()=>reader.request(file,{token,columns:[0],start:1,limit:10})
    await cancelAtStartup(t,preview,()=>reader.cancel(),/Preview cancelled/)
    assert.deepEqual((await preview()).sample,[['code'],['0004']])
    assert.deepEqual(await fs.readFile(file),original)
    assert.deepEqual((await fs.readdir(root)).sort(),['Trips.sqlite','profile'])
  } finally { reader.reset() }
})
