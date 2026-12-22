import type { EditorOptions } from '../editor'
import { bindEditorLink } from './links'

function scalar(value: string) {
  const quoted = value.match(/^(["'])([\s\S]*)\1$/)
  if (quoted?.[1] === "'") return quoted[2].replaceAll("''", "'")
  if (quoted?.[1] === '"') {
    try { return String(JSON.parse(value)) } catch { return quoted[2] }
  }
  return value
}

function flowValues(value: string) {
  if (!value.startsWith('[') || !value.endsWith(']') || value.startsWith('[[')) return [scalar(value)]
  const items: string[] = []
  let quote = ''
  let depth = 0
  let start = 1
  for (let index = 1; index < value.length - 1; index++) {
    const char = value[index]
    if (quote) {
      if (char === quote && value[index - 1] !== '\\') quote = ''
    } else if (char === '"' || char === "'") quote = char
    else if (char === '[' || char === '{') depth++
    else if (char === ']' || char === '}') depth--
    else if (!depth && char === ',') { items.push(scalar(value.slice(start, index).trim())); start = index + 1 }
  }
  const tail = value.slice(start, -1).trim()
  if (tail) items.push(scalar(tail))
  return items
}

export function propertyRows(raw: string) {
  const rows: { key: string; values: string[]; indent: number; multiline?: boolean }[] = []
  for (const rawLine of raw.split('\n').slice(1, -1)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const indent = rawLine.length - rawLine.trimStart().length
    const previous = rows.at(-1)
    if (previous?.multiline && indent > previous.indent) { previous.values.push(line); continue }
    const item = line.match(/^-\s*(.+)$/)
    if (item && previous) { previous.values.push(scalar(item[1])); continue }
    const field = line.match(/^("[^"]+"|'[^']+'|[^:]+):(?:\s+|$)(.*)$/)
    if (!field) continue
    const value = field[2]
    const multiline = /^[|>][+-]?$/.test(value)
    rows.push({ key: scalar(field[1].trim()), values: value && !multiline ? flowValues(value) : [], indent, multiline })
  }
  return rows
}

export function vaultAnchor(text: string, target: string, opts: EditorOptions) {
  const link = document.createElement('a')
  link.textContent = text
  bindEditorLink(link, () => opts.onVaultLink?.(target), 'Open ' + target, opts.mode === 'Write')
  return link
}

function appendValue(parent: HTMLElement, value: string, opts: EditorOptions) {
  let end = 0
  for (const match of value.matchAll(/(?<!\\)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g)) {
    parent.append(value.slice(end, match.index), vaultAnchor(match[2] || match[1], match[1], opts))
    end = match.index + match[0].length
  }
  parent.append(value.slice(end))
}

export function propertiesView(raw: string, opts: EditorOptions) {
  const details = document.createElement('details')
  details.className = 'vault-properties protected-source'
  details.contentEditable = 'false'
  const summary = document.createElement('summary')
  summary.style.cursor = 'pointer'
  summary.style.fontWeight = '600'
  summary.textContent = 'Properties'
  details.append(summary)
  const rows = propertyRows(raw)
  if (!rows.length) {
    details.append('Open Source to view the YAML properties.')
    return details
  }
  const list = document.createElement('dl')
  list.style.cssText = 'display:grid;grid-template-columns:minmax(6em,auto) 1fr;gap:.35em 1em;margin:.65em 0 .2em'
  for (const { key, values, indent, multiline } of rows) {
    const label = document.createElement('dt')
    label.textContent = key
    label.style.paddingInlineStart = Math.min(indent, 8) + 'ch'
    const value = document.createElement('dd')
    value.style.cssText = 'margin:0;overflow-wrap:anywhere'
    values.forEach((item, index) => {
      if (index) value.append(multiline ? document.createElement('br') : ', ')
      appendValue(value, item, opts)
    })
    list.append(label, value)
  }
  details.append(list)
  return details
}
