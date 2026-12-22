export type AnswerContext = 'writing' | 'vault' | 'table' | 'document'
export type AnswerBlock =
  | {kind: 'plain' | 'heading' | 'code'; text: string}
  | {kind: 'list'; text: string; items: string[]}

// Recognize only explicit block markers at the start of a line. Every block
// retains its original text, including markers, whitespace and line endings.
export function answerBlocks(answer: string): AnswerBlock[] {
  const lines = answer.match(/[^\r\n]+(?:\r\n|\r|\n)?|\r\n|\r|\n/g) ?? []
  if (!lines.length || lines.length > 2000) return [{kind: 'plain', text: answer}]
  const blocks: AnswerBlock[] = []
  let openFence: string | undefined
  for (const line of lines) {
    const body = line.replace(/(?:\r\n|\r|\n)$/, '')
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(body)
    const last = blocks.at(-1)
    if (openFence) {
      last!.text += line
      if (fence && fence[1][0] === openFence[0] && fence[1].length >= openFence.length && !fence[2].trim())
        openFence = undefined
    } else if (fence && !fence[2].includes(fence[1][0])) {
      openFence = fence[1]
      blocks.push({kind: 'code', text: line})
    } else if (/^#{1,6}[ \t]+\S/.test(body)) {
      blocks.push({kind: 'heading', text: line})
    } else if (/^(?:[-+*]|\d{1,9}[.)])[ \t]+\S/.test(body)) {
      if (last?.kind === 'list') {
        last.text += line
        last.items.push(line)
      } else blocks.push({kind: 'list', text: line, items: [line]})
    } else if (last?.kind === 'plain') {
      last.text += line
    } else blocks.push({kind: 'plain', text: line})
  }
  return blocks
}

export function answerSubtitle(kind: string, context: AnswerContext) {
  const subject = {
    writing: 'the reviewed writing', vault: 'the reviewed vault text',
    table: 'the reviewed table', document: 'the reviewed text',
  }[context]
  const actions: Record<string, string> = {
    summarize: 'Summary of', analyze: 'Findings from',
    extract: 'Details from', extrapolate: 'Estimates from',
  }
  return (actions[kind.toLowerCase()] ?? 'Answer about') + ' ' + subject
}


export type AnswerInline = {kind: 'plain' | 'bold'; text: string}

// Only explicit, balanced double asterisks receive emphasis. Keep all source
// characters in the blocks; a renderer can hide the paired markers visually.
// Escapes, code spans, triple markers and indented literal lines stay intact.
export function answerInline(text: string): AnswerInline[] {
  const spans: AnswerInline[] = []
  let cursor = 0
  const addPlain = (end: number) => {
    if (end > cursor) spans.push({kind: 'plain', text: text.slice(cursor, end)})
  }
  const tokens = /^ {4}[^\r\n]*|^\t[^\r\n]*|\\[^\r\n]|(`+)(?!`)[^\r\n]*?(?<!`)\1(?!`)|`+[^\r\n]*|(?<![\\*])\*\*(?![\s*])([^*\r\n]+?)(?<![\s\\])\*\*(?!\*)/gm
  for (const match of text.matchAll(tokens)) {
    if (match[2] === undefined) continue
    addPlain(match.index)
    spans.push({kind: 'bold', text: match[0]})
    cursor = match.index + match[0].length
  }
  addPlain(text.length)
  return spans
}
