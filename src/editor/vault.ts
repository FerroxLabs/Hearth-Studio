import type { Node as PMNode } from '@tiptap/pm/model'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { EditorOptions } from '../editor'
import { vaultAnchor } from './vault-properties'
import { noteExcerpt } from './vault-preview'

const wikiPattern = /(!?)\[\[([^\]\r\n]+)\]\]/g

interface WikiToken {
  key: string
  content: string
  embed: boolean
  from: number
  to: number
}

function wikiTokens(text: string, offset: number): WikiToken[] {
  return [...text.matchAll(wikiPattern)].map(match => {
    const content = match[2].replaceAll('\\|', '|')
    return { key: match[1] + content, content, embed: !!match[1], from: offset + match.index,
      to: offset + match.index + match[0].length }
  })
}

function rawOccurrences(raw: string) {
  const found = new Map<string, boolean[]>()
  const code = [...raw.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)]
  for (const candidate of raw.matchAll(/(!?)(\\?\[)(\\?\[)([^\]\r\n]+?)(\\?\])(\\?\])/g)) {
    if (code.some(span => candidate.index >= span.index && candidate.index < span.index + span[0].length)) continue
    const key = candidate[1] + candidate[4].replaceAll('\\|', '|')
    const values = found.get(key) ?? []
    const escaped = [candidate[2], candidate[3], candidate[5], candidate[6]].some(part => part.startsWith('\\'))
    const prefix = raw.slice(0, candidate.index).match(/\\+$/)?.[0].length ?? 0
    values.push(!escaped && prefix % 2 === 0)
    found.set(key, values)
  }
  return found
}

function render(token: WikiToken, opts: EditorOptions) {
  const sep = token.content.indexOf('|')
  const target = (sep < 0 ? token.content : token.content.slice(0, sep)).trim()
  const alias = sep < 0 ? '' : token.content.slice(sep + 1).trim()
  const isImage = token.embed && /\.(?:png|jpe?g|gif|webp)$/i.test(target)
  const [notePath, fragment] = target.split('#', 2)
  const noteTitle = notePath.split('/').at(-1)?.replace(/\.(?:md|markdown)$/i, '')
  const embedLabel = [noteTitle, fragment].filter(Boolean).join(' › ')
  const label = !isImage && (alias || (token.embed && embedLabel)) || target
  const dom = vaultAnchor(label, target, opts)
  dom.className = token.embed ? 'vault-embed' : 'vault-link'
  dom.contentEditable = 'false'
  if (isImage && opts.vaultImage) {
    void opts.vaultImage(target).then(data => {
      if (!/^data:image\/(?:png|jpe?g|gif|webp);base64,/.test(data)) return
      const image = document.createElement('img')
      image.src = data
      image.alt = target
      image.style.maxWidth = '100%'
      if (/^\d{1,4}$/.test(alias)) image.width = Math.min(1600, Math.max(1, Number(alias)))
      dom.replaceChildren(image)
    }).catch(() => { dom.title = 'Local image unavailable' })
  } else if (token.embed && opts.vaultPreview) {
    const container = document.createElement('span')
    container.className = 'vault-note-embed'
    container.contentEditable = 'false'
    container.append(dom)
    void opts.vaultPreview(target).then(text => {
      container.append(noteExcerpt(text, target))
    }).catch(() => { dom.title = 'Note preview unavailable' })
    return container
  }
  return dom
}

export function vaultDecorations(doc: PMNode, rawBlocks: string[], opts: EditorOptions) {
  if (!opts.onVaultLink) return DecorationSet.empty
  const decorations: Decoration[] = []
  doc.forEach((block, position, index) => {
    const raw = rawBlocks[index] ?? ''
    if ((!raw.includes('[[') && !raw.includes('\\[')) || block.type.name === 'codeBlock') return
    const occurrences = rawOccurrences(raw)
    const grouped = new Map<string, WikiToken[]>()
    block.descendants((node, pos) => {
      if (node.type.spec.code) return false
      if (!node.isText || node.marks.some(mark => mark.type.spec.code || mark.type.name === 'link')) return
      for (const token of wikiTokens(node.text ?? '', position + 1 + pos)) {
        const same = grouped.get(token.key) ?? []
        same.push(token)
        grouped.set(token.key, same)
      }
    })
    for (const [key, group] of grouped) {
      const matches = occurrences.get(key)
      if (matches?.length !== group.length) continue
      group.forEach((token, index) => {
        if (!matches[index] || !token.content.split('|', 1)[0].trim()) return
        decorations.push(Decoration.inline(token.from, token.to, { style: 'display:none', 'aria-hidden': 'true' }))
        decorations.push(Decoration.widget(token.from, () => render(token, opts), {
          key: token.from + ':' + token.key, side: -1, stopEvent: () => true,
        }))
      })
    }
  })
  return DecorationSet.create(doc, decorations)
}
