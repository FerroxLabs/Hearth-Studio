import {negations} from '../claim-checks'
import type { Doc, Proposal } from '../shell-types'
import { applyPatches, sourceBlocks, type Patch } from './source-map'

export interface WritingEdit extends Patch {
  id: string
  expected: string
}

// A review adapter only. Its caller owns the approved source boundaries,
// provider permissions, factual checks and the final human decision.
export function captureWritingTarget(target: Doc, references: readonly Doc[] = []) {
  const snapshot = [target, ...references].map(doc => ({
    doc, id: doc.id, revision: doc.revision, path: doc.path, text: doc.text,
  }))
  const { text, id, revision } = snapshot[0]

  return function prepare(
    suggestions: readonly WritingEdit[],
    accepted: readonly string[],
    current: () => { docs: readonly Doc[]; composing: boolean },
    purpose: 'style' | 'rewrite',
  ): Proposal {
    function validate() {
      const { docs, composing } = current()
      return !composing && target.mode !== 'Read' && snapshot.every(s =>
        docs.includes(s.doc) && s.doc.id === s.id && s.doc.revision === s.revision &&
        s.doc.path === s.path && s.doc.text === s.text)
    }
    if (!validate()) throw Error('Finish composing or review the current version again.')
    const selected = new Set(accepted)
    const patches = suggestions.filter(s => selected.has(s.id)).sort((a,b) => a.from - b.from)
    if (!selected.size || selected.size !== accepted.length || patches.length !== selected.size ||
        new Set(patches.map(p => p.id)).size !== selected.size)
      throw Error('Choose a unique, available set of edits.')

    const segments = new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(text)
    const boundary = (at: number) => Number.isSafeInteger(at) && at >= 0 &&
      (at === text.length || segments.containing(at)?.index === at)
    const blocks = ['md','markdown'].includes(target.kind) ? sourceBlocks(text,true) : undefined
    for (const [index, patch] of patches.entries()) {
      const {from,to,expected,insert} = patch
      if (!boundary(from) || !boundary(to) || from > to || typeof insert !== 'string' ||
          /[\uD800-\uDFFF\0]/u.test(insert) || text.slice(from,to) !== expected)
        throw Error('The passage does not match a complete span in the captured revision.')
      if (index && (from < patches[index-1].to || from === patches[index-1].from))
        throw Error('Review overlapping edits separately.')
      if (blocks && !blocks.some(block => !block.protected && !block.table &&
          !/^(?: {4}| {0,3}(?:```|~~~))/.test(block.markdown) && block.from <= from && block.to >= to))
        throw Error('This edit crosses protected Markdown. Review it in Source.')
    }
    const after = applyPatches(text,patches)
    if (after === text) throw Error('The selected edits make no change.')
    if (purpose === 'style' && !sameMarkers(text, after))
      throw Error('This style change affects a possible name or number. Review it as a factual change.')
    return {
      id, revision, text: after, actor:'Assistant', source:target.name,
      reason:purpose === 'style' ? 'Style suggestions' : 'Writing suggestions',
      dependencies:snapshot.slice(1).map(({id,revision})=>({id,revision})), validate,
    }
  }
}

// Conservative signal, never a substitute for checking meaning. Compare the
// resulting document so a patch to only part of an amount or name is caught.
function sameMarkers(before:string, after:string) {
  const markers = (text:string) => text.match(/\p{Sc}?[-+−]?\p{N}+(?:[.,]\p{N}+)*%?|[\p{Lu}\p{Lt}][\p{L}\p{M}'’-]*/gu) ?? []
  const left = markers(before)
  const right = markers(after)
  return left.length === right.length && left.every((token,i)=>token === right[i])
}

// A style projection authorizes prose only. Align complete sentences in
// one plain paragraph. Never guess correspondences after a merge or split.
export function styleChanges(text:string, scope:string, replacement:string):WritingEdit[] {
  const start=text.indexOf(scope)
  if (!scope.trim() || !replacement.trim() || start<0 || start!==text.lastIndexOf(scope))
    throw Error('Select a unique passage and try again.')
  const lineStart=text.lastIndexOf('\n',start-1)+1
  const end=text.indexOf('\n',start+scope.length)
  const line=text.slice(lineStart,end<0?undefined:end)
  const guarded=/[\u0060*_~<>\[\]{}|\\]|^\s*(?:#|[-+>]\s|\d+[.)]\s)|https?:\/\//i
  if (/\r|\n/.test(scope+replacement) || guarded.test(line) || guarded.test(replacement))
    throw Error('Choose plain sentences without links, formatting or code.')
  const segmenter=new Intl.Segmenter('en',{granularity:'sentence'})
  const split=(value:string)=>Array.from(segmenter.segment(value),({segment,index})=>({
    from:index+segment.length-segment.trimStart().length, body:segment.trim(),
  }))
  const original=split(scope), revised=split(replacement)
  if (original.length!==revised.length || original.length>32)
    throw Error('Choose a shorter passage. The edits must keep the same sentence boundaries.')
  const edits:WritingEdit[]=[]
  for(const [i,part] of original.entries()){
    const expected=part.body,insert=revised[i].body
    if(expected===insert)continue
    if(!sameMarkers(expected,insert))
      throw Error('This style change affects a possible name or number. Review it as a factual change.')
    if(JSON.stringify(negations(expected))!==JSON.stringify(negations(insert)))
      throw Error('This style change affects a qualification or negation. Check the meaning first.')
    const from=start+part.from
    edits.push({id:String(i),from,to:from+expected.length,expected,insert})
  }
  if(!edits.length)throw Error('No wording changed.')
  return edits
}
