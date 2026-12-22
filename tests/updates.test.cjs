const {test} = require('node:test')
const assert = require('node:assert/strict')
const {EventEmitter} = require('node:events')
const {createUpdates,channel} = require('../electron/updates.cjs')

function fixture(options={}) {
  const calls = [], responses = [...(options.responses || [])]
  const u = Object.assign(new EventEmitter(),{
    setFeedURL(info) { calls.push(['feed',info]) },
    async checkForUpdates() {
      calls.push('check')
      if (options.fail) throw Error('sensitive synthetic error')
      return {isUpdateAvailable:true,updateInfo:{version:options.next || '2.0.0-beta.2'}}
    },
    async downloadUpdate() { calls.push('download'); return ['/test/file'] },
    quitAndInstall() { calls.push('install') }
  })
  const controller = createUpdates({
    version:options.version || '2.0.0-beta.1',supported:options.supported??true,
    load:()=>u, ready:()=>true,refresh:()=>{},
    installing:()=>calls.push('lock'),close:()=>calls.push('request-close'), recover:()=>calls.push('recover'),
    records:{load:async()=>options.setting,store:async(k,v)=>calls.push([k,v])},
    prompt:async ({message})=>{calls.push(message);return {response:responses.shift()??1}},
    verifyDownload:options.verify
  })
  return {controller,calls,u}
}
test('release lanes reject unrelated versions',async()=>{
  assert.equal(channel('2.0.0'),'latest')
  assert.equal(channel('2.0.0-beta.1'),'beta')
  for(const value of ['2.0.0-rc.2','invalid','2.0.0-beta.foo'])assert.equal(channel(value),null)
  for(const [version,next] of [['2.0.0','2.1.0-beta.1'],['2.0.0','1.0.0'],['2.0.0-beta.1','2.0.0-beta.1'],['2.0.0-beta.1','2.0.0-alpha.3']]){
    const {controller,calls}=fixture({version,next,responses:[0,0]})
    await controller.check()
    assert.ok(!calls.includes('download'))
  }
})
test('offline by default, durable opt-in and disable',async()=>{
  const {controller,calls}=fixture({responses:[0]})
  await controller.start()
  await controller.check(false)
  assert.deepEqual(calls,[])
  await controller.toggle()
  assert.equal(controller.menu()[1].checked,true)
  await controller.toggle()
  assert.deepEqual(calls.slice(-2),[['automatic-updates','on'],['automatic-updates','off']])
  await controller.check(false)
  assert.ok(!calls.includes('check'))
})
test('unsupported builds never initialize the network client',async()=>{
  const {controller,calls}=fixture({supported:false,setting:'on'})
  await controller.start()
  await controller.check()
  assert.equal(controller.menu()[1].enabled,false)
  assert.equal(calls.length,1)
})
test('automatic download never installs on quit and supports postponement',async()=>{
  const {controller,calls,u}=fixture({setting:'on',responses:[1,0]})
  await controller.start()
  await controller.check(false)
  assert.equal(u.autoInstallOnAppQuit,false)
  assert.equal(u.allowDowngrade,false)
  assert.deepEqual(calls[0],['feed',{provider:'github',owner:'FerroxLabs',repo:'Hearth-Studio',channel:'beta'}])
  assert.ok(calls.includes('download'))
  assert.equal(controller.afterClose(),false)
  await controller.check()
  assert.equal(calls.at(-1),'request-close')
  controller.cancelClose()
  assert.equal(controller.afterClose(),false)
  assert.ok(!calls.includes('install'))
})
test('install follows explicit restart, after close approval only, and recovers on installer error',async()=>{
  const {controller,calls,u}=fixture({responses:[0,0]})
  await controller.check()
  assert.equal(calls.at(-1),'request-close')
  assert.ok(!calls.includes('install'))
  assert.equal(controller.afterClose(),true)
  assert.deepEqual(calls.slice(-2),['lock','install'])
  assert.equal(controller.afterClose(),false)
  u.emit('error',Error('synthetic'))
  assert.ok(calls.includes('recover'))
})
test('broken feed and invalid download signature fail closed without error details',async()=>{
  for(const opts of [{fail:true},{verify:async()=>{throw Error('sensitive synthetic error')}}]){
    const {controller,calls}=fixture({...opts,responses:[0,0]})
    await controller.check()
    assert.ok(!JSON.stringify(calls).includes('sensitive synthetic'))
    assert.ok(calls.includes('Could not complete the update.'))
    assert.equal(controller.afterClose(),false)
    assert.ok(!calls.includes('request-close'))
  }
})
