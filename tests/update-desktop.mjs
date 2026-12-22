// Run under scripts/with-desktop-lock.cjs. Only the update service and
// native dialog choices are simulated. The menu and draft recovery are real.
import {_electron as electron} from 'playwright'
import {strict as assert} from 'node:assert'
import fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
await fs.mkdir('test-results',{recursive:true})
const root = await fs.mkdtemp(path.resolve('test-results/update-'))
const appRoot = path.resolve(process.env.HEARTH_TEST_ASAR||'.')
const launcher = path.join(root,'test.cjs')
const env = {...process.env,HEARTH_PROFILE:path.join(root,'profile'),HEARTH_QUALIFICATION_NONFOCUS:'1'}
delete env.ELECTRON_RUN_AS_NODE
const draft = 'Synthetic update test. Keep this draft.'
let app
const trace=()=>app.evaluate(()=>globalThis.events)
const click=id=>app.evaluate(({Menu},id)=>Menu.getApplicationMenu().getMenuItemById(id).click(),id)
async function until(test,message) {
  for(let i=0;i<200;i++){
    if(await test())return
    await delay(100)
  }
  throw Error(message)
}
async function launch(){
  app=await electron.launch({args:[launcher,'--use-mock-keychain'],env,timeout:60000})
  const page=await app.firstWindow({timeout:30000})
  await page.locator('.tiptap').waitFor()
  return page
}
async function end(){
  if(!app)return
  await app.evaluate(({app})=>app.exit(0)).catch(()=>{})
  await app.close()
  app=undefined
}
try{
  await fs.writeFile(launcher,`
    const dir=${JSON.stringify(path.join(appRoot,'electron'))}
    const api=require(dir+'/updates.cjs')
    const original=api.createUpdates
    const events=globalThis.events=[]
    const engine=Object.assign(new (require('node:events').EventEmitter)(),{
      setFeedURL(feed){events.push(feed.channel)},
      async checkForUpdates(){events.push('check');return {isUpdateAvailable:true,updateInfo:{version:'2.0.0-beta.2'}}},
      async downloadUpdate(){events.push('download');return []},
      quitAndInstall(){events.push('install-request')}
    })
    api.createUpdates=options=>original({...options,supported:true,version:'2.0.0-beta.1',
      load:()=>engine,verifyDownload:undefined,prompt:async({message})=>{events.push(message);return {response:0}}})
    require(dir+'/main.cjs')
  `)
  const page=await launch()
  assert.deepEqual(await trace(),[])
  await page.locator('.tiptap').click()
  await page.keyboard.insertText(draft)
  await page.locator('.tab.active .dirty').waitFor()
  await click('updates-check')
  await until(async()=>(await trace()).includes('install-request'),'No install request after close approval')
  assert.deepEqual(await trace(),['beta','check','Hearth Studio 2.0.0-beta.2 is available.','download','Hearth Studio 2.0.0-beta.2 is ready.','install-request'])
  await end()
  const reopened=await launch()
  await reopened.waitForFunction(text=>document.querySelector('.tiptap')?.textContent===text,draft)
  assert.deepEqual(await trace(),[])
  console.log('PASS Help menu, controlled beta download, approval, journal and exact unsaved draft after restart')
}finally{
  await end()
  await fs.rm(root,{recursive:true,force:true})
}
