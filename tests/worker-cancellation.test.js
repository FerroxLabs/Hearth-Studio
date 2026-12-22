import {test,expect} from 'vitest'
import search from '../electron/search.cjs'
import {mkdtemp,rm,writeFile} from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

test('a cancelled search does not leak results or prevent retry',async()=>{
  const directory = await mkdtemp(path.join(os.tmpdir(),'hearth-cancel-'))
  try{
    await writeFile(path.join(directory,'A.md'),'one\ntwo')
    const controller=new AbortController()
    const pending=search(directory,'two',false,false,controller.signal)
    controller.abort()
    await expect(pending).rejects.toThrow(/cancelled/)
    const matches=await search(directory,'two')
    expect(matches).toHaveLength(1)
    expect(matches[0].line).toBe(2)
  }finally{await rm(directory,{recursive:true,force:true})}
})
