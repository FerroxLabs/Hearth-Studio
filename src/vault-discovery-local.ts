import { editableProperties } from './property-edit'
import type { VaultFile, VaultIndex } from './vault-resolve'

export const scopeLimit = 12
export const resultLimit = 60
export type Query = { kind: 'mentions'; target: string } | { kind: 'property'; key: string; value: string }
export type Hit = { path: string; line: number; context: string }
export type Result = { hits: Hit[]; more: boolean; skipped: number }

export function validQuery(query: Query) {
  return query.kind === 'mentions' ? !!query.target : /^[\p{L}_][\p{L}\p{N}_-]*$/u.test(query.key) && query.key.length <= 80 && query.value.length <= 160
}

export function mentionScopeProblem(target?: VaultFile) {
  if (!target) return ''
  if (target.aliases.length > 32 || target.name.length > 160 || target.aliases.some(name => name.length > 160))
    return 'This note has too many or oversized names and aliases. Choose a different target.'
  return ''
}

function linesFor(text: string, query: Query, target?: VaultFile): Omit<Hit, 'path'>[] {
  if (query.kind === 'property') {
    return editableProperties(text).filter(field => field.key.toLowerCase() === query.key.toLowerCase() && (!query.value || field.value.toLowerCase() === query.value.toLowerCase())).map(field => ({
      line: text.slice(0, field.from).split(/\r\n|\n|\r/).length,
      context: `${field.key}: ${field.value.slice(0, 150)}`,
    }))
  }
  if (!target) return []
  const names = [target.name.replace(/\.(?:md|markdown)$/i, ''), ...target.aliases].filter(Boolean)
    .map(name => new RegExp('(?<![\\p{L}\\p{N}_])' + name.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}_])', 'iu'))
  const lines = text.split(/\r\n|\n|\r/)
  let yaml = lines[0]?.trim() === '---'
  let fence = ''
  const hits: Omit<Hit, 'path'>[] = []
  for (const [i, line] of lines.entries()) {
    if (yaml) {
      if (i && /^(---|\.\.\.)\s*$/.test(line)) yaml = false
      continue
    }
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/)
    if (marker) {
      if (!fence) fence = marker[1]
      else if (marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = ''
      continue
    }
    if (fence || /^(?: {4}|\t)/.test(line)) continue
    const plain = line.replace(/(`+)[^`]*?\1|!?\[\[[^\]]*\]\]|!?\[[^\]]*\]\([^)]*\)|!?\[[^\]]*\]\[[^\]]*\]/g, match => ' '.repeat(match.length))
    const pos = names.map(name => plain.search(name)).find(pos => pos >= 0)
    if (pos === undefined) continue
    const start = Math.max(pos - 38, 0)
    hits.push({ line: i + 1, context: (start ? '…' : '') + line.slice(start, start + 150).trim() + (line.length > start + 150 ? '…' : '') })
    if (hits.length > resultLimit) break
  }
  return hits
}

// Only read explicitly selected indexed notes through the existing verified reader.
export async function runDiscovery(index: VaultIndex, paths: string[], query: Query, read: (file: VaultFile) => Promise<string>, current: () => boolean): Promise<Result> {
  const selected = [...new Set(paths)]
  const notes = new Map(index.files.filter(file => file.kind === 'note' && file.digest).map(file => [file.path, file]))
  const target = query.kind === 'mentions' ? notes.get(query.target) : undefined
  if (!validQuery(query) || !selected.length || selected.length > scopeLimit || selected.some(path => !notes.has(path)) || (query.kind === 'mentions' && !target)) throw Error('Review the selected notes and search terms.')
  if (target) {
    const problem = mentionScopeProblem(target)
    if (problem) throw Error(problem)
    if (!selected.some(path => path !== target.path)) throw Error('Choose another note to search for mentions.')
  }
  const hits: Hit[] = []
  let skipped = 0
  let more = false
  for (const path of selected) {
    if (!current()) throw Error('Search superseded.')
    if (path === target?.path) continue
    let text: string
    try { text = await read(notes.get(path)!) } catch { skipped++; continue }
    if (!current()) throw Error('Search superseded.')
    for (const hit of linesFor(text, query, target)) {
      if (hits.length === resultLimit) { more = true; break }
      hits.push({ path, ...hit })
    }
    if (more) break
  }
  if (!current()) throw Error('Search superseded.')
  return { hits, more, skipped }
}
