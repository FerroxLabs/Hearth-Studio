// Some .test.mjs files belong to Vitest and others to node:test.
// Exclude only files that will actually run under the Node runner.
const fs = require('node:fs')
const path = require('node:path')
const {spawnSync} = require('node:child_process')

const vitest = path.resolve(path.dirname(require.resolve('vitest/package.json')),require('vitest/package.json').bin.vitest)
const nodeFiles = fs.globSync('tests/**/*.{test,spec}.{cjs,mjs,js,ts,cts,mts}')
  .map(file => file.split(path.sep).join('/'))
  .filter(file => /(?:\bfrom\s+|\brequire\s*\(\s*|\bimport\s*)['"]node:test['"]/.test(fs.readFileSync(file,'utf8')))
  .sort()
const exclusions = nodeFiles.flatMap(file => ['--exclude',file])

function run(name,args) {
  const result = spawnSync(process.execPath,args,{stdio:'inherit'})
  if (result.status !== 0) {
    console.error(name,'failed:',result.error ?? result.signal ?? result.status)
    process.exitCode ||= result.status || 1
  }
}

module.exports = {vitest,exclusions,nodeFiles}
if (require.main === module) {
  run('Vitest',[vitest,'run',...exclusions,...process.argv.slice(2)])
  run('Node',['--test','--test-concurrency=1',...nodeFiles])
}
