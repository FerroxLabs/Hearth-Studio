// Build-time public browser configuration only. Never package OAuth secrets.
const fs=require('node:fs')
const path=require('node:path')
const os=require('node:os')
const target=path.join(__dirname,'../electron/google-public.cjs')
const local=path.join(os.homedir(),'.config/hearth-studio/google-picker.txt')
let client=process.env.HEARTH_GOOGLE_WEB_CLIENT_ID,key=process.env.HEARTH_GOOGLE_PICKER_KEY
if(!client&&!key&&process.env.HEARTH_USE_LOCAL_GOOGLE==='1'&&fs.existsSync(local)){
  const values=fs.readFileSync(local,'utf8').trim().split(/\r?\n/)
  if(values.length!==2)throw Error('Expected only the web client ID and restricted browser key.')
  ;[client,key]=values
}
if((client||key)&&(!/^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(client)||!/^AIza[\w-]{35}$/.test(key)))
  throw Error('Invalid Google public build configuration.')
fs.writeFileSync(target,'module.exports='+JSON.stringify(client&&key?{client,key}:null)+'\n',{mode:0o600})
console.log(client?'Google Picker public configuration included':'Building without Google Picker')
