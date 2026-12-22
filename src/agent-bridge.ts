import type { Doc, Proposal } from './shell-types'

export interface Access {
  client: string
  docId: string
  revision: number
  start: number
  end: number
  actions: string[]
  expiresAt: number
  duration?:'manual'
}
export interface AgentRequest {
  id:string
  grantId:string
  sourceFree?:boolean
  automaticDraft?:boolean
  action:'draft'|'propose'|'prepare_export'
  format?:'html'|'pdf'|'docx'
  expiresAt?:number
  client:string
  docId:string
  revision:number
  start?:number
  end?:number
  expected?:string
  replacement?:string
  name?:string
  text?:string
}
export type DraftGrant = Pick<Access,'client'|'actions'|'expiresAt'|'duration'> & {id:string;revokeId?:string;name:string;grantType:'draft'}
export type StudioMode = 'full'|'supervised'|'read-only'
export interface StudioRoot {id:string;path:string}
export interface StudioIdentity {configId:string;fingerprint:string}
export interface StudioPolicy {
  mode:StudioMode
  folderIds:string[]
  remember:boolean
  reconnect:boolean
}
export interface StudioClient extends StudioIdentity {
  mode?:StudioMode
  roots:StudioRoot[]
  remember:boolean
  reconnect:boolean
}
export interface StudioStatus {
  toolCount:number
  saved:{id:string;name:string;running?:boolean;mode:StudioMode;roots:StudioRoot[];reconnect:boolean}[]
  history:{id:string;name:string;at:number;count:number;status:string;preserved?:string[];copies?:string[]}[]
  error?:string
}
export interface BridgeStatus {
  studio?:StudioStatus
  resumeListening?:boolean
  rememberedWaves?:string[]
  availabilityError?:string
  murage?:boolean
  enabled:boolean
  grants:((Access & {id:string;revokeId?:string;name:string;grantType?:'rows'})|DraftGrant)[]
  clients:{id:string;name:string;studio?:StudioClient;waves?:string[];shareUntil?:number;job?:boolean;jobStarted?:boolean;workspace?:boolean;connectionAccess?:boolean;needsRefresh?:boolean;jobId?:string;kind?:'draft'|'sources'|'comparison'|'custom';previewIds?:string[];previews?:number;review?:boolean;running?:string}[]
  waves?:string[]
  supportedWaves?:string[]
  pending:{id:string;name:string;until:number;studio?:StudioIdentity;workspace?:boolean}[]
  timings?:{client:string;label:string;at:number;durationMs?:number}[]
  activity:string[]
  command?:string
  endpoint?:string
}
export type WorkspaceScope = Access & {name:string;text:string;grantType?:'rows';projectionRows?:number[]}
export interface AgentBridge {
  studioTabs?(paths:string[]):Promise<void>
  pairStudioConfig(id:string):Promise<'remembered'|'temporary'|'ended'>
  studioConfig(name:string):Promise<unknown>
  pickStudioFolder():Promise<StudioRoot|null>
  authorizeStudio(client:string,policy:StudioPolicy):Promise<unknown>
  stopStudio(client:string):Promise<unknown>
  forgetStudio(id:string):Promise<unknown>
  rollbackStudio(id:string):Promise<unknown>
  stageDraft(client:string,until:number,minutes:number|'manual'):Promise<DraftGrant>
  setResumeListening(enabled:boolean):Promise<unknown>
  finishSharing(client:string,until:number):Promise<void>
  status():Promise<BridgeStatus>
  config(client:string,legacy?:boolean):Promise<unknown>
  endJob(client:string,jobId:string):Promise<unknown>
  approveWorkspace(client:string,jobId:string|undefined,scopes:WorkspaceScope[],draftMinutes?:number|'manual',previewIds?:string[]):Promise<unknown>
  jobConfig(client:string,workspace?:boolean):Promise<unknown>
  confirm(id:string,code:string,connectionAccess?:boolean):Promise<unknown>
  deny(id:string):Promise<unknown>
  disconnect(id:string):Promise<unknown>
  invalidate(id:string, revision:number|null):Promise<unknown>
  start(options?:{waves:string[];resumeListening?:boolean}):Promise<unknown>
  stop():Promise<unknown>
  grant(input:Access & {name:string,text:string,grantType?:'rows',shareUntil?:number}):Promise<unknown>
  revoke(id:string):Promise<unknown>
  canCreateDraft(id:string):Promise<boolean>
  approveImport(input:{jobId?:string;shareUntil?:number;client:string;format:string;summary:string;preview:string;expiresAt:number}):Promise<string>
  revokeImport(id:string):Promise<void>
  decision(requestId:string, status:'declined'|'applied'|'undone', revision?:number):Promise<boolean>
  onActivity(fn:(phase:string)=>void):()=>void
  onCancelled(fn:(id:string)=>void):()=>void
  onRevoked(fn:(id:string)=>void):()=>void
  onRequest(fn:(req:AgentRequest)=>void):()=>void
  reply(id:string,accepted:boolean):Promise<unknown>
}
export function bridge(){
  return (window as unknown as {hearth:{agent:AgentBridge}}).hearth.agent
}

export function authorized(request:AgentRequest,access:Access,doc:Doc,now:number) {
  return access.client===request.client && access.actions.includes(request.action)
    && access.expiresAt>now && access.docId===doc.id && doc.id===request.docId
    && doc.revision===access.revision && request.revision===doc.revision
}

export function agentEdit(doc:Doc,req:AgentRequest,access:Access):Proposal | null {
  if (!authorized(req,access,doc,Date.now()) || req.action!=='propose') return null
  const {start,end,expected,replacement}=req
  if(typeof start!=='number'||typeof end!=='number'||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)
      ||start<access.start||end>access.end||start>end||end>doc.text.length||typeof replacement!=='string'
      ||expected===replacement||doc.text.slice(start,end)!==expected) return null
  return {id:doc.id,revision:doc.revision,text:doc.text.slice(0,start)+replacement+doc.text.slice(end),
    actor:req.client,source:doc.name,reason:'Agent edit'}
}
