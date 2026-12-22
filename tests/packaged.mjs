import electronPath from 'electron'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import path from 'node:path'
import fs from 'node:fs/promises'
import os from 'node:os'
import {strict as assert} from 'node:assert'
import {setTimeout as delay} from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import {raw} from './manuscript.mjs'
const binary=path.resolve(process.env.HEARTH_EXECUTABLE||'release-2.0.0-beta.1/mac-arm64/Hearth Studio.app/Contents/MacOS/Hearth Studio')
await fs.access(binary)
const root=await fs.mkdtemp(path.join(os.tmpdir(),'hearth-packaged-'))
const doc=path.join(root,'Native.md')
await fs.writeFile(doc,raw)
const start=performance.now()
// Use the same ephemeral macOS test backend as the separate disk reader.
// This verifies packaged launch and encrypted persistence, not native Keychain access.
const args=process.platform==='darwin'?['--use-mock-keychain',doc]:[doc]
const child=spawn(binary,args,{env:{...process.env,HEARTH_PROFILE:root},stdio:['ignore','ignore','pipe']})
const stopped=once(child,'exit')
let stderr=''
child.stderr.on('data',b=>stderr+=b.toString())
try{
 let session
 for(let i=0;i<180&&child.exitCode===null&&child.signalCode===null;i++){
    let index
    const dbFile=path.join(root,'studio-secure-v1','studio-session.sqlite')
    if(await fs.stat(dbFile).catch(()=>null)){
      const db=new DatabaseSync(dbFile,{readOnly:true})
      try {
        if(db.prepare("SELECT name FROM sqlite_master WHERE name='workspace_session'").get()){
          index=db.prepare('SELECT payload FROM workspace_session WHERE id = 1').get()?.payload
        }
      }catch(error){
        // Initial table creation can briefly lock this separate read-only observer.
        if(error.code!=='ERR_SQLITE_ERROR' || error.errcode!==5)throw error
      }finally{db.close()}
    }
    if(index){
      assert.ok(index.startsWith('H1:') && !index.includes('Native.md'))
      await fs.mkdir(path.join(root,'reader'),{recursive:true})
      if(process.platform==='win32'){
        const state=await fs.readFile(path.join(root,'Local State'),'utf8').catch(error=>{
          if(error.code!=='ENOENT')throw error
          return null
        })
        if(!state || !JSON.parse(state).os_crypt?.encrypted_key){await delay(75);continue}
        await fs.writeFile(path.join(root,'reader','Local State'),state)
      }
      session=JSON.parse(execFileSync(electronPath,['tests/profile-reader.cjs',root,'packaged'],{timeout:12000,killSignal:'SIGKILL',encoding:'utf8'}))
      if(session.docs.some(f=>f.name==='Native.md'&&f.id===session.activeId))break
    }
    await delay(75)
 }
 assert.ok(session?.docs.some(f=>f.name==='Native.md'&&f.id===session.activeId), 'Packaged binary must open the requested document in the active tab. '+stderr.slice(-500))
 assert.deepEqual(await fs.readFile(doc),raw)
 assert.ok(!stderr.includes('DevTools listening'))
 console.log('PASS packaged launch with disposable profile and active file. Session acknowledged in',Math.round(performance.now()-start),'ms')
}finally{
 if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM')
 const timeout=setTimeout(()=>child.kill('SIGKILL'),4000)
 await stopped
 clearTimeout(timeout)
 await fs.rm(root,{recursive:true,force:true})
}
