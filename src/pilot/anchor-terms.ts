// Return positions in the exact original line. Case folding or normalization
// may change string length, so never use an offset from the folded text.
export function termMatches(line:string,phrase:string){
  const wanted=phrase.trim().normalize('NFC').toLowerCase()
  if(!wanted || wanted.length>80 || line.length>1500 || /[?？\r\n]/.test(line))return []
  const breaks=new Set(Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(line),s=>s.index))
  breaks.add(line.length)
  const matches:{from:number;text:string}[]=[]
  const literal=phrase.trim().replace(/[.*+?^${}()|[\]\\]/g,'\\$&')
  for(const match of line.matchAll(new RegExp(literal,'giu'))){
    const from=match.index,to=from+match[0].length
    if(match[0].length<=80 && breaks.has(from) && breaks.has(to))matches.push({from,text:match[0]})
  }
  return matches
}
