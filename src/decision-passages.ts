// Search the complete bounded document, not a provider-sized prefix. A match
// is always a source passage, never an inferred approval or a current ruling.
export const decisionLimit=2_000_000
interface Passage {line:number;section:string;text:string|null}
const marker=/\b(?:decisions?|decided|approv(?:al|als|ed|e)|reject(?:ed|ion)|revers(?:al|ed)|revok(?:e|ed)|withdraw(?:n|al)?|cancel(?:led|ed)|postponed|supersed(?:e|ed|es)|do not (?:launch|proceed|ship))\b/i

export function decisionPassages(source:string,offset=-1){
  const matches:Passage[]=[]
  const tail:Passage[]=[]
  let list=false
  let total=0,lines=0,excluded=0,section='',fence='',properties=false
  if(source.length>decisionLimit)return {complete:false,total,lines,excluded,matches,unclosed:false}
  for(const [line] of source.matchAll(/[^\r\n]*(?:\r\n|\r|\n|$)/g)){
    if(!line)continue
    lines++
    const body=line.replace(/[\r\n]+$/,'')
    if(lines===1 && body.trim()==='---' && /^(?:---|\.\.\.)[ \t]*$/m.test(source.slice(line.length))){properties=true;excluded++;continue}
    if(properties){
      if(/^(---|\.\.\.)\s*$/.test(body))properties=false
      excluded++;continue
    }
    const delimiter=body.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if(fence){
      if(delimiter?.[1].startsWith(fence)&&!delimiter[2].trim())fence=''
      excluded++;continue
    }
    if(delimiter&&!(delimiter[1][0]==='`'&&delimiter[2].includes('`'))){
      fence=delimiter[1];excluded++;continue
    }
    const indented=/^( {4}|\t)/.test(body)
    if(!indented&&body.trim())list=/^ {0,3}(?:[-*+]|\d+[.)])\s/.test(body)
    if(indented && !(list && /^\s+(?:[-*+]|\d+[.)])\s/.test(body))){excluded++;continue}
    const heading=body.match(/^ {0,3}#{1,6}[ \t]+(.+)/)
    if(heading)section=heading[1].slice(0,90)
    if(!marker.test(body))continue
    total++
    const item={line:lines,section,text:body.length<=600?body:null}
    if(offset>=0){
      if(total>offset && matches.length<8)matches.push(item)
    }else if(matches.length<4)matches.push(item)
    else{
      tail.push(item)
      if(tail.length>4)tail.shift()
    }
  }
  return {complete:true,total,lines,excluded,matches:matches.concat(tail),unclosed:properties||!!fence}
}
