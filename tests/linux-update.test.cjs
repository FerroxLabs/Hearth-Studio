const test = require('node:test')
const assert = require('node:assert/strict')
const {readFile} = require('node:fs/promises')
const {verifyLinux} = require('../electron/linux-update.cjs')

test('Linux release trust key is pinned to the dedicated Hearth release fingerprint', async () => {
  const pgp = require('openpgp')
  const key = await pgp.readKey({armoredKey:await readFile('resources/release-key.asc','utf8')})
  assert.equal(key.getFingerprint(),'c90576f59f4b171a42b8e748a7b7c89d9f8edda0')
})

test('refuse an invalid release signature and non-release paths before touching an installer',async t=>{
  const calls=[]
  t.mock.method(globalThis,'fetch',async url=>{
    calls.push(url)
    return new Response(url.endsWith('.asc')?'invalid':'untrusted')
  })
  await assert.rejects(verifyLinux('../latest','unused'),/Invalid version/)
  assert.equal(calls.length,0)
  await assert.rejects(verifyLinux('2.0.0-beta.2','unused'), /armored|signature|armor/i)
  const base='https://github.com/FerroxLabs/Hearth-Studio/releases/download/v2.0.0-beta.2/SHA256SUMS-linux-x64.txt'
  assert.deepEqual(calls,[base,base+'.asc'])
})
