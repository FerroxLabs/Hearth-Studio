import type { VaultIndex } from './vault-resolve';
export type Mode = 'Write' | 'Source' | 'Read' | 'Table' | 'Chart';
export interface Snapshot { linkIdentity?:string; path: string; text: string; token: string; encoding: string }
export interface Entry { line?: number; excerpt?: string; path: string; name: string; kind: string; size: number; mtime: number }
export interface Doc {
  id: string; name: string; path: string | null; text: string; kind: string;
  importOrigin?:string; linkIdentity?:string; token?: string; encoding: string; revision: number; savedRevision: number;
  saved: string; mode: Mode; status: string; undo: string[]; redo: string[];
}
export interface AgentApproval {
  requestId?:string; grantId: string; client: string; docId: string; revision: number; start: number; end: number;
}
export interface Proposal { verifyFiles?:()=>Promise<void>; agentApproval?: AgentApproval; id: string; revision: number; text: string; actor: string; source: string; reason: string; dependencies?: {id: string; revision: number}[]; validate?: () => boolean; onApplied?: () => void; onDeclined?:()=>void; onUndone?:()=>void }
export interface Note { id: string; revision: number; text: string; source: string }
export interface Checkpoint { revision: number; text: string; label: string }
export interface Session {
  docs: Doc[]; activeId: string; folder: string;
  preferences: Record<string, { navigation: boolean; copilot: boolean }>;
  notes: Note[]; checkpoints: Record<string, Checkpoint[]>;
}
export type FileTone='default'|'plain'|'formal'|'friendly'
export type FileLocale='default'|'en-GB'|'en-US'
export interface SavedTurn {
  turnId:string;when:number;answer:string;question?:string;quotes:string[];provider:string;model:string
}
export interface ReportReceipt {
  period:string;amount:number;count:number;totalCount:number;unit:string;when:string;digest:string
  revision:number;sourceHash:string
}
export interface KeptState {
  receipts?:ReportReceipt[]
  pivot?:import('./data/pivot').PivotBaseline
  rangePolicy?:import('./data/pivot-range').RangePolicy
  rangeSourceCount?:number
  turns?:SavedTurn[];title?:string;locale?:FileLocale;tone?:FileTone;upgradeRequired?:boolean
  state:'checking'|'cancelled'|'unavailable'|'none'|'current'|'changed'|'detached'
  id?:string; when?:number; generation?:number; changed?:number[]|null
  locations?:{title:string;line:number}[]
  question?:string; method?:import('./pilot/scalar-check').SavedMethod
  answer?:string; quotes?:string[]; model?:string; provider?:string
}
export interface HistoryEntry {
  handle:string;canReconnect:boolean;kind:'Method'|'Conversation';title:string;when:number;code:string
}
export interface DataSourcePreview {
  path:string;token:string;tables:string[];table?:string;count:number;order?:string;bytesRead?:number;problem?:string;recommended?:number
  fields:{name:string;type:string;blocked:boolean}[]
  sample?:string[][];warnings?:string[];matched?:number;scanned?:number;text?:string;proof?:string
}
export type GoogleSnapshot={name:string;extension:'md'|'xlsx';bytes:Uint8Array}
export type AnchorSpan={kind:'term'|'decision';path:string;from:number;to:number}
export type ProjectAnchor=AnchorSpan & {id:string;when:number}
export type ProjectPick={path:string;status:import('./pilot/curated-evidence').Status;digest:string}
export type WritingChoice={locale:FileLocale;tone:FileTone}
export type WritingDefaults={generation:number;profile?:WritingChoice;vault?:WritingChoice}
export type SuggestionFlags={generation:number;profile:boolean;vault:boolean}
export interface StudioOpenRequest {id:string;deadline:number}
export interface Native {
  onStudioOpen?(callback:(request:StudioOpenRequest)=>void):()=>void
  readStudioOpen(id:string):Promise<Snapshot|null>
  ackStudioOpen(id:string,status:'opened'|'conflict'|'unavailable',token?:string):Promise<boolean>
  suggestionMutes(action:'check'|'mute'|'resume',input:{root?:string;generation?:number;scope?:'profile'|'vault';confirm?:true}):Promise<SuggestionFlags>
  checkLinkedFile(file:string,token:string,identity:string):Promise<boolean>
  writingDefaults?(action:'reveal'|'save'|'forget'|'validate',input:{
    root?:string;generation?:number;scope?:'profile'|'vault';choice?:WritingChoice;confirm?:true
  }):Promise<WritingDefaults>
  projectSources?(action:'check'|'resume'|'keep'|'forget'|'addAnchor'|'removeAnchor',input:{
    root:string;generation?:number;picks?:ProjectPick[];confirm?:true;cascade?:true;upgrade?:true
    anchor?:AnchorSpan;expected?:string;anchorId?:string;expiresAt?:number
  }):Promise<{state:'none'|'saved'|'changed'|'unavailable';generation:number;picks?:ProjectPick[];inventoryChanged?:boolean;upgradeRequired?:boolean;anchors?:ProjectAnchor[]}>
  onGoogleProgress?(callback:(stage:string)=>void):()=>void
  googleReady():Promise<boolean>
  googleImport():Promise<GoogleSnapshot|null>
  cancelGoogle():Promise<void>
  connectSource(config:Record<string,unknown>):Promise<string>
  disconnectSource(id:string):Promise<void>
  sourcePreview(file:string,options:Record<string,unknown>):Promise<DataSourcePreview>
  cancelSource():Promise<void>

  manageHistory?(action:'list'|'close'|'remove'|'reconnect',input:Record<string,unknown>):Promise<{lease:string;entries:HistoryEntry[]}|{done:true}|null>
  onHistoryChanged?(callback:()=>void):()=>void;
  keptWork?(action:'recordSnapshot'|'append'|'configure'|'removeTurn'|'clear'|'check'|'replace'|'keep'|'resume'|'forget',input:Record<string,unknown> & {publication?:boolean}):Promise<KeptState>
  vault?: {
    open(): Promise<VaultIndex | null>;
    refresh(): Promise<VaultIndex>;
    move(plan:{root:string;inventory:{path:string;digest?:string}[];source:Snapshot;destination:string;repairs:{snapshot:Snapshot;text:string}[]}):Promise<{id:string;destination:string}>;
    close(): Promise<void>;
    read(path: string): Promise<Snapshot>;
    evidence(root:string,path:string,digest:string): Promise<string>;
    discover(root:string,query:string): Promise<{hits:{path:string;reason:'Property'|'Text'}[];more:boolean;skipped:number}>;
    cancelDiscovery(): Promise<void>;
    preview(path: string): Promise<string>;
    image(path: string): Promise<string>;
  };
  openExternal(url: string): Promise<void>;
  openRelative(docPath: string, href: string): Promise<Snapshot>;
  intake(paths?:string[],force?:boolean):Promise<{file:string;convert:boolean}[]>;
  readImport(file:string):Promise<{bytes:Uint8Array;extension:string;path:string}>;
  open(paths?: string[], encoding?: string, mixed?:boolean): Promise<Snapshot[]>;
  read(path: string, encoding?: string): Promise<Snapshot>;
  save(input: { importOrigin?:string; sourcePath?: string; id: string; revision: number; path: string; text: string; token?: string; encoding?: string; as?: boolean; copy?: boolean; openTargets?: string[] }): Promise<Snapshot & {id: string; revision: number}>;
  publish(request: import('./data/export').DataPublication | {kind:import('./publish').PublishKind; name:string; html:string;links?:string[];agent?:{grantId:string;requestId:string}}): Promise<boolean>;
  attachImage(docPath:string, bytes:Uint8Array): Promise<string | null>;
  desktopCommand(command: string): Promise<void>;
  pickImage(path: string): Promise<string | null>;
  image(path: string, relative: string): Promise<string>;
  pickSave(path?: string): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  list(path: string): Promise<Entry[]>;
  search(path: string, query: string, regex?: boolean, matchCase?: boolean, id?: number): Promise<Entry[]>;
  cancelSearch(id: number): Promise<void>;
  rename(path: string, target: string, token?: string): Promise<Snapshot | string | void>;
  duplicate(path: string, target: string, token?: string): Promise<Snapshot | string | void>;
  trash(path: string, token?: string): Promise<boolean>;
  mkdir(path: string): Promise<void>;
  reveal(path: string): Promise<void>;
  copyPath(path: string): Promise<void>;
  recent(): Promise<string[]>;
  confirmRestore?(): Promise<string>;
  sessionLoad(): Promise<Partial<Session> | null>;
  sessionSave(session: Session, proof?: AgentApproval): Promise<void>;
  journal(doc: Doc): Promise<{ id: string; revision: number }>;
  journalRemove(id: string, revision?: number): Promise<void>;
  journalLoad(report: true, options?: { intendedHashes: true }): Promise<{drafts: Doc[]; skipped: string[]; intendedHashes?: Record<string,string>}>;
  journalLoad(): Promise<Doc[]>;
  onOpen(callback: (paths: string[]) => void): (() => void) | void;
  onSuspend?(callback:()=>void):()=>void;
  onCommand(callback: (id: string) => void): (() => void) | void;
  droppedPaths(files: File[]): string[];
  onSample?(callback: (folder: string, mainFile: string) => void): (() => void) | void;
  closeReady(): void;
  closeCancelled?(): void;
}
export const native = (window as unknown as {hearth: Native}).hearth;
export const leaf = (path: string) => path.split(/[\\/]/).pop() || path;
export const parent = (path: string) => path.replace(/[^\\/]+[\\/]?$/, '').replace(/[\\/]$/, '') || '/';
export const kindOf = (path: string) => path ? leaf(path).split('.').pop()?.toLowerCase() || 'txt' : 'md';
export const isMarkdown = (kind: string) => kind === 'md' || kind === 'markdown';
export const isData = (kind: string) => kind === 'csv' || kind === 'tsv';
export const defaultMode = (path: string): Mode => isMarkdown(kindOf(path)) ? 'Write' : isData(kindOf(path)) ? 'Table' : 'Source';
export const makeDocument = (snapshot?: Snapshot, name?: string): Doc => ({
  id: crypto.randomUUID(), path: snapshot?.path ?? null, name: snapshot ? leaf(snapshot.path) : name ?? 'Untitled.md',
  kind: kindOf(snapshot?.path ?? name ?? ''), text: snapshot?.text ?? '', saved: snapshot?.text ?? '', token: snapshot?.token, linkIdentity:snapshot?.linkIdentity,
  encoding: snapshot?.encoding ?? 'utf8', revision: 0, savedRevision: 0, status: snapshot ? 'Saved' : 'New document',
  mode: defaultMode(snapshot?.path ?? name ?? ''), undo: [], redo: []
});
export const dirty = (doc: Doc) => doc.text !== doc.saved || doc.status === 'Recovered';
