// Only the main process can select an update provider or request installation.
const semver = require('semver')
const feed = {provider:'github', owner:'FerroxLabs', repo:'Hearth-Studio'}
const key = 'automatic-updates'

function channel(version) {
  if (!semver.valid(version)) return null
  const ids = semver.prerelease(version)
  if (!ids) return 'latest'
  return ids.length === 2 && ids[0] === 'beta' && Number.isInteger(ids[1]) ? 'beta' : null
}

function createUpdates({version, supported, records, load, prompt, refresh, close, recover, ready, installing:lockWindow, verifyDownload}) {
  const track = channel(version)
  let automatic = false, staged = '', busy = false, closing = false, installing = false
  let engine, timer, epoch = 0
  const available = Boolean(track && supported)
  const label = track === 'beta' ? 'Beta' : 'Stable'
  const show = (message, detail, buttons = ['OK']) =>
    prompt({type:'info',message,detail,buttons,defaultId:0,cancelId:buttons.length-1})
  function failure() {
    if (!installing) return
    installing = false
    staged = ''
    recover()
    refresh()
    void show('Hearth could not install the update.', 'Your current version is still open. Check for updates to try again.').catch(()=>{})
  }
  function updater() {
    if (engine) return engine
    const u = load()
    u.logger = null
    u.autoDownload = false
    u.autoInstallOnAppQuit = false
    u.autoRunAppAfterInstall = true
    u.channel = track
    u.allowPrerelease = track === 'beta'
    // Setting channel can enable downgrades. Set this last.
    u.allowDowngrade = false
    u.setFeedURL({...feed,channel:track})
    u.on('error', failure)
    engine = u
    return u
  }
  async function check(manual = true) {
    if (busy || closing || installing || !ready() || (!manual && !automatic)) return
    const generation = epoch
    const valid = () => ready() && (manual || (automatic && generation === epoch))
    busy = true
    refresh()
    try {
      if (!available) {
        if (manual) await show('Updates are unavailable for this build.', 'Use an installed release of Hearth Studio to check for updates.')
        return
      }
      if (!staged) {
        const u = updater()
        const result = await u.checkForUpdates()
        if (!valid()) return
        if (!result) throw Error('No update service')
        const next = result.updateInfo?.version
        const target = channel(next)
        if (!result.isUpdateAvailable || !target || (target !== track && target !== 'latest') || !semver.gt(next,version)) {
          if (manual) await show('No newer release is available.', 'Hearth Studio '+version+' · '+label)
          return
        }
        if (manual && (await show('Hearth Studio '+next+' is available.', 'Download from GitHub? Your work stays open until you choose to restart.', ['Download','Later'])).response !== 0) return
        if (!valid()) return
        const paths = await u.downloadUpdate(result.cancellationToken)
        if (verifyDownload) await verifyDownload(next,paths[0])
        if (!valid()) return
        staged = next
      } else if (!manual) return
      if ((await show('Hearth Studio '+staged+' is ready.', 'Restart to install the update. Hearth will run its normal document and recovery checks first.', ['Restart and Install','Later'])).response === 0 && valid()) {
        closing = true
        close()
      }
    } catch {
      closing = false
      if (manual && ready()) await show('Could not complete the update.', 'Check your connection and try again. The current version is unchanged.').catch(()=>{})
    } finally {
      busy = false
      refresh()
    }
  }
  function schedule(delay) {
    clearTimeout(timer)
    if (!automatic) return
    timer = setTimeout(async()=>{
      const generation = epoch
      try { await check(false) }
      finally { if (generation === epoch) schedule(6*60*60*1000) }
    },delay)
    timer.unref()
  }
  async function toggle() {
    if (!available || busy || closing || installing || !ready()) return
    busy = true
    refresh()
    try {
      const enable = !automatic
      if (enable && (await show('Automatically download updates?', 'Hearth will contact GitHub at startup and every six hours for '+label+' updates. No document content is sent. You choose when to restart.', ['Enable','Cancel'])).response !== 0) return
      if (!ready()) return
      await records.store(key,enable?'on':'off')
      automatic = enable
      epoch++
      schedule(1000)
    } catch {
      await show('Could not save the update preference.', 'Your previous choice is unchanged.').catch(()=>{})
    } finally { busy=false; refresh() }
  }
  return {
    async start() {
      if (!available) return
      try { automatic = await records.load(key) === 'on' } catch { automatic = false }
      schedule(45000)
    },
    menu() {
      const enabled = !busy && !closing && !installing
      return [
        {id:'updates-check',label:staged?'Install '+staged+'…':busy?'Checking Updates…':'Check for Updates…',enabled,click:()=>void check()},
        {id:'updates-auto',label:'Automatically Download Updates',type:'checkbox',checked:automatic,
          enabled:enabled && available,click:()=>void toggle()}
      ]
    },
    check, toggle,
    cancelClose() { closing = false; refresh() },
    afterClose() {
      if (!closing || !staged) return false
      closing=false
      installing=true
      try { lockWindow(); engine.quitAndInstall(false,true) } catch { failure() }
      return true
    }
  }
}

module.exports = {createUpdates,channel}
