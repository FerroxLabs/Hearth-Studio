// Use once around a desktop test or sequential suite, including native smoke runs.
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { setTimeout: wait } = require('node:timers/promises')
const lock = '/tmp/desktop-test.lock'
const [command, ...args] = process.argv.slice(2)

async function run() {
  if (!command) throw Error('Expected a desktop test command.')
  let fd, child, interrupted
  const stop = signal => {
    interrupted = signal
    if (child && child.pid && child.exitCode === null) {
      try { process.kill(-child.pid, signal) } catch (error) {
        if (error.code !== 'ESRCH') console.error(error.message)
      }
    }
  }
  for (const signal of ['SIGINT','SIGTERM','SIGHUP']) process.on(signal, () => stop(signal))
  let reported = false
  while (fd === undefined) {
    if (interrupted) return 1
    try { fd = fs.openSync(lock, 'wx', 0o600) }
    catch (error) {
      if (error.code !== 'EEXIST') throw error
      if (!reported) console.log('Waiting for', lock)
      reported = true
      await wait(1000)
    }
  }
  const owner = fs.fstatSync(fd)
  try {
    fs.writeFileSync(fd, 'Hearth Studio ' + process.pid + '\n')
    console.log('Acquired', lock)
    return await new Promise((resolve, reject) => {
      child = spawn(command, args, {stdio:'inherit', detached:true})
      child.once('error', reject)
      child.once('close', code => resolve(interrupted ? 1 : (code ?? 1)))
    })
  } finally {
    try {
      const entry = fs.lstatSync(lock, {throwIfNoEntry:false})
      if (entry && entry.dev === owner.dev && entry.ino === owner.ino) {
        fs.unlinkSync(lock)
        console.log('Released', lock)
      }
    } finally { fs.closeSync(fd) }
  }
}
run().then(code => { process.exitCode = code }).catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
