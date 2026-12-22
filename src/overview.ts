export type Marker = {kind:'Task'|'Decision'|'Question';text:string;line:number}

function scanOverview(source:string, inspect?:(line:string)=>void){
  const entries:Marker[]=[]
  let tasks=0, decisions=0, questions=0, skipped=0, fence='', metadata=false
  const limit=250000
  const partial=source.length>limit
  const sample=source.slice(0,limit)
  const lines=sample.split(/\r\n?|\n/)
  if(partial)lines.pop()
  let list=false
  for(const [i,line] of lines.entries()){
    if(!i && line.trim()==='---' && (partial||lines.slice(1).some(l=>/^(---|\.\.\.)\s*$/.test(l)))){metadata=true;continue}
    if(metadata){
      if(/^(---|\.\.\.)\s*$/.test(line))metadata=false
      continue
    }
    const delimiter=line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if(delimiter && !(delimiter[1][0]==='`' && delimiter[2].includes('`'))){
      list=false
      if(!fence)fence=delimiter[1]
      else if(delimiter[1].startsWith(fence)&&!delimiter[2].trim())fence=''
      continue
    }
    if(fence)continue
    const indented=/^( {4}|\t)/.test(line)
    if(!indented && line.trim())list=/^ {0,3}(?:[-*+]|\d+[.)])\s/.test(line)
    if(indented && !(list && /^\s+[-*+]\s+\[ \]/.test(line)))continue
    const text=line.trim()
    if(!indented)inspect?.(line)
    const kind=/^[-*+]\s+\[ \]\s+\S/.test(text)?'Task'
      :/^(?:[-*+]\s+)?Decision:\s*\S/i.test(text)?'Decision'
      :/^(?:[-*+]\s+)?(?:Open )?Question:\s*\S/i.test(text)?'Question':null
    if(!kind)continue
    if(kind==='Task')tasks++
    if(kind==='Decision')decisions++
    if(kind==='Question')questions++
    if(entries.length<8 && text.length<=400)entries.push({kind,text,line:i+1})
    else skipped++
  }
  return {entries,tasks,decisions,questions,partial,lines:lines.length,skipped}
}

export function localOverview(source:string){
  return scanOverview(source)
}

type Profile = {label:string;action:string;question:string;basis:string}
type ProfileDocument = {id:string;revision:number;kind:string;text:string;path?:string|null;token?:string|null}
type ProfileResult = ReturnType<typeof localOverview> & {profile:Profile|null}
const profiles = new WeakMap<ProfileDocument, {snapshot:ProfileDocument;result:ProfileResult}>()

export function documentProfile(doc:ProfileDocument):ProfileResult{
  const {id,revision,kind,text,path,token}=doc
  const cached=profiles.get(doc)
  const previous=cached?.snapshot
  if(cached && previous && previous.id===id && previous.revision===revision && previous.kind===kind && previous.text===text && previous.path===path && previous.token===token)return cached.result

  const headings=new Set<string>()
  let proseLines=0
  const supported=/^(md|markdown|txt)$/i.test(kind)
  const overview=scanOverview(text,supported?line=>{
    const heading=/^ {0,3}#{1,6}\s/.test(line)?line.replace(/^ {0,3}#{1,6}\s+/,'').trim().replace(/#+$/,'').trim():''
    if(heading){
      if(/\b(?:meeting|minutes)\b/i.test(heading))headings.add('meeting')
      else if(/\b(?:report|findings|assessment)\b/i.test(heading))headings.add('report')
      else if(/\b(?:draft|article|essay)\b/i.test(heading))headings.add('draft')
      else if(/^(?:chapter|scene)\b/i.test(heading))headings.add('prose')
      else if(/\b(?:project plan|project decisions|decision log)\b/i.test(heading))headings.add('project')
      else if(/\bnotes\b/i.test(heading))headings.add('notes')
    }else if(/^\p{L}[^\n]*[.!?。！？]$/u.test(line.trim()) && line.trim().length>=60 && !/^(?:Decision|(?:Open )?Question):/i.test(line.trim()))proseLines++
  }:undefined)
  let profile:Profile|null=null
  const coverage=overview.partial?' Based on the first 250,000 UTF-16 code units, excluding the final potentially incomplete line.':' Based on the document text.'
  const recommendation=(label:string,action:string,question:string,basis:string):Profile=>({label,action,question:overview.partial?`${question} Focus on the available document excerpt and state any coverage limits.`:question,basis:basis+coverage})
  if(supported){
    // A general notes heading can coexist with a more specific document heading.
    if(headings.size>1)headings.delete('notes')
    if(headings.size<=1){
      const category=[...headings][0] ?? (overview.decisions?'project':overview.tasks||overview.questions?'notes':proseLines>=2?'prose':null)
      switch(category){
        case 'meeting':profile=recommendation('Meeting notes','Review meeting outcomes','What decisions, assigned actions and open questions are recorded in these meeting notes?','A meeting or minutes heading is present.');break
        case 'report':profile=recommendation('Report','Review findings','What findings are supported by the report, and which conclusions need more evidence?','A report, findings or assessment heading is present.');break
        case 'draft':profile=recommendation('Draft or article','Review structure','Where could this draft improve its structure, clarity or transitions while preserving its meaning?','A draft, article or essay heading is present.');break
        case 'prose':profile=recommendation('Prose','Review flow','Which passages could improve their clarity or flow while preserving the current voice?',headings.has('prose')?'A chapter or scene heading is present.':'Multiple substantial sentence-like lines are present.');break
        case 'project':profile=recommendation('Project notes','Review decisions','What decisions are recorded, and what unresolved dependencies or actions are explicitly supported?',headings.has('project')?'A project plan or decision heading is present.':'Explicit decision markers are present.');break
        case 'notes':profile=recommendation('Notes',overview.tasks?'Review next actions':overview.questions?'Review open questions':'Organize notes',overview.tasks?'Which unfinished tasks are recorded, and what missing details would help complete them?':overview.questions?'Which open questions are recorded, and what information would help answer them?':'What main points and unresolved issues can be identified from these notes?',overview.tasks?'Unfinished task markers are present.':overview.questions?'Explicit question markers are present.':'A notes heading is present.');break
      }
    }
  }
  const result={...overview,profile}
  profiles.set(doc,{snapshot:{id,revision,kind,text,path,token},result})
  return result
}
