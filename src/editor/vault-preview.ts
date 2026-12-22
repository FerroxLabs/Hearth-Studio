import { marked } from 'marked'

function prettyInline(line: string) {
  return line.replace(/!?(?<!\\)\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/g, (_match, target, alias) =>
    alias || String(target).split('/').at(-1) || target)
    .replace(/!?\[([^\]]+)]\([^\n)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`+)([^\n]+?)\1/g, '$2')
    .replace(/(?:^|\s)\^[\w-]+\s*$/, '')
}

function selectedSection(text: string, target: string) {
  const fragment = target.slice(target.indexOf('#') + 1).trim()
  if (!target.includes('#') || !fragment) return text
  const tokens = marked.lexer(text)
  if (fragment.startsWith('^')) {
    const anchored = tokens.find(token => token.type !== 'code' &&
      token.raw.trimEnd().match(/(?:^|\s)(\^[\w-]+)$/)?.[1] === fragment)
    return anchored?.raw
  }
  const index = tokens.findIndex(token => token.type === 'heading' && prettyInline(token.text).toLowerCase() === fragment.toLowerCase())
  if (index < 0) return undefined
  const heading = tokens[index]
  if (heading.type !== 'heading') return undefined
  const stop = tokens.findIndex((token, i) => i > index && token.type === 'heading' && token.depth <= heading.depth)
  return tokens.slice(index, stop < 0 ? undefined : stop).map(token => token.raw).join('')
}

export function noteExcerpt(text: string, target: string) {
  const preview = document.createElement('span')
  preview.className = 'vault-note-preview'
  preview.style.cssText = 'display:block;white-space:normal;padding:.5em .75em;border-inline-start:2px solid #b6c9cc;overflow-wrap:anywhere'
  const body = text.slice(0, 8000).replaceAll('\r\n', '\n').replaceAll('\r', '\n')
    .replace(/^---[ \t]*\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/, '')
  const section = selectedSection(body, target)
  if (section === undefined) {
    preview.textContent = 'Open the note to view this section.'
    return preview
  }
  const tokens = marked.lexer(section.slice(0, 2500)).filter(token => token.type !== 'space' && token.type !== 'def').slice(0, 12)
  for (const token of tokens) {
    const row = document.createElement('span')
    row.style.cssText = 'display:block;margin:.1em 0 .4em'
    if (token.type === 'heading') {
      row.style.fontWeight = '650'
      row.textContent = prettyInline(token.text)
    } else if (token.type === 'code') {
      row.style.cssText += ';white-space:pre-wrap;font-family:monospace'
      row.textContent = token.text
    } else if (token.type === 'list') {
      token.items.slice(0, 8).forEach((item: { text: string }, index: number) => {
        if (index) row.append(document.createElement('br'))
        row.append((token.ordered ? String(Number(token.start) + index) + '. ' : '• ') + prettyInline(item.text))
      })
    } else if (token.type !== 'html') {
      row.textContent = prettyInline(token.raw.trim()).replace(/^\s*>\s?/gm, '')
    }
    if (row.textContent) preview.append(row)
  }
  return preview
}
