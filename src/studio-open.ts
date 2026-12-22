import {dirty,type Doc,type Snapshot,type StudioOpenRequest} from './shell-types'

interface EditorState {
  docs:Doc[]
  busy:boolean
  activeId:string
  navigation:number
}

export async function showStudioTab(request:StudioOpenRequest,ui:{
  state():EditorState
  read(id:string):Promise<Snapshot|null>
  select(snapshot:Snapshot):string
  mounted(id:string):Promise<boolean>
  ack(id:string,status:'opened'|'conflict'|'unavailable',token?:string):Promise<boolean>
}){
  const {id,deadline}=request
  const current=()=>Date.now()<deadline&&!ui.state().busy
  const unavailable=()=>ui.ack(id,'unavailable')
  const conflict=()=>ui.ack(id,'conflict')
  const initial=ui.state()
  if(!current())return unavailable()
  const snapshot=await ui.read(id)
  if(!snapshot||!current()||initial.navigation!==ui.state().navigation)return unavailable()
  const matches=(tab:Doc)=>!dirty(tab)&&tab.token===snapshot.token&&tab.text===snapshot.text
  const existing=ui.state().docs.filter(d=>d.path===snapshot.path)
  if(existing.length>1||existing.some(tab=>!matches(tab)))return conflict()
  const selected=ui.select(snapshot)
  if(!await ui.mounted(selected)||!current())return unavailable()
  const state=ui.state()
  if(state.activeId!==selected)return unavailable()
  const tab=state.docs.find(d=>d.id===selected&&d.path===snapshot.path)
  if(!tab||!matches(tab))return conflict()
  return ui.ack(id,'opened',tab.token)
}
