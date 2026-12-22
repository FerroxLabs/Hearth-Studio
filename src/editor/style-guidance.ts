import type {FileLocale,FileTone,WritingDefaults,WritingChoice} from '../shell-types'
import type {SpellingPreference} from '../suggestions'

// Emit only fixed instructions. No reference language, identifiers, filenames,
// counts or quoted material become part of the editable prompt.
export function describeStyle(text:string){
  if(text.length>250000)return ''
  const prose=text.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/,'')
    .replace(/^(?:`{3}|~~~)[^\r\n]*\r?\n[\s\S]*?^(?:`{3}|~~~)[ \t]*$/gm,'')
    .replace(/^#{1,6}\s+.*$/gm,'').trim()
  const sentences=prose.split(/[.!?。！？]+/u).map(s=>s.trim()).filter(Boolean)
  const words=prose.match(/[\p{L}\p{N}]+/gu)?.length??0
  if(words<12||sentences.length<2)return ''
  const length=words/sentences.length
  const paragraphs=prose.split(/\r?\n\s*\r?\n/).length
  return [length<=12?'Use short sentences.':length<=22?'Use medium-length sentences.':'Use longer sentences.',
    words/paragraphs<=45?'Keep paragraphs brief.':'Use developed paragraphs.',
    /^(?:[-+*]|\d+\.)\s/m.test(prose)?'Use lists where appropriate.':'Prefer continuous prose.'].join(' ')
}
export function fileInstructions(locale:FileLocale='default',tone:FileTone='default'){
  const spelling=locale==='en-GB'?'Use British spelling.':locale==='en-US'?'Use American spelling.':''
  const voice=tone==='plain'?'Use plain language.':tone==='formal'?'Use a formal tone.':tone==='friendly'?'Use a friendly tone.':''
  return [spelling,voice].filter(Boolean).join(' ')
}

// Only one value can be supplied per scope. A file's revealed guidance
// belongs outside vaults. The caller supplies no stored values until Reveal.
function writingLayers(saved:WritingDefaults, vault:boolean, session?:WritingChoice, file?:WritingChoice, tab?:WritingChoice){
  const layers:[string,WritingChoice|undefined][] = vault
    ? [['vault session',session],['saved vault',saved.vault]]
    : [['this tab',tab],['this file',file]]
  layers.push(['this profile',saved.profile])
  return layers
}
function resolveSpelling(layers:ReturnType<typeof writingLayers>):SpellingPreference|undefined{
  for(const [origin,item] of layers){
    if(item?.locale==='en-GB'||item?.locale==='en-US')return {locale:item.locale,origin}
  }
}
export function spellingPreference(saved:WritingDefaults, vault:boolean, session?:WritingChoice, file?:WritingChoice, tab?:WritingChoice){
  return resolveSpelling(writingLayers(saved,vault,session,file,tab))
}
export function writingReview(saved:WritingDefaults, vault:boolean, session?:WritingChoice, file?:WritingChoice, tab?:WritingChoice){
  const layers=writingLayers(saved,vault,session,file,tab)
  const spelling=resolveSpelling(layers)
  const tone=layers.find(([,item])=>item && item.tone!=='default')
  return {
    text:fileInstructions(spelling?.locale,tone?.[1]?.tone),
    origin:[spelling && 'Spelling from '+spelling.origin, tone && 'Tone from '+tone[0]].filter(Boolean).join(' · ')
  }
}
