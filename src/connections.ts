import {resolveVaultLink,type VaultIndex,type VaultFile} from './vault-resolve'

export interface Edge {file:VaultFile; count:number; mutual:boolean; line:number; context:string; embed:boolean}
export interface Missing {target:string;line:number;ambiguous:boolean}
export interface Group {name:string;notes:VaultFile[];internal:number}
export interface GroupLink {from:string;to:string;count:number}

const folderOf=(file:VaultFile)=>file.relative.includes('/')?file.relative.split('/')[0]:'Vault root'
const sorted=(links:Map<string,Edge>)=>[...links.values()].sort((a,b)=>b.count-a.count||a.file.relative.localeCompare(b.file.relative))

function build(index:VaultIndex){
  const nodes=new Map(index.files.map(file=>[file.path,{file,incoming:new Map<string,Edge>(),outgoing:new Map<string,Edge>(),unresolved:[] as Missing[]}]))
  const groups=new Map<string,Group>()
  const edges=new Map<string,GroupLink>()
  let noteCount=0,linkCount=0,unresolvedCount=0
  for(const node of nodes.values()){
    const {file}=node
    if(file.kind!=='note')continue
    noteCount++
    const from=folderOf(file)
    let group=groups.get(from)
    if(!group){group={name:from,notes:[],internal:0};groups.set(from,group)}
    group.notes.push(file)
    for(const ref of file.links){
      const resolution=resolveVaultLink(index,file.path,ref.target)
      if(resolution.kind!=='found'){
        unresolvedCount++
        node.unresolved.push({target:ref.target,line:ref.line,ambiguous:resolution.kind==='ambiguous'})
        continue
      }
      const dest=nodes.get(resolution.file.path)!
      if(dest===node)continue
      const add=(map:Map<string,Edge>,other:VaultFile)=>{
        const previous=map.get(other.path)
        if(previous){previous.count++; previous.embed ||= ref.embed}
        else map.set(other.path,{file:other,count:1,mutual:false,line:ref.line,context:ref.context,embed:ref.embed})
      }
      add(node.outgoing,dest.file)
      add(dest.incoming,file)
      if(dest.file.kind!=='note')continue
      linkCount++
      const to=folderOf(dest.file)
      if(to===from){group.internal++;continue}
      const key=JSON.stringify([from,to])
      const edge=edges.get(key)
      if(edge)edge.count++
      else edges.set(key,{from,to,count:1})
    }
  }
  for(const node of nodes.values())for(const [path,out] of node.outgoing){
    const incoming=node.incoming.get(path)
    if(incoming)out.mutual=incoming.mutual=true
  }
  const network={folders:[...groups.values()].sort((a,b)=>b.notes.length-a.notes.length||a.name.localeCompare(b.name)),
    edges:[...edges.values()].sort((a,b)=>b.count-a.count),noteCount,linkCount,unresolvedCount}
  return {nodes,network}
}
const graphs=new WeakMap<VaultIndex,ReturnType<typeof build>>()
function graph(index:VaultIndex){
  let current=graphs.get(index)
  if(!current){current=build(index); graphs.set(index,current)}
  return current
}
export function vaultNetwork(index:VaultIndex){return graph(index).network}
export function connectionsFor(index:VaultIndex,path:string|null){
  const node=path?graph(index).nodes.get(path):undefined
  return {file:node?.file,incoming:node?sorted(node.incoming):[],outgoing:node?sorted(node.outgoing):[],unresolved:node?.unresolved??[]}
}

// One shortest path per reachable note, with each source location preserved.
type Step = {edge:Edge; incoming:boolean; source:VaultFile}
export function notePaths(index:VaultIndex, path:string, depth:1|2, direction:'incoming'|'outgoing'|'both'|'mutual') {
  const nodes=graph(index).nodes
  const visited=new Set([path])
  const routes:{file:VaultFile;steps:Step[]}[]=[]
  function visit(current:string, steps:Step[]) {
    const node=nodes.get(current)
    if(!node)return
    for(const incoming of [false,true]){
      if(incoming ? direction==='outgoing' : direction==='incoming')continue
      for(const edge of (incoming ? node.incoming : node.outgoing).values()){
        if(edge.file.kind!=='note'||visited.has(edge.file.path)||direction==='mutual'&&!edge.mutual)continue
        visited.add(edge.file.path)
        routes.push({file:edge.file, steps:[...steps,{edge,incoming,source:incoming?edge.file:node.file}]})
      }
    }
  }
  visit(path,[])
  if(depth===2)for(const route of routes.slice())visit(route.file.path,route.steps)
  return routes
}
