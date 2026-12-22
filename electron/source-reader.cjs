const {randomUUID,X509Certificate}=require('node:crypto')
const fs=require('node:fs/promises')
const path=require('node:path')
const {Worker}=require('node:worker_threads')
const {requireLocal}=require('./files.cjs')

const sourceExtensions=['db','sqlite','sqlite3','parquet']
const isSource=file=>sourceExtensions.includes(path.extname(file).slice(1).toLowerCase())
function createSourceReader(profile){
  const permitted=new Set()
  let running,connection,expiry
  function disconnect(id){
    if(connection && (!id||connection.id===id)){
      clearTimeout(expiry)
      connection=undefined
      cancel()
    }
  }
  function connect(input){
    const {engine,host,port,database,user,password,ca='',schema='public'}=input
    if(!['postgres','mysql'].includes(engine)||typeof host!=='string'||host.length>253||
      !/^[a-zA-Z0-9.-]+$/.test(host)||!/[A-Za-z]/.test(host)||!Number.isSafeInteger(port)||port<1||port>65535||
      ![database,user,password,schema].every(v=>typeof v==='string'&&v.length>0&&v.length<=1024&&!v.includes('\0')))
      throw Error('Choose a DNS hostname, port, database and login. IP addresses and connection URLs are not accepted.')
    if(typeof ca!=='string'||ca.length>262144||ca&&(!ca.startsWith('-----BEGIN CERTIFICATE-----')||ca.includes('PRIVATE KEY')))
      throw Error('Use a public CA certificate only.')
    if(ca){try{new X509Certificate(ca)}catch{throw Error('Invalid CA certificate.')}}
    disconnect()
    const id='server:'+randomUUID()
    connection={id,config:{engine,host,port,database,user,password,ca,schema}}
    expiry=setTimeout(()=>disconnect(id),300000)
    expiry.unref()
    return id
  }
  function cancel(){
    running?.stop('Preview cancelled.')
  }
  function allow(file){
    if(!isSource(file))return
    if(permitted.size>=128)permitted.delete(permitted.values().next().value)
    permitted.add(file)
  }
  function request(file,options){
    const server=connection&&file===connection.id?connection.config:undefined
    if(!server&&file.startsWith('server:'))throw Error('Connection expired. Disconnect and reconnect to the server.')
    if(!server&&!permitted.has(file))throw Error('Select this file again using Import.')
    cancel()
    return new Promise((resolve,reject)=>{
      let worker,timer
      function finish(message,value){
        if(running?.stop!==finish)return
        running=undefined
        clearTimeout(timer)
        if(worker){if(worker.kill)worker.kill();else void worker.terminate()}
        if(message)reject(Error(message))
        else resolve(value)
      }
      running={stop:finish}
      timer=setTimeout(()=>finish('Preview timed out. Try an earlier range, fewer columns or a smaller local copy.'),20000)
      async function start(){
        let real=''
        if(!server){
        const [canonical,home]=await Promise.all([fs.realpath(file),fs.realpath(profile)])
        real=canonical
        const relative=path.relative(home,real)
        if(!relative || (!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative)) ||
          real.split(path.sep).includes('studio-secure-v1') || /^studio-session\.sqlite$/i.test(path.basename(real)))
          throw Error('Hearth profile data cannot be imported.')
        if(!isSource(real)||path.extname(real).toLowerCase()!==path.extname(file).toLowerCase()||
          (await fs.lstat(file)).isSymbolicLink())throw Error('Choose the original local file instead of a shortcut.')
        await requireLocal(path.dirname(real))
        }
        if(running?.stop!==finish)return
        const entry=path.join(__dirname,'source-worker.bundle.cjs')
        const input={file:real,options,server}
        if(process.versions.electron){
          // A synchronous locked SQLite statement must never block the app
          // or outlive cancellation. Do not pass provider credentials.
          const {utilityProcess}=require('electron')
          worker=utilityProcess.fork(entry,[],{serviceName:'Hearth data preview',stdio:'ignore',
            env:{},execArgv:['--max-old-space-size=160']})
          worker.once('spawn',()=>{if(running?.stop===finish)worker.postMessage(input)})
        }else{
          worker=new Worker(entry,{workerData:input,env:{},resourceLimits:{maxOldGenerationSizeMb:160,maxYoungGenerationSizeMb:24}})
        }
        worker.once('message',msg=>finish(msg.error,msg.result))
        worker.once('error',()=>finish('Reader stopped. Check the file or choose a smaller range.'))
        worker.once('exit',()=>finish('Reader exited before completing the preview.'))
      }
      start().catch(e=>finish(e.code?'Check local file access and try again.':e.message))
    })
  }
  return {allow,request,cancel,connect,disconnect,reset(){disconnect();cancel();permitted.clear()}}
}
module.exports={createSourceReader,isSource,sourceExtensions}
