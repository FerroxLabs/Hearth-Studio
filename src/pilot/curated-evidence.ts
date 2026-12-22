// W6 evidence checks. Inputs are already authorized local projections. The
// caller supplies immutable revision tokens and independent search results.
// No index lookup, authorization, semantic inference or provider call here.
export type Status = 'canon' | 'hypothesis' | 'open question' | 'discarded'
type Passage = { from:number; to:number; status:Status }
type Style = 'concise' | 'formal' | 'conversational'
type Selection = {id:string; purpose:'evidence'|'style'}
type Note = {
  project:string
  collection:string
  id:string
  revision:string
  grant:string
  expiresAt:number
  indexed:boolean
  matched:boolean
} & (
  {purpose:'evidence'; text:string; passages:readonly Passage[]} |
  {purpose:'style'; tone:Style}
)
export interface EvidenceScope {
  project:string
  collection:string
  session:string
  open:boolean
  now:number
  notes:readonly Note[]
}

const unavailable = {state:'unavailable'} as const
const changed = {state:'changed'} as const
const statuses = new Set<Status>(['canon','hypothesis','open question','discarded'])
const tones = new Set<Style>(['concise','formal','conversational'])
const maxNotes=10000, maxSelected=64, maxPassages=128, maxLength=32000

function inventory(scope:EvidenceScope) {
  if (!scope.open || !scope.project || !scope.collection || !scope.session || !Number.isFinite(scope.now)) return
  const notes=new Map<string,Note>()
  for(const note of scope.notes){
    if(note.project!==scope.project || note.collection!==scope.collection || !note.grant ||
       !Number.isFinite(note.expiresAt) || note.expiresAt<=scope.now) continue
    if(!note.id || !note.revision || notes.has(note.id) || notes.size>=maxNotes)return
    notes.set(note.id,note)
  }
  return notes
}

// Retain only bindings. A later read must present the complete currently
// authorized inventory, even if the requested note IDs have not changed.
export function curateEvidence(initial:EvidenceScope,selected:readonly Selection[]) {
  const notes=inventory(initial)
  if(!notes || !selected.length || selected.length>maxSelected ||
      new Set(selected.map(s=>s.id)).size!==selected.length ||
      selected.some(s=>notes.get(s.id)?.purpose!==s.purpose))return ()=>unavailable
  const {project,collection,session}=initial
  const bindings=Array.from(notes.values(),({id,revision,grant,expiresAt,indexed,matched,purpose})=>
    ({id,revision,grant,expiresAt,indexed,matched,purpose}))
  const picks=selected.map(s=>s.id)

  return function read(current:EvidenceScope) {
    if(current.project!==project || current.collection!==collection || current.session!==session)return unavailable
    const fresh=inventory(current)
    if(!fresh)return unavailable
    // Revocation wins over staleness. Never return prior snippets or counts.
    for(const b of bindings){
      const note=fresh.get(b.id)
      if(!note || b.grant!==note.grant || current.now>=b.expiresAt || b.purpose!==note.purpose)return unavailable
    }
    if(fresh.size!==bindings.length || bindings.some(b=>{
      const note=fresh.get(b.id)!
      return b.revision!==note.revision || b.indexed!==note.indexed || b.matched!==note.matched
    })) return changed

    const passages:{id:string;revision:string;from:number;to:number;status:Status;quote:string}[]=[]
    const styles:{id:string;tone:Style}[]=[]
    let length=0, inspected=0
    for(const id of picks){
      const note=fresh.get(id)!
      if(note.purpose==='style'){
        if(!tones.has(note.tone))return unavailable
        styles.push({id,tone:note.tone})
        continue
      }
      if(note.purpose!=='evidence' || !note.indexed)return unavailable
      if(note.passages.length)inspected++
      for(const {from,to,status} of note.passages){
        if(!statuses.has(status)||!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||
           from<0||to<=from||to>note.text.length||passages.length>=maxPassages||
           (length+=to-from)>maxLength)return unavailable
        const quote=note.text.slice(from,to)
        if(!quote.trim()||/[\uD800-\uDFFF]/u.test(quote))return unavailable
        passages.push({id,revision:note.revision,from,to,status,quote})
      }
    }
    const indexed=bindings.filter(b=>b.indexed).length
    const matched=bindings.filter(b=>b.indexed&&b.matched).length
    return {state:'ready' as const,styles,passages,coverage:{
      authorized:bindings.length,indexed,matched,selected:picks.length,inspected,
      passages:passages.length,unindexed:bindings.length-indexed,
    }}
  }
}
