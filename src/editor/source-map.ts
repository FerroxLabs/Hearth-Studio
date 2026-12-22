import { marked } from 'marked'

export function lineMap(text: string) {
  let normalized = ''
  const crlf: number[] = []
  let start = 0
  for (const match of text.matchAll(/\r\n|\r/g)) {
    normalized += text.slice(start, match.index) + '\n'
    if (match[0].length === 2) crlf.push(normalized.length)
    start = match.index + match[0].length
  }
  normalized += text.slice(start)
  return {
    normalized,
    rawOffset(offset: number) {
      let low = 0
      let high = crlf.length
      while (low < high) {
        const middle = (low + high) >>> 1
        if (crlf[middle] <= offset) low = middle + 1
        else high = middle
      }
      return offset + low
    },
  }
}

export interface Span {
  from: number
  to: number
}

interface Block extends Span {
  markdown: string
  protected: boolean
  table?: boolean
}

const extensionSyntax = /<!--|<\/?[A-Za-z][A-Za-z0-9-]*(?:\s|\/?>)|\[\^[^\]]+\]|^\s*:{2,}[\w{]|\[[^\]]+\]\[[^\]]*\]/m

function wikiPipes(text: string) {
  const positions = new Set<number>()
  const code = [...text.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)]
  let codeIndex = 0
  for (const link of text.matchAll(/(?<!\\)(?:!?)\[\[[^\]\r\n]+(?<!\\)\]\]/g)) {
    while (code[codeIndex] && code[codeIndex].index + code[codeIndex][0].length <= link.index) codeIndex++
    if (code[codeIndex] && code[codeIndex].index <= link.index) continue
    for (const pipe of link[0].matchAll(/(?<!\\)\|/g)) positions.add(link.index + pipe.index)
  }
  return positions
}

function replaceWikiPipes(text: string, replacement: string) {
  if (!text.includes('[[') || !text.includes('|')) return text
  const patches = [...wikiPipes(text)].map(from => ({ from, to: from + 1, insert: replacement }))
  return applyPatches(text, patches)
}

export function vaultTableMarkdown(text: string) {
  return replaceWikiPipes(text, '\\|')
}

export function sourceBlocks(text: string, vault = false): Block[] {
  const { normalized, rawOffset } = lineMap(text)
  const frontmatter = normalized.match(/^---[ \t]*\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/)?.[0]
  const blocks: Block[] = []
  let cursor = 0
  if (frontmatter) {
    cursor = frontmatter.length
    blocks.push({ from: 0, to: rawOffset(cursor), markdown: frontmatter, protected: true })
  }
  const source = normalized.slice(cursor)
  // A one-character surrogate lets the lexer classify the table without moving source offsets.
  const projection = vault ? replaceWikiPipes(source, '¦') : source
  const lexed = normalized.slice(0, cursor) + projection
  const tokens = marked.lexer(projection, { gfm: true })
  const definitions = Object.keys(tokens.links)
  for (const token of tokens) {
    if (lexed.slice(cursor, cursor + token.raw.length) !== token.raw) {
      throw new Error('Markdown source could not be mapped. Use Source to edit this document.')
    }
    const from = rawOffset(cursor)
    const raw = normalized.slice(cursor, cursor + token.raw.length)
    cursor += token.raw.length
    if (token.type === 'space') continue
    const markdown = raw.replace(/\n+$/, '')
    if (!markdown) continue
    const to = rawOffset(cursor - (token.raw.length - markdown.length))
    const reference = definitions.some(label => markdown.toLowerCase().includes(`[${label}]`))
    blocks.push({ from, to, markdown, table: token.type === 'table', protected: token.type === 'def' || token.type === 'html'
      || (token.type !== 'code' && (reference || extensionSyntax.test(markdown))) })
  }
  if (cursor !== normalized.length) throw new Error('Markdown source could not be mapped. Use Source to edit this document.')
  return blocks
}

export function lineEnding(text: string) {
  return text.match(/\r\n|\r|\n/)?.[0] ?? '\n'
}

function rowCells(line: string, offset: number, vault: boolean) {
  const internal = vault && line.includes('[[') ? wikiPipes(line) : undefined
  const boundaries = [-1]
  let escaped = false
  for (let index = 0; index < line.length; index++) {
    if (line[index] === '|' && !escaped && !internal?.has(index)) boundaries.push(index)
    escaped = line[index] === '\\' && !escaped
  }
  boundaries.push(line.length)
  const cells = boundaries.slice(1).map((to, index) => {
    const from = boundaries[index] + 1
    const value = line.slice(from, to)
    const startPadding = value.length - value.trimStart().length
    return { from: offset + from + startPadding, to: offset + from + Math.max(startPadding, value.trimEnd().length) }
  })
  if (boundaries.length > 2 && !line.slice(0, boundaries[1]).trim()) cells.shift()
  if (boundaries.length > 2 && !line.slice(boundaries.at(-2)! + 1).trim()) cells.pop()
  return cells
}

export function tableSpans(text: string, vault = false): Span[][] {
  const { normalized, rawOffset } = lineMap(text)
  let position = 0
  return normalized.split('\n').flatMap((line, index) => {
    const cells = rowCells(line, position, vault).map(({ from, to }) => ({ from: rawOffset(from), to: rawOffset(to) }))
    position += line.length + 1
    return index === 1 ? [] : [cells]
  })
}

export interface Patch extends Span { insert: string }

export function applyPatches(text: string, patches: Patch[]) {
  let end = 0
  let result = ''
  for (const { from, to, insert } of patches) {
    if (from < end || to < from || to > text.length) throw new Error('Overlapping source edits. Use Source.')
    result += text.slice(end, from) + insert
    end = to
  }
  return result + text.slice(end)
}
