// A Studio open has a single owner, window and expected on-disk revision.
// A queued IPC event is not an acknowledgement. The renderer must select
// the exact, clean tab and acknowledge its mounted editor before the deadline.
const {createHash,randomUUID}=require('node:crypto')
const files=require('./files.cjs')

function createStudioOpen({windowFor,checkFile,register,timeout=15000}){
  let pending
  function current(request){
    return request&&pending===request&&Date.now()<request.deadline&&
      !request.signal?.aborted&&request.window===windowFor()&&!request.window.isDestroyed()
  }
  function open(file,revision,signal){
    const window=windowFor()
    if(!window||window.isDestroyed()||pending||signal?.aborted)throw Error('STUDIO: Editor busy or unavailable.')
    return new Promise((resolve,reject)=>{
      const id=randomUUID(),deadline=Date.now()+timeout
      const contents=window.webContents
      const request=pending={id,file,revision,signal,deadline,window,finish}
      const abort=()=>finish('unavailable')
      const timer=setTimeout(abort,timeout)
      signal?.addEventListener('abort',abort,{once:true})
      contents.once('destroyed',abort)
      contents.once('render-process-gone',abort)
      contents.once('did-start-navigation',abort)
      function finish(status){
        if(pending!==request)return
        pending=undefined
        clearTimeout(timer)
        signal?.removeEventListener('abort',abort)
        contents.removeListener('destroyed',abort)
        contents.removeListener('render-process-gone',abort)
        contents.removeListener('did-start-navigation',abort)
        if(status==='opened')resolve({status,revision})
        else if(status==='conflict')reject(Error('STUDIO: The file changed or the editor has an unsaved version.'))
        else reject(Error('STUDIO: The editor could not confirm an active tab.'))
      }
      try{
        checkFile(file)
        if(window.isMinimized())window.restore()
        if(!window.isVisible())window.show()
        contents.send('hearth:studio-open',{id,deadline})
      }catch{abort()}
    })
  }

  async function read(id){
    const request=pending
    if(!current(request)||request.id!==id||request.reading)return null
    request.reading=true
    try{
      checkFile(request.file)
      const snapshot=await files.read(request.file)
      if(!current(request))return null
      checkFile(request.file)
      if(snapshot.path!==request.file||createHash('sha256').update(snapshot.token).digest('hex')!==request.revision){
        request.finish('conflict')
        return null
      }
      request.token=snapshot.token
      register(snapshot.path)
      return snapshot
    }catch{request.finish('unavailable');return null}
  }

  async function ack(id,status,token){
    const request=pending
    if(!current(request)||request.id!==id||request.deciding)return false
    request.deciding=true
    if(status!=='opened'){request.finish(status==='conflict'?'conflict':'unavailable');return false}
    if(!request.token||request.token!==token){request.finish('conflict');return false}
    try{
      await files.checked(request.file,request.token)
      if(!current(request))return false
      checkFile(request.file)
      if(!request.window.isVisible()||request.window.isMinimized()){request.finish('unavailable');return false}
    }catch{request.finish('conflict');return false}
    request.finish('opened')
    return true
  }
  return {open,read,ack,isOpening:file=>pending?.file===file}
}
module.exports={createStudioOpen}
