import type { Doc, Snapshot } from './shell-types'

// Only clean tabs enter this bounded history. For large saved files keep
// their verified disk identity rather than the text, undo and redo buffers.
type ClosedTab = { id:string; path:string|null; snapshot:Doc } |
  Pick<Doc,'id'|'name'|'mode'|'kind'|'encoding'|'revision'|'importOrigin'> & { path:string; token:string }

export function closedTab(item:Doc, snapshot:(doc:Doc)=>Doc):ClosedTab {
  const {id,name,path,token,mode,kind,encoding,revision,importOrigin}=item
  const size=item.text.length+item.undo.reduce((n,s)=>n+s.length,0)+item.redo.reduce((n,s)=>n+s.length,0)
  if(path && token && item.text===item.saved && item.status==='Saved' && size>1024*1024)
    return {id,name,path,token,mode,kind,encoding,revision,importOrigin}
  return {id,path,snapshot:snapshot(item)}
}

export async function reopenTab(item:ClosedTab, read:(file:string,encoding:string)=>Promise<Snapshot>):Promise<Doc>{
  if('snapshot' in item)return item.snapshot
  let file:Snapshot
  try { file=await read(item.path,item.encoding) }
  catch { throw Error('Could not reopen '+item.name+'. Check its location and permissions before opening it again.') }
  if(file.path!==item.path || file.token!==item.token || file.encoding!==item.encoding)
    throw Error(item.name+' changed on disk. Use Open to review the current version.')
  return {...item,text:file.text,saved:file.text,savedRevision:item.revision,status:'Saved',undo:[],redo:[]}
}
