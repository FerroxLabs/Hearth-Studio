import asar from '@electron/asar'
import {strict as assert} from 'node:assert'
import {readFileSync, readdirSync} from 'node:fs'
import {createHash} from 'node:crypto'
import path from 'node:path'

const [output='release-2.0.0-beta.1',...extra] = process.argv.slice(2)
assert.ok(output.trim()&&!output.startsWith('-')&&!extra.length,'Usage: node tests/archives.mjs [output-directory]')
const expected = JSON.parse(readFileSync('package.json','utf8'))

const entries = ['dist','resources/Island weekend','resources/licenses','resources/icons','electron'].flatMap(dir=>readdirSync(dir,{recursive:true,withFileTypes:true})
  .filter(e=>e.isFile()).map(e=>path.join(e.parentPath,e.name).split(path.sep).join('/')))
assert.ok(entries.includes('dist/index.html')&&entries.includes('electron/preload.bundle.cjs'))
const targets = ['mac-arm64/Hearth Studio.app/Contents/Resources','win-unpacked/resources','linux-unpacked/resources']
for(const target of targets){
  const filename=path.join(output,target,'app.asar')
  const manifest=JSON.parse(asar.extractFile(filename,'package.json').toString('utf8'))
  for(const key of ['name','main','version'])assert.equal(manifest[key],expected[key],key+' mismatch in '+target)
  for(const item of entries)assert.ok(asar.extractFile(filename,item).equals(readFileSync(item)),item+' content mismatch in '+target)
  const digest=createHash('sha256').update(readFileSync(filename)).digest('hex')
  console.log('PASS',target,entries.length,'project assets match;',digest)
}
