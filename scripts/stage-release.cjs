// Never create, publish, delete or replace a release or an asset.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {createHash} = require('node:crypto')
const yaml = require('js-yaml')
const {version} = require('../package.json')
const {channel} = require('../electron/updates.cjs')
const repo = 'FerroxLabs/Hearth-Studio'
const track = channel(version)
const tag = 'v'+version
const platforms = {darwin:['mac-arm64','zip','-mac'],win32:['win-x64','exe',''],linux:['linux-x64','AppImage','-linux']}

function filesFor(platform,directory,stapled=false) {
  const [arch,ext,suffix]=platforms[platform]
  const base = 'Hearth-Studio-'+version+'-'+arch
  const name = base+'.'+ext
  const manifest = track+suffix+'.yml'
  const file = path.join(directory,manifest)
  const info = yaml.load(fs.readFileSync(file,'utf8'))
  assert.equal(info.version,version)
  assert.equal(info.path,name)
  const entry = info.files.find(f=>f.url===name)
  assert.ok(entry)
  function verify(asset) {
    assert.ok(/^[\w.-]+$/.test(asset.url))
    const bytes=fs.readFileSync(path.join(directory,asset.url))
    assert.equal(bytes.length,asset.size)
    assert.equal(createHash('sha512').update(bytes).digest('base64'),asset.sha512)
  }
  verify(entry)
  assert.equal(entry.sha512,info.sha512)
  const assets=[name]
  if (platform==='darwin') {
    if(stapled) {
      // A stapled DMG no longer has its original digest. Squirrel uses the
      // separately verified ZIP. Never ship stale DMG metadata or a stale blockmap.
      info.files=[entry]
      fs.writeFileSync(file,yaml.dump(info))
    }
    assets.push(base+'.dmg',name+'.blockmap')
  } else if (platform==='linux') {
    const sums='SHA256SUMS-linux-x64.txt'
    const expected=createHash('sha256').update(fs.readFileSync(path.join(directory,name))).digest('hex')
    assert.equal(fs.readFileSync(path.join(directory,sums),'utf8').trimEnd(),expected+'  '+name)
    assets.push(sums,sums+'.asc')
  } else assets.push(name+'.blockmap')
  for(const item of info.files)verify(item)
  assets.push(manifest)
  for(const asset of assets){
    const stat=fs.lstatSync(path.join(directory,asset))
    assert.ok(stat.isFile() && stat.size>0)
  }
  return assets
}

async function stage() {
  assert.equal(process.env.GITHUB_REPOSITORY,repo)
  assert.equal(process.env.GITHUB_REF,'refs/heads/main')
  assert.equal(process.env.GITHUB_EVENT_NAME,'workflow_dispatch')
  assert.ok(process.env.GH_TOKEN && track)
  const headers={Authorization:'Bearer '+process.env.GH_TOKEN,Accept:'application/vnd.github+json'}
  const api='https://api.github.com/repos/'+repo
  async function get(url){
    const response=await fetch(api+url,{headers,redirect:'error'})
    if (!response.ok)throw Error('GitHub read failed '+response.status)
    return response.json()
  }
  const draft=(await get('/releases?per_page=100')).find(r=>r.tag_name===tag)
  assert.ok(draft?.draft && draft.prerelease===(track==='beta'),'Expected matching existing draft')
  const directory=path.resolve('release-signed',version)
  const names=filesFor(process.platform,directory,process.platform==='darwin')
  assert.ok(!names.some(name=>draft.assets.some(a=>a.name===name)),'Refusing to overwrite an asset')
  for(const name of names){
    const current=await get('/releases/'+draft.id)
    assert.ok(current.draft && current.tag_name===tag && current.prerelease===(track==='beta'))
    assert.equal((await get('/commits/main')).sha,process.env.GITHUB_SHA,'main moved during signing')
    const response=await fetch('https://uploads.github.com/repos/'+repo+'/releases/'+draft.id+'/assets?name='+encodeURIComponent(name),{
      method:'POST',headers:{...headers,'Content-Type':'application/octet-stream'},redirect:'error',
      body:fs.readFileSync(path.join(directory,name))
    })
    if (!response.ok) throw Error('Draft attachment failed '+response.status)
    console.log('Staged',name)
  }
}
module.exports={filesFor}
if (require.main===module)stage().catch(error=>{console.error(error.message);process.exitCode=1})
