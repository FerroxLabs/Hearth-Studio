const path=require('node:path')
const fs=require('node:fs')

function runtime(profile,app) {
  if(process.platform!=='darwin')return
  const root=path.resolve(__dirname,'..')
  const base=path.join(app.isPackaged?process.resourcesPath:path.basename(root)==='app.asar'?path.dirname(root):root,'mcp-runtime')
  const adapter=path.join(base,'murage-stdio.cjs')
  const executable=file=>{
    try{fs.accessSync(file,fs.constants.X_OK);return fs.statSync(file).isFile()}catch{return false}
  }
  const command=['/opt/homebrew/bin/node','/usr/local/bin/node'].find(executable)
  if(!command||!fs.existsSync(adapter)||!executable(path.join(base,'murage-pairing')))return {profile}
  return {profile,command,adapter,jobAdapter:path.join(base,'hearth-mcp.cjs')}
}
module.exports={runtime}
