// OAuth and the Drive export run only in the user's system browser. The
// application receives one bounded snapshot, never an OAuth bearer token.
const http=require('node:http')
const {randomBytes}=require('node:crypto')
const origin='http://127.0.0.1:47631'
const limit=10*1024*1024

function browserImport(){
  const nonce=location.hash.slice(1)
  history.replaceState(null,'','/')
  const status=document.getElementById('status'),start=document.getElementById('open')
  const post=(route,data)=>fetch('/'+route,{method:'POST',body:data,headers:{'X-Hearth':nonce},credentials:'omit',redirect:'error'})
  const cancel=document.getElementById('cancel')
  const scope='https://www.googleapis.com/auth/drive.file'
  let config,active,stopped=false,attempt=0,pickerReady=false
  let expiry, picker, transfer
  function expire(){
    if(stopped)return
    stop()
    status.textContent='This import has closed. Return to Hearth, click Connect Google and use the new browser tab.'
    start.textContent='Import closed'
    start.disabled=cancel.disabled=true
  }
  async function progress(stage){
    try{return (await post('progress/'+stage,'')).ok}catch{return false}
  }
  function clear(){
    if(active)active.access_token=''
    active=undefined
    transfer?.abort()
    transfer=undefined
    const old=picker
    picker=undefined
    try{old?.setVisible(false)}catch{}
  }
  function stop(){
    stopped=true
    clearTimeout(expiry)
    attempt++
    clear()
  }
  window.addEventListener('pagehide',stop)
  function fail(message){
    attempt++
    clear()
    if(stopped)return
    status.textContent=message
    start.textContent=pickerReady?'Try Google again':'Sign in and choose a file'
    start.disabled=!pickerReady
    void progress('retry')
    cancel.disabled=false
  }
  const sdkFailure=()=>{
    if(pickerReady||stopped)return
    fail('Cannot start Google Picker. Close this tab, check your connection and restart the import in Hearth.')
  }
  const load=async()=>{
    try{
      const response=await post('setup','')
      if(!response.ok)return expire()
      config=await response.json()
      expiry=setTimeout(expire,Math.max(0,config.expiresAt-Date.now()))
      if(stopped)return
      if(!window.gapi||!window.google?.accounts?.oauth2)throw Error()
      const loading=attempt
      gapi.load('picker',{
        callback:()=>{
          if(stopped||loading!==attempt)return
          if(!google.picker?.PickerBuilder||!google.picker?.DocsView)return sdkFailure()
          pickerReady=true
          start.disabled=false
          status.textContent='Choose one Google document or spreadsheet. A copy will be sent to your local Hearth window.'
        },
        onerror:sdkFailure,timeout:15000,ontimeout:sdkFailure
      })
    }catch{sdkFailure()}
  }
  start.onclick=()=>{
    if(stopped||!pickerReady||start.disabled)return
    const current=++attempt
    const isCurrent=()=>!stopped&&current===attempt
    const authFailure=()=>{if(isCurrent())fail('Sign-in stopped. Allow the Google popup and try again. If Google showed a 403, choose the account invited to test Hearth Studio.')}
    start.disabled=true
    start.textContent='Signing in…'
    status.textContent='Choose your account in the Google popup.'
    void progress('signin')
    let authenticated=false
    try{
      const client=google.accounts.oauth2.initTokenClient({
        client_id:config.client,scope,prompt:'select_account',
        include_granted_scopes:false,
        error_callback:()=>{if(!authenticated)authFailure()},
        callback:async result=>{
          if(!isCurrent()||authenticated){
            if(result&&result!==active)result.access_token=''
            return
          }
          active=result
          if(!result?.access_token||result.error)return fail('Google did not authorize access. Choose the Google account invited to test Hearth Studio and try again.')
          if(typeof result.scope!=='string'||!result.scope.split(/\s+/).includes(scope))return fail('Google did not grant access to selected files. Try again and allow that permission.')
          authenticated=true
          status.textContent='Signed in. Opening the file picker…'
          start.textContent='Choose one file…'
          const connected=await progress('picker')
          if(!isCurrent())return
          if(!connected)return expire()
          const types={'application/vnd.google-apps.document':'text/markdown',
            'application/vnd.google-apps.spreadsheet':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}
          try{
            const view=new google.picker.DocsView().setMimeTypes(Object.keys(types).join(','))
            let selected=false
            picker=new google.picker.PickerBuilder().setAppId(config.project).setDeveloperKey(config.key)
              .setOAuthToken(result.access_token).addView(view).setCallback(async event=>{
                if(!isCurrent()||selected)return
                if(event.action===google.picker.Action.CANCEL)return fail('No file selected.')
                if(event.action!==google.picker.Action.PICKED)return
                selected=true
                const file=event.docs?.[0]
                if(!file||!Object.hasOwn(types,file.mimeType)||!/^[a-zA-Z0-9_-]+$/.test(file.id))return fail('Choose a native Google Doc or Sheet.')
                try{
                  const doc=types[file.mimeType]==='text/markdown'
                  status.textContent=doc?'Google Doc selected. Preparing a Markdown copy…':'Google Sheet selected. Preparing an Excel copy…'
                  start.textContent='Preparing copy…'
                  const accepted=await progress(doc?'doc':'sheet')
                  if(!isCurrent())return
                  if(!accepted)return expire()
                  transfer=new AbortController()
                  const mime=types[file.mimeType]
                  const response=await fetch('https://www.googleapis.com/drive/v3/files/'+file.id+'/export?mimeType='+encodeURIComponent(mime),
                    {signal:transfer.signal,headers:{Authorization:'Bearer '+result.access_token},redirect:'error',credentials:'omit'})
                  if(!isCurrent())return
                  if(!response.ok)return fail('Google could not export this file (HTTP '+response.status+'). Check download permission and the 10 MB limit, then try again.')
                  const blob=await response.blob()
                  if(!isCurrent())return
                  if(!blob.size)return fail('This export is empty. Choose a file with content.')
                  if(blob.size>config.limit)throw Error()
                  status.textContent='Google export complete. Sending the copy to Hearth…'
                  start.textContent='Sending to Hearth…'
                  const ready=await progress('transfer')
                  if(!isCurrent())return
                  if(!ready)return expire()
                  cancel.disabled=true
                  const ext=mime==='text/markdown'?'md':'xlsx'
                  const sent=await post('snapshot/'+ext+'/'+encodeURIComponent((file.name||'Imported').slice(0,160)),blob)
                  if(!sent.ok)return fail('Hearth could not accept this copy. Start a new import in Hearth.')
                  if(!isCurrent())return
                  stop()
                  status.textContent='Ready for review in Hearth. Close this tab and return to the app.'
                  start.hidden=cancel.hidden=true
                  config=null
                }catch{if(isCurrent())fail(cancel.disabled?'The copy could not reach Hearth. Reconnect in Hearth and use the newly opened tab.':'Could not export this file. Check download permission and the 10 MB limit, or restart the import.')}
              }).build()
            status.textContent='Signed in. Select one Doc or Sheet in the Google picker and confirm your choice.'
            picker.setVisible(true)
          }catch{if(isCurrent())fail('Cannot open Google Picker. Check your connection and try again.')}
        }
      })
      client.requestAccessToken()
    }catch{authFailure()}
  }
  cancel.onclick=async()=>{
    stop()
    start.disabled=cancel.disabled=true
    await post('cancel','').catch(()=>{})
    status.textContent='Import stopped. Close this tab.'
  }
  document.addEventListener('DOMContentLoaded',load,{once:true})
}
function page(){
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Choose a file · Hearth</title>
  <meta name="referrer" content="strict-origin"><meta name="viewport" content="width=device-width">
  <style>body{background:#f2f6f7;color:#203043;font:17px/1.5 system-ui}main{max-width:35em;margin:12vh auto;padding:2em;background:white;border-radius:15px}h1{font-size:1.6em}button{padding:10px 16px;font:inherit;border:none;border-radius:8px;cursor:pointer}#open{background:#246d63;color:white}button:disabled{opacity:.6}small{display:block;margin-top:2em}</style>
  <main><strong>Hearth Studio</strong><h1>Import from Google Drive</h1>
  <p><strong>Test access</strong> · Sign in with the Google account invited to test Hearth Studio. If Google shows “Access blocked”, close that popup and choose the invited account.</p>
  <p id="status" role="status" style="font-weight:600;color:#17574e">Starting Google Picker…</p>
  <button id="open" disabled>Sign in and choose a file</button> <button id="cancel">Cancel</button>
  <small>Hearth requests access to files you choose with this app. Only one snapshot is imported. No changes are sent back. Google may retain the app grant until you remove it in your Google account.</small></main>
  <script defer src="https://accounts.google.com/gsi/client"></script><script defer src="https://apis.google.com/js/api.js"></script>
  <script>(${browserImport.toString()})()</script></html>`
}
function createGoogleImport(openExternal,notify=()=>{}){
  const stages=new Set(['signin','picker','doc','sheet','transfer','retry'])
  let cancel
  function start({client,key}){
    if(!/^[0-9]+[-a-z0-9]*\.apps\.googleusercontent\.com$/i.test(client)||typeof key!=='string'||!/^AIza[\w-]{30,64}$/.test(key))
      throw Error('Check the Google web client ID and restricted Picker API key.')
    cancel?.()
    const nonce=randomBytes(32).toString('hex')
    return new Promise((resolve,reject)=>{
      let finished=false,uploading=false
      const expiresAt=Date.now()+300000
      function finish(error,result){
        if(finished)return
        finished=true
        clearTimeout(timer)
        cancel=undefined
        server.close()
        server.closeIdleConnections()
        if(error){server.closeAllConnections();reject(Error(error))}
        else resolve(result)
      }
      const server=http.createServer(async(req,res)=>{
        res.setHeader('Cache-Control','no-store')
        res.setHeader('Referrer-Policy','strict-origin')
        res.setHeader('X-Frame-Options','DENY')
        res.setHeader('X-Content-Type-Options','nosniff')
        const refuse=()=>{res.writeHead(403);res.end()}
        if(finished||req.headers.host!=='127.0.0.1:47631')return refuse()
        if(req.method==='GET'&&req.url==='/'){
          res.setHeader('Content-Type','text/html; charset=utf-8')
          return res.end(page())
        }
        if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-hearth']!==nonce)return refuse()
        if(req.url==='/setup'){
          res.setHeader('Content-Type','application/json')
          return res.end(JSON.stringify({client,key,project:client.match(/^\d+/)[0],limit,expiresAt}))
        }
        if(req.url.startsWith('/progress/')){
          const stage=req.url.slice('/progress/'.length)
          if(!stages.has(stage)||uploading||Date.now()>=expiresAt)return refuse()
          notify(stage)
          res.writeHead(204)
          return res.end()
        }
        if(req.url==='/cancel'){res.end();return finish(null,null)}
        const match=req.url?.match(/^\/snapshot\/(md|xlsx)\/([^/?]+)$/)
        if(!match||uploading||Number(req.headers['content-length'])>limit)return refuse()
        uploading=true
        try{
          const name=decodeURIComponent(match[2]).replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').slice(0,160)
          const chunks=[]
          let size=0
          for await(const chunk of req){
            size+=chunk.length
            if(size>limit)throw Error()
            chunks.push(chunk)
          }
          if(finished||!size||!name)throw Error()
          const bytes=Buffer.concat(chunks)
          if(match[1]==='md'){
            if(new TextDecoder('utf8',{fatal:true}).decode(bytes).includes('\0'))throw Error()
          }else if(bytes.length<4||bytes.readUInt32LE(0)!==0x04034b50)throw Error()
          res.end()
          finish(null,{name:name+'.'+match[1],extension:match[1],bytes:new Uint8Array(bytes)})
        }catch{uploading=false;refuse()}
      })
      const timer=setTimeout(()=>finish('Google import expired. Start again.'),300000)
      cancel=()=>finish('Google import closed.')
      server.on('error',()=>finish('Cannot open the local Google connection on port 47631. Close other imports and retry.'))
      server.listen(47631,'127.0.0.1',()=>{
        if(!finished)openExternal(origin+'/#'+nonce).catch(()=>finish('Could not open the system browser.'))
      })
    })
  }
  return {start,close:()=>cancel?.()}
}
module.exports={createGoogleImport}
