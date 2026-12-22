// Only for generated scratch profiles. Playwright's Electron loader already sets
// this switch on the desktop side. Never read a user's actual credential store.
const { app, safeStorage } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const { DatabaseSync } = require('node:sqlite')
const { openProtection } = require('../electron/profile-protection.cjs')
const { createSession } = require('../electron/session.cjs')

app.setName('Hearth Studio')
if (process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain')
const [root,kind] = process.argv.slice(2)
app.setPath('userData',path.join(root,'reader'))

app.whenReady().then(async()=>{
  const profile=kind==='packaged'?root:path.join(root,'profile')
  await fs.access(path.join(profile,'studio-profile.key'))
  await fs.access(path.join(profile,'studio-protected'))
  const protection=await openProtection({profile,safeStorage})
  const directory=path.join(profile,'studio-secure-v1')
  let value
  if(kind==='packaged'){
    const database=new DatabaseSync(path.join(directory,'studio-session.sqlite'),{readOnly:true})
    try {
      const row=database.prepare('SELECT payload FROM workspace_session WHERE id = 1').get()
      value=JSON.parse(protection.open('session',row.payload))
    } finally { database.close() }
  } else {
    const session=createSession(directory,protection)
    const {drafts,skipped}=await session.journalLoad(true)
    if(skipped.length)throw new Error('Unreadable fixture journal')
    value=drafts
  }
  process.stdout.write(JSON.stringify(value),()=>app.exit(0))
}).catch(error=>{console.error(error.message);app.exit(1)})
