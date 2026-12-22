import { formatSum, linkedSum, type DataRange } from './analysis'
import { parseDelimited } from './delimited'

export interface LinkRecord {
  id: string
  sourceId: string
  sourcePath: string
  sourceIdentity?: string
  targetId: string
  targetPath: string | null
  targetIdentity?: string
  range: DataRange
  divisor: number
  previous: string
  previousValues?: string[]
  previousAnchors?: LinkAnchor[]
  before: string
  after?: string
  units: string
  digits: 2
}

export interface LinkAnchor {
  before: string
  value: string
  after?: string
}

// Match the supported editor Undo depth. History stores approved combinations
// of value and context, so it cannot authorize their arbitrary permutations.
export const MAX_PREVIOUS_ANCHORS = 200

export function linkedValue(text: string, kind: string, range: DataRange, divisor: number) {
  const sum = linkedSum(parseDelimited(text, kind), range, divisor)
  return { ...sum, formatted: formatSum(sum.value, sum.units) }
}

export type VisibleRange = Pick<DataRange, 'filter' | 'rows'> & { sourceRows?: number[]; revision: number; empty: boolean; editing?: boolean; table: ReturnType<typeof parseDelimited> }

type LinkedSpan = { from: number; to: number; value: string }
type Match = LinkedSpan & { contexts: LinkAnchor[] }

function contexts(record: LinkRecord): LinkAnchor[] {
  // The older writer spreads unknown fields and sets previousValues on every
  // Refresh or Relink. Its obsolete triples must not regain authority on upgrade.
  const history = record.previousValues === undefined ? record.previousAnchors ?? [] : []
  return [record.previous, ...(record.previousValues ?? [])].map<LinkAnchor>(value => ({
    before: record.before, value, after: record.after,
  })).concat(history)
}

function linkedMatches(text: string, record: LinkRecord): Match[] {
  const anchors = contexts(record)
  if (anchors.some(anchor => !anchor.value)) return []
  const matches = new Map<string, Match>()
  for (const context of anchors) {
    const after = context.after ?? ''
    const needle = context.before + context.value + after
    for (let index = text.indexOf(needle); index >= 0; index = text.indexOf(needle, index + 1)) {
      const from = index + context.before.length
      const to = from + context.value.length
      if (!after && to !== text.length && !/[\r\n]/.test(text[to])) continue
      const key = `${from}:${to}`
      const match = matches.get(key)
      if (match) match.contexts.push(context)
      else matches.set(key, { from, to, value: context.value, contexts: [context] })
    }
  }
  return [...matches.values()]
}

function uniqueMatch(matches: Match[]) {
  // Preserve the original empty-left guard and count repeated matches as
  // ambiguous, including a match away from the start of the report.
  if (matches.length !== 1) return undefined
  const match = matches[0]
  const context = match.contexts.find(candidate => candidate.before || match.from === 0)
  if (context) return { match, context }
}

export function findLinkedValue(text: string, record: LinkRecord) {
  const found = uniqueMatch(linkedMatches(text, record))
  if (found) {
    const { from, to, value } = found.match
    return { from, to, value }
  }
}

export function sameLinkedTarget(left: LinkRecord, right: LinkRecord) {
  return left.targetPath === right.targetPath && (left.targetPath === null
    ? left.targetId === right.targetId : left.targetIdentity === right.targetIdentity)
}

function anchorKey(context: LinkAnchor) {
  return JSON.stringify([context.before, context.value, context.after])
}

function withAnchor(record: LinkRecord, current: LinkAnchor, prior: LinkAnchor[], history = contexts(record)): LinkRecord {
  const seen = new Set([anchorKey(current)])
  const previousAnchors = [...prior, ...history].filter(context => {
    const key = anchorKey(context)
    if (!context.value || seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, MAX_PREVIOUS_ANCHORS)
  const { previousValues, after, ...rest } = record
  return { ...rest, previous: current.value, before: current.before,
    ...(current.after === undefined ? {} : { after: current.after }), previousAnchors }
}

function overlaps(from: number, to: number, span: LinkedSpan) {
  return from < span.to && span.from < to
}

function sameSpan(left: LinkedSpan | undefined, right: LinkedSpan) {
  return left?.from === right.from && left.to === right.to && left.value === right.value
}

// Plan one reviewed replacement against the pre-edit report. A neighboring
// value is never replaced, and only exact, uniquely located guards can advance.
export function updateLinkedAnchors(items: LinkRecord[], record: LinkRecord, updated: LinkRecord,
                                    text: string, anchor: LinkedSpan, relink = false): LinkRecord[] {
  const refuse = () => { throw Error('The linked values overlap or the target changed. Relink the affected value before reviewing an update.') }
  if (!items.some(item => item.id === record.id) || !anchor.value || !updated.previous ||
      anchor.from < 0 || anchor.to > text.length || anchor.to - anchor.from !== anchor.value.length ||
      text.slice(anchor.from, anchor.to) !== anchor.value) return refuse()
  const old = uniqueMatch(linkedMatches(text, record))
  if (!relink && !sameSpan(old?.match, anchor)) return refuse()
  const context: LinkAnchor = relink
    ? { before: updated.before, value: anchor.value, after: updated.after }
    : old!.context
  const postText = text.slice(0, anchor.from) + updated.previous + text.slice(anchor.to)
  const delta = updated.previous.length - anchor.value.length
  const target = withAnchor(updated, { ...context, value: updated.previous }, [context],
    relink ? [] : contexts(record))
  if (!sameSpan(findLinkedValue(postText, target), {
    from: anchor.from, to: anchor.to + delta, value: updated.previous,
  })) return refuse()

  return items.map(item => {
    if (item.id === record.id) return target
    if (!sameLinkedTarget(item, updated)) return item
    const matches = linkedMatches(text, item)
    const found = uniqueMatch(matches)
    // Overlapping spans are never safe, including a manually selected Relink.
    if (matches.some(match => overlaps(match.from, match.to, anchor) &&
        match.contexts.some(candidate => candidate.before || match.from === 0))) return refuse()
    if (!found) {
      // Do not alter any candidate in an ambiguous sibling, or let an edit
      // accidentally give a previously broken sibling a unique anchor.
      if (matches.length > 1 && matches.some(match => match.contexts.some(candidate =>
        overlaps(match.from - candidate.before.length, match.to + (candidate.after?.length ?? 0), anchor)))) return refuse()
      if (findLinkedValue(postText, item)) return refuse()
      return item
    }
    const { match, context } = found
    const from = match.from >= anchor.to ? match.from + delta : match.from
    const to = from + match.value.length
    const left = match.from - context.before.length
    const right = match.to + (context.after?.length ?? 0)
    const changeLeft = overlaps(left, match.from, anchor)
    const changeRight = overlaps(match.to, right, anchor)
    let next = item
    if (changeLeft || changeRight) {
      // When a guard boundary cuts through the old value, capture the entire
      // approved replacement as context. Unaffected guards remain unchanged.
      const before = changeLeft ? postText.slice(Math.min(left, anchor.from), from) : context.before
      const after = changeRight ? postText.slice(to, Math.max(right, anchor.to) + delta) : context.after
      if (before !== context.before || after !== context.after)
        next = withAnchor(item, { before, value: match.value, after }, [context])
    }
    if (!sameSpan(findLinkedValue(postText, next), { from, to, value: match.value })) return refuse()
    return next
  })
}

export function replaceLinkedValue(text: string, record: LinkRecord, value: string) {
  const anchor = findLinkedValue(text, record)
  if (!anchor) return undefined
  return text.slice(0, anchor.from) + value + text.slice(anchor.to)
}
