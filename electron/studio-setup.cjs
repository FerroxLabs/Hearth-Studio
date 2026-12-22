// For clients whose turn may end before pairing finishes. Start only the
// bundled command last offered by Hearth. The renderer supplies no command,
// environment or code. This process has no file operation to replay.
const {spawn}=require('node:child_process')
const {createInterface}=require('node:readline')
function createSetup(){
  let offered,active
  function offer(config){
    offered={config:structuredClone(config),until:Date.now()+300000}
    return config
  }
  function stop(){
    offered=undefined
    active?.finish('ended')
  }
  function pair(id,isRemembered){
    if(active||!offered||offered.until<=Date.now()||offered.config.args[2]!==id)
      throw Error('Copy a new configuration to start local setup.')
    const {config}=offered
    offered=undefined
    return new Promise(resolve=>{
      const child=spawn(config.command,config.args,{env:{...config.env,PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'},stdio:['pipe','pipe','ignore']})
      const lines=createInterface({input:child.stdout})
      const send=frame=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...frame})+'\n')
      const session=active={finish}
      const timer=setTimeout(()=>finish('ended'),160000)
      function finish(status){
        if(active!==session)return
        active=undefined
        clearTimeout(timer)
        lines.close()
        child.stdin.end()
        resolve(status)
      }
      const end=()=>finish('ended')
      child.once('error',end)
      child.once('exit',end)
      child.stdin.on('error',end)
      let initialized=false
      lines.on('line',line=>{
        if(active!==session)return
        try{
          const {id:reply,result}=JSON.parse(line)
          if(!initialized&&reply===1&&result?.capabilities?.experimental?.hearth?.studio===2){
            initialized=true
            send({method:'notifications/initialized'})
            send({id:2,method:'tools/call',params:{name:'studio_status',arguments:{}}})
          }else if(initialized&&reply===2&&JSON.parse(result.content[0].text).status==='ready'){
            finish(isRemembered(id)?'remembered':'temporary')
          }else end()
        }catch{end()}
      })
      send({id:1,method:'initialize',params:{protocolVersion:'2025-06-18',clientInfo:{name:'Hearth local setup',version:'1'},capabilities:{}}})
    })
  }
  return {offer,stop,pair}
}
module.exports={createSetup}
