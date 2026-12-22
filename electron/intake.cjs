const fs=require('node:fs/promises')
const path=require('node:path')
const {constants}=require('node:fs')
const extensions=['html','htm','docx','pdf','xlsx','ods','json','jsonl','ndjson']
async function readImport(file){
  const extension=path.extname(file).slice(1).toLowerCase()
  if(!extensions.includes(extension))throw Error('Choose HTML, DOCX, PDF, XLSX, ODS, JSON or JSONL.')
  const real=await fs.realpath(file)
  const handle=await fs.open(real,constants.O_RDONLY|constants.O_NONBLOCK)
  try{
    const stat=await handle.stat()
    if(!stat.isFile()||!stat.size||stat.size>24*1024*1024) throw Error('Choose a non-empty local file up to 24 MiB.')
    const bytes=new Uint8Array(stat.size)
    let offset=0
    while(offset<stat.size){
      const read=await handle.read(bytes,offset,stat.size-offset,offset)
      if(!read.bytesRead) throw Error('Incomplete read. Retry with a stable local copy.')
      offset+=read.bytesRead
    }
    if(Buffer.from(bytes.subarray(0,8)).toString('hex')==='d0cf11e0a1b11ae1')
      throw Error('Encrypted or legacy Office file. Save an unlocked DOCX or XLSX copy in the original application.')
    const after=await handle.stat()
    if(after.size!==stat.size||after.ctimeMs!==stat.ctimeMs) throw Error('File changed during import. Retry.')
    return {bytes,extension,path:real}
  }finally{await handle.close()}
}
async function protectOrigin(target,origin){
  if(!origin)return
  const info=async file=>fs.stat(file).catch(e=>{if(e.code!=='ENOENT')throw e})
  const [a,b]=await Promise.all([info(target),info(origin)])
  if(path.resolve(target)===origin||(a&&b&&a.dev===b.dev&&a.ino===b.ino))
    throw Error('FORMAT: Original protected. Save the imported draft under a new name.')
}
module.exports={extensions,readImport,protectOrigin}
