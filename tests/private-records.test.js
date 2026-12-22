import {expect, test} from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import {privateRecords} from '../electron/private-records.cjs'
import {openProtection} from '../electron/profile-protection.cjs'
import {createSession} from '../electron/session.cjs'

test('private records are purpose-bound, protect damaged data and verify grants at commit', async()=>{
  const profile = await fs.mkdtemp(path.join(os.tmpdir(),'hearth-records-'))
  try {
    const safeStorage = {
      isEncryptionAvailable:()=>true, encryptString:s=>Buffer.from(s), decryptString:b=>b.toString()
    }
    const protection = await openProtection({profile,safeStorage,platform:'darwin'})
    const records=privateRecords(profile,protection)
    const marker='synthetic-report-0041'
    await records.store('recent',marker)
    const file=path.join(profile,'recent.sealed')
    const sealed=await fs.readFile(file,'utf8')
    expect(sealed).not.toContain(marker)
    expect(await records.load('recent')).toBe(marker)
    await fs.copyFile(file,path.join(profile,'links.sealed'))
    await expect(records.load('links')).rejects.toThrow()
    await expect(records.store('links','[]')).rejects.toThrow()
    expect(await fs.readFile(path.join(profile,'links.sealed'),'utf8')).toBe(sealed)
    const session=createSession(profile,protection)
    await session.sessionSave({notes:[{text:marker}]})
    await expect(session.sessionSave({notes:[]},()=>{throw Error('Revoked')})).rejects.toThrow('Revoked')
    expect(await session.sessionLoad()).toEqual({notes:[{text:marker}]})
    expect((await fs.readFile(path.join(profile,'studio-session.sqlite'))).includes(marker)).toBe(false)
  } finally {await fs.rm(profile,{recursive:true,force:true})}
})
