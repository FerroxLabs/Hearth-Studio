import { attachmentDescription } from './attachment'
import { visualFind } from './find'
import { Editor, Extension, Node, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import { TaskList } from '@tiptap/extension-task-list'
import { TaskItem } from '@tiptap/extension-task-item'
import { Image } from '@tiptap/extension-image'
import { Link } from '@tiptap/extension-link'
import { Plugin, TextSelection, type Transaction } from '@tiptap/pm/state'
import type { Node as PMNode } from '@tiptap/pm/model'
import { applyPatches, lineEnding, sourceBlocks, tableSpans, vaultTableMarkdown, type Patch, type Span } from './source-map'
import type { EditorOptions, EditorHandle } from '../editor'
import { vaultDecorations } from './vault'
import { propertiesView } from './vault-properties'
import { bindEditorLink, localLink, webLink } from './links'

const Protected = Node.create({
  name: 'protectedSource',
  group: 'block',
  atom: true,
  addAttributes: () => ({ label: { default: 'Preserved in Source' }, properties: { default: null } }),
  renderHTML: ({ node }) => ['div', { class: 'protected-source', contenteditable: 'false' }, node.attrs.label],
})

function localImage(documentPath?: string | null) {
  const api = (window as Window & {
    hearth?: { image(path: string, relativePath: string): Promise<string> }
  }).hearth
  return Image.extend({
    renderHTML({ HTMLAttributes }) {
      return ['span', { class: 'image-reference' }, HTMLAttributes.alt || 'Image']
    },
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement('span')
        dom.className = 'image-reference'
        const src = String(node.attrs.src ?? '')
        const alt = String(node.attrs.alt ?? 'Image')
        dom.textContent = alt
        if (documentPath && api?.image && src && !/^(?:[\w+.-]+:|[/\\])/.test(src.trim())) {
          void api.image(documentPath, src).then(data => {
            // Only the native loader can supply a history-verified chart.
            // Keep it in an isolated image element, never inline SVG markup.
            if (!/^data:image\/(?:png|jpeg|gif|webp|svg\+xml);base64,/.test(data)) return
            const image = document.createElement('img')
            image.alt = alt
            image.src = data
            dom.replaceChildren(image)
          }).catch(() => { dom.title = 'Local image unavailable' })
        }
        return { dom }
      }
    },
  })
}

interface Block extends Span {
  node: PMNode
  protected: boolean
}

const children = (node: PMNode) => Array.from({ length: node.childCount }, (_, index) => node.child(index))
const empty = (node: PMNode) => node.type.name === 'paragraph' && node.childCount === 0

function wikiSpans(raw: string) {
  const code = [...raw.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)]
  return [...raw.matchAll(/(?<!\\)!?\[\[[^\r\n]*?(?<!\\)\]\]/g)]
    .filter(match => !code.some(span => match.index >= span.index && match.index < span.index + span[0].length))
    .map(match => ({ from: match.index, to: match.index + match[0].length }))
}

function sourceOffsets(raw: string, canonical: string, links: Span[]) {
  const offsets = [0]
  let position = 0
  for (let index = 0; index < canonical.length; index++) {
    const character = canonical[index]
    if (character === raw[position]) position++
    else if (character !== '\\' || (!/[\[\]]/.test(raw[position] ?? '') && !(raw[position] === '|' && links.some(link => position >= link.from && position < link.to)))
        || canonical[index + 1] !== raw[position]) throw new Error()
    offsets.push(position)
  }
  if (position !== raw.length) throw new Error()
  return offsets
}

interface EmbedInsertion { source: string; canonical: string }

function insertWikiEmbed(raw: string, before: string, after: string, links: Span[], embed: EmbedInsertion) {
  const candidates: number[] = []
  for (let at = after.indexOf(embed.canonical); at >= 0; at = after.indexOf(embed.canonical, at + 1)) {
    if (after.slice(0, at) + after.slice(at + embed.canonical.length) === before) candidates.push(at)
  }
  if (candidates.length !== 1) throw new Error()
  const canonicalAt = candidates[0]
  const at = canonicalAt === 0 ? 0 : canonicalAt === before.length ? raw.length
    : sourceOffsets(raw, before, links)[canonicalAt]
  if (links.some(link => at > link.from && at < link.to)) throw new Error()
  return raw.slice(0, at) + embed.source + raw.slice(at)
}

function patchAroundWikiLinks(raw: string, before: string, after: string, links: Span[]) {
  let start = 0
  let end = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  while (end < before.length - start && end < after.length - start
      && before[before.length - 1 - end] === after[after.length - 1 - end]) end++

  const offsets = sourceOffsets(raw, before, links)
  const from = offsets[start]
  const to = offsets[before.length - end]
  if (links.some(link => from < link.to && to > link.from)) throw new Error()
  return raw.slice(0, from) + after.slice(start, after.length - end) + raw.slice(to)
}

function tablePatches(raw: string, before: PMNode, after: PMNode, serialize: (node: PMNode) => string, vault: boolean, embed?: EmbedInsertion): Patch[] {
  const spans = tableSpans(raw, vault)
  if (before.childCount !== after.childCount || spans.length !== before.childCount) throw new Error()
  return children(before).flatMap((row, y) => {
    const next = after.child(y)
    if (row.childCount !== next.childCount || spans[y].length !== row.childCount) throw new Error()
    return children(row).flatMap((cell, x) => {
      const updated = next.child(x)
      if (cell.eq(updated)) return []
      if (cell.type !== updated.type || updated.childCount !== 1 || updated.firstChild?.type.name !== 'paragraph') throw new Error()
      const insert = serialize(updated.firstChild).trim().replace(/(?<!\\)\|/g, '\\|')
      const span = spans[y][x]
      const source = raw.slice(span.from, span.to)
      const links = source.includes('[[') ? wikiSpans(source) : []
      const original = cell.firstChild
      if (links.length && !original) throw new Error()
      const before = original ? serialize(original).trim().replace(/(?<!\\)\|/g, '\\|') : ''
      const replacement = embed ? insertWikiEmbed(source, before, insert, links, embed)
        : original && (links.length || source.includes('\\[')) ? patchAroundWikiLinks(source, before, insert, links) : insert
      return [{ ...span, insert: replacement }]
    })
  })
}

function trimTransientSpace(node: JSONContent): JSONContent {
  const content = node.content?.map(trimTransientSpace)
  if (content && ['paragraph', 'heading'].includes(node.type ?? '')) {
    const last = content.at(-1)
    if (last?.type === 'text' && last.text) {
      last.text = last.text.replace(/[ \t]+$/, '')
      if (!last.text) content.pop()
    }
  }
  return { ...node, content: content?.length ? content : undefined }
}

function equivalent(actual: PMNode, expected: PMNode) {
  return actual.eq(expected) || JSON.stringify(trimTransientSpace(actual.toJSON()))
    === JSON.stringify(trimTransientSpace(expected.toJSON()))
}

export function mountVisual(host: HTMLElement, opts: EditorOptions): EditorHandle {
  let source = opts.text
  let blocks: Block[] = []
  let ready = false
  let accepted: string | undefined
  let editor: Editor
  function parse(text: string): Block[] {
    const vault = !!opts.onVaultLink
    const mapped = sourceBlocks(text, vault).map(block => {
      const nodes = block.protected ? [] : editor.markdown!.parse(vault && block.table ? vaultTableMarkdown(block.markdown) : block.markdown).content ?? []
      const protectedBlock = block.protected || nodes.length !== 1
      const json = protectedBlock ? {
        type: 'protectedSource',
        attrs: {
          label: block.markdown.split('\n')[0].slice(0, 80),
          properties: opts.onVaultLink && block.from === 0 && /^---[ \t]*\n(?:[\s\S]*\n)?(?:---|\.\.\.)[ \t]*(?:\n|$)/.test(block.markdown)
            ? block.markdown.trimEnd() : null,
        },
      } : nodes[0]
      return { ...block, protected: protectedBlock, node: editor.schema.nodeFromJSON(json) }
    })
    if (!mapped.length) return [{
      from: text.length, to: text.length, protected: false, node: editor.schema.nodes.paragraph.create(),
    }]
    return mapped
  }
  const serialize = (node: PMNode) => empty(node) ? '' :
    editor.markdown!.serialize({ type: 'doc', content: [node.toJSON()] })
  function mapEdit(transaction: Transaction, before: PMNode) {
    const after = transaction.doc
    const embed = transaction.getMeta('vault-embed') as EmbedInsertion | undefined
    let changedFrom = before.content.size
    let changedTo = 0
    transaction.mapping.maps.forEach((map, index) => {
      const toOld = transaction.mapping.slice(0, index).invert()
      map.forEach((from, to) => {
        changedFrom = Math.min(changedFrom, toOld.map(from, -1))
        changedTo = Math.max(changedTo, toOld.map(to, 1))
      })
    })
    const startBlock = before.resolve(changedFrom).index(0)
    const endBlock = before.resolve(Math.max(changedTo, changedFrom)).indexAfter(0)
    const previous = children(before)
    const next = children(after)
    let first = 0
    let tail = 0
    while (first < startBlock && first < previous.length && first < next.length && previous[first].eq(next[first])) first++
    while (tail < previous.length - Math.max(first, endBlock) && tail < next.length - first
        && previous[previous.length - 1 - tail].eq(next[next.length - 1 - tail])) tail++
    const old = blocks.slice(first, previous.length - tail)
    const fresh = next.slice(first, next.length - tail)
    if (old.some(block => block.protected) || fresh.some(node => node.type.name === 'protectedSource')) throw new Error()
    const from = old[0]?.from ?? blocks[first]?.from ?? source.length
    const to = old.at(-1)?.to ?? from
    const raw = source.slice(from, to)
    const eol = lineEnding(raw || source)
    let replacement: string
    let updated: string
    if (old.length === 1 && transaction.getMeta('deleted-table') === old[0].node && fresh.every(empty)) {
      replacement = ''
      updated = source.slice(0, from) + source.slice(to)
    } else if (old.length === 1 && fresh.length === 1 && old[0].node.type.name === 'table' && fresh[0].type.name === 'table') {
      replacement = transaction.getMeta('table-source') ?? applyPatches(raw, tablePatches(raw, old[0].node, fresh[0], serialize, !!opts.onVaultLink, embed))
      updated = source.slice(0, from) + replacement + source.slice(to)
    } else {
      let insert = fresh.map(serialize).join('\n\n').replaceAll('\n', eol)
      const links = raw.includes('[[') && old.some(block => block.node.type.name !== 'codeBlock') ? wikiSpans(raw) : []
      if (embed || links.length || raw.includes('\\[')) {
        const before = old.map(block => serialize(block.node)).join('\n\n').replaceAll('\n', eol)
        insert = embed ? insertWikiEmbed(raw, before, insert, links, embed)
          : patchAroundWikiLinks(raw, before, insert, links)
      }
      if (insert && from === to && source) {
        if (from === source.length && !source.endsWith(eol + eol)) insert = eol + eol + insert
        else if (from < source.length) insert += eol + eol
      }
      replacement = insert
      updated = source.slice(0, from) + insert + source.slice(to)
    }
    if (old.length === 1 && fresh.length === 1 && old[0].node.type === fresh[0].type
        && !empty(fresh[0]) && from < to && replacement && !/\[|^---(?:\s|$)/m.test(replacement)) {
      // A single source block with a stable structure can be checked independently.
      const fragment = parse(replacement)
      if (fragment.length === 1 && equivalent(fragment[0].node, fresh[0])) {
        const shift = updated.length - source.length
        const mapped = [
          ...blocks.slice(0, first),
          { from: from + fragment[0].from, to: from + fragment[0].to, protected: false, node: fresh[0] },
          ...blocks.slice(first + 1).map(block => ({ ...block, from: block.from + shift, to: block.to + shift })),
        ]
        return { blocks: mapped, source: updated }
      }
    }
    const real = parse(updated).filter(entry => !empty(entry.node))
    const expected = next.filter(node => !empty(node))
    if (real.length !== expected.length || real.some((entry, index) => !equivalent(entry.node, expected[index]))) throw new Error()
    let index = 0
    const mapped = next.map(node => {
      if (!empty(node)) return { ...real[index++], node }
      const at = real[index]?.from ?? updated.length
      return { from: at, to: at, protected: false, node }
    })
    return { blocks: mapped, source: updated }
  }
  const staged = new WeakMap<Transaction, ReturnType<typeof mapEdit>>()
  let decorated: PMNode | undefined
  let decorations: ReturnType<typeof vaultDecorations>
  const guard = Extension.create({
    addProseMirrorPlugins: () => [new Plugin({
      props: {
        decorations(state) {
          if (decorated !== state.doc) {
            decorated = state.doc
            decorations = vaultDecorations(state.doc, blocks.map(block => source.slice(block.from, block.to)), opts)
          }
          return decorations
        },
      },
      state: {
        init: () => null,
        apply(transaction, value) {
          const result = staged.get(transaction)
          if (result) {
            if (source !== result.source) accepted = result.source
            source = result.source
            blocks = result.blocks
          }
          return value
        },
      },
      filterTransaction(transaction, state) {
        if (!ready || !transaction.docChanged) return true
        try {
          staged.set(transaction, mapEdit(transaction, state.doc))
          return true
        } catch {
          opts.onError('This visual edit cannot be mapped safely. Use Source.')
          return false
        }
      },
    })],
  })
  function getSelection() {
    const { from, to } = editor.state.selection
    return editor.state.doc.textBetween(from, to, '\n')
  }
  let finder: ReturnType<typeof visualFind> | undefined
  const attachments = new AbortController()
  let attaching = false
  function attach(files: FileList | undefined, at?: number) {
    if (!files?.length || opts.mode !== 'Write') return false
    const file = files[0]
    if (!Array.from(files).some(entry => entry.type.startsWith('image/'))) return false
    if (attaching) { opts.onError('Finish the current image insertion first.'); return true }
    const bridge = (window as Window & { hearth?: { attachImage(path: string, bytes: Uint8Array): Promise<string | null> } }).hearth
    const path = opts.path
    if (!path || !bridge?.attachImage) opts.onError('Save your Markdown file before attaching an image.')
    else if (files.length !== 1 || file.size > 20 * 1024 * 1024) opts.onError('Attach one image up to 20 MiB at a time.')
    else if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) opts.onError('Choose a PNG, JPEG, GIF or WebP image.')
    else {
      attaching = true
      const { doc, selection } = editor.state
      void attachmentDescription(path,attachments.signal).then(async alt => {
        if (alt === null || editor.isDestroyed) return
        const buffer=await file.arrayBuffer()
        if (editor.isDestroyed || doc !== editor.state.doc || !selection.eq(editor.state.selection)) return
        const src=await bridge.attachImage(path,new Uint8Array(buffer))
        if (!src) return
        if (editor.isDestroyed || doc !== editor.state.doc || !selection.eq(editor.state.selection)) {
          opts.onError('Image copied as ' + src + '. Use Insert Image to place it in the document.')
          return
        }
        const place = editor.chain().focus()
        if (at !== undefined) place.setTextSelection(at)
        place.setImage({ src, alt }).run()
        if (doc === editor.state.doc) opts.onError('Image copied as ' + src + '. Insert it on a blank line.')
      }).catch(error => opts.onError(String(error))).finally(()=>{ attaching=false })
    }
    return true
  }
  function resizeTable(command: string) {
    const { state, view } = editor
    const point = state.selection.$from
    const block = blocks[point.index(0)]
    if (block?.node.type.name !== 'table' || point.depth < 3) {
      opts.onError('Place the caret in a table cell first.')
      return
    }
    const row = point.index(1)
    const col = point.index(2)
    const raw = source.slice(block.from, block.to)
    const lines = raw.split(/\r\n|\r|\n/)
    const columns = block.node.child(0).childCount
    if (command === 'deleteTable') { editor.chain().focus().setMeta('deleted-table', block.node).deleteTable().run(); return }
    if (command === 'deleteRow' && row === 0) { opts.onError('The header row is required for Markdown tables.'); return }
    if (command === 'deleteColumn' && columns === 1) { opts.onError('Use Delete Table to remove the last column.'); return }
    if (command === 'addRowAfter') lines.splice(row + 2, 0, '|' + '   |'.repeat(columns))
    else if (command === 'deleteRow') lines.splice(row + 1, 1)
    else {
      for (let i = 0; i < lines.length; i++) {
        const cells = tableSpans(lines[i], !!opts.onVaultLink)[0]
        if (cells.length !== columns) { opts.onError('Use Source to edit this irregular table.'); return }
        const values = cells.map(cell => lines[i].slice(cell.from, cell.to))
        if (command === 'addColumnAfter') values.splice(col + 1, 0, i === 1 ? '---' : '')
        else values.splice(col, 1)
        lines[i] = '| ' + values.join(' | ') + ' |'
      }
    }
    const replacement = lines.join(lineEnding(raw))
    const updated = parse(replacement)
    if (updated.length !== 1 || updated[0].node.type.name !== 'table') { opts.onError('This table needs a Source edit.'); return }
    const start = point.before(1)
    const table = updated[0].node
    const tr = state.tr.replaceWith(start, start + block.node.nodeSize, table).setMeta('table-source', replacement)
    const y = Math.min(row + Number(command === 'addRowAfter'), table.childCount - 1)
    const x = Math.min(col + Number(command === 'addColumnAfter'), table.child(y).childCount - 1)
    const size = (nodes: PMNode[]) => nodes.reduce((total, n) => total + n.nodeSize, 0)
    const caret = start + 4 + size(children(table).slice(0, y)) + size(children(table.child(y)).slice(0, x))
    view.dispatch(tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView())
    view.focus()
  }
  editor = new Editor({
    element: host,
    editable: opts.mode === 'Write',
    extensions: [
      StarterKit.configure({ undoRedo: false, link: false }),
      Link.extend({
        addMarkView() {
          return ({ mark }) => {
            const dom = document.createElement('a')
            const href = String(mark.attrs.href ?? '')
            const web = webLink(href)
            if (web && opts.onOpenExternal) {
              bindEditorLink(dom, () => opts.onOpenExternal?.(web), 'Open link in browser', opts.mode === 'Write')
            } else if (opts.onOpenRelative && localLink(href, !!opts.onVaultLink)) {
              dom.dataset.documentLink = href
              bindEditorLink(dom, () => opts.onOpenRelative?.(href), 'Open local document', opts.mode === 'Write')
            }
            return { dom, contentDOM: dom }
          }
        },
      }).configure({ openOnClick: false, enableClickSelection: true }),
      Markdown.configure({ markedOptions: { gfm: true } }),
      TableKit,
      TaskList.configure({ HTMLAttributes:{style:'list-style:none;padding-left:1em'} }),
      TaskItem.configure({ nested:true, HTMLAttributes:{style:'display:flex;align-items:baseline;gap:.55em'} }), localImage(opts.path),
      Protected.extend({
        addNodeView() {
          return ({ node }) => {
            if (node.attrs.properties !== null) {
              return { dom: propertiesView(node.attrs.properties, opts), stopEvent: () => true, ignoreMutation: () => true }
            }
            const dom = document.createElement('div')
            dom.className = 'protected-source'
            dom.contentEditable = 'false'
            dom.textContent = node.attrs.label
            return { dom }
          }
        },
      }),
      guard,
    ],
    editorProps: {
      attributes: opts.mode === 'Read'
        ? { 'aria-label': 'Read document', tabindex: '0', 'aria-readonly': 'true' }
        : { 'aria-label': 'Markdown document' },
      handleKeyDown(_view, event) {
        if (!(event.metaKey || event.ctrlKey) || event.isComposing) return false
        if (event.key.toLowerCase() === 'z') {
          if (event.shiftKey) opts.onRedo()
          else opts.onUndo()
          return true
        }
        if (event.key.toLowerCase() === 'y') { opts.onRedo(); return true }
        return false
      },
      handleDOMEvents: {
        drop(view, event) {
          const files = event.dataTransfer?.files
          if (!files?.length || !Array.from(files).some(entry => entry.type.startsWith('image/'))) return false
          event.preventDefault()
          event.stopPropagation()
          return attach(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos)
        },
        paste(_view, event) {
          if (!attach(event.clipboardData?.files)) return false
          event.preventDefault()
          return true
        },
      },
      handlePaste(_view, event) {
        if (!event.clipboardData) return false
        const text = event.clipboardData.getData('text/plain')
        if (!text) return true
        const formatted = /(^#{1,6} |^[-*] |\*\*|\]\()/m.test(text)
        if (formatted && window.confirm('Paste as editable Markdown? Cancel keeps plain text.')) {
          try {
            editor.commands.insertContent(parse(text).map(block => block.node.toJSON()))
          } catch {
            opts.onError('Paste could not be mapped safely. Use Source.')
          }
        } else {
          const lines = text.split(/\r\n|\r|\n/)
          if (lines.length === 1) editor.view.dispatch(editor.state.tr.insertText(text))
          else editor.commands.insertContent(lines.map(line => ({ type: 'paragraph',
            content: line ? [{ type: 'text', text: line }] : undefined })))
        }
        return true
      },
    },
    onSelectionUpdate() { if (ready) opts.onSelection(getSelection()) },
    onUpdate() {
      if (accepted === undefined) return
      const text = accepted
      accepted = undefined
      opts.onChange(text)
    },
  })
  try {
    blocks = parse(source)
    editor.commands.setContent({ type: 'doc', content: blocks.map(block => block.node.toJSON()) }, { emitUpdate: false })
    ready = true
  } catch {
    editor.setEditable(false)
    opts.onError('Markdown source could not be mapped. Use Source to edit this document.')
  }
  return {
    destroy: () => { attachments.abort(); finder?.close(); editor.destroy() },
    linkHref: () => editor.getAttributes('link').href || '',
    focus: () => { editor.commands.focus() },
    getSelection,
    getPosition: () => ({ anchor: editor.state.selection.anchor, head: editor.state.selection.head }),
    restorePosition(position) {
      const doc = editor.state.doc
      const clamp = (offset: number) => doc.resolve(Math.min(doc.content.size, Math.max(0, offset)))
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.between(clamp(position.anchor), clamp(position.head))))
    },
    reveal(text) {
      function find(passage: string) {
        let position: number | undefined
        editor.state.doc.descendants((node, pos) => {
          if (position !== undefined) return false
          if (!node.isTextblock) return true
          const offset = node.textContent.indexOf(passage)
          if (offset >= 0) position = pos + 1 + offset
          return false
        })
        return position
      }
      let passage = text
      let position = find(passage)
      if (position === undefined) {
        passage = text.trimEnd().replace(/^ {0,3}(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/, '')
        if (passage && passage !== text) position = find(passage)
      }
      if (position === undefined) return
      const selection = { from: position, to: position + passage.length }
      if (opts.mode === 'Read') {
        const { view } = editor
        view.dom.focus({ preventScroll: true })
        const start = view.domAtPos(selection.from, 1)
        const end = view.domAtPos(selection.to, -1)
        view.dom.ownerDocument.getSelection()?.setBaseAndExtent(start.node, start.offset, end.node, end.offset)
        editor.chain().setTextSelection(selection).scrollIntoView().run()
      } else {
        editor.chain().focus().setTextSelection(selection).scrollIntoView().run()
      }
    },
    revealAnchor(fragment) {
      const bare = fragment.replace(/^#/, '').trim().toLowerCase()
      if (!bare) return false
      let found: number | undefined
      editor.state.doc.descendants((node, pos) => {
        if (found !== undefined) return false
        if (bare.startsWith('^') && node.isTextblock) {
          const text = node.textContent.trimEnd().toLowerCase()
          if (text === bare || text.endsWith(' ' + bare)) found = pos + 1
        } else if (node.type.name === 'heading' && node.textContent.trim().toLowerCase() === bare) {
          found = pos + 1
        }
        return found === undefined
      })
      if (found === undefined) return false
      const position = found
      const view = editor.view
      view.dom.focus({ preventScroll: true })
      editor.commands.setTextSelection(position)
      view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
        if (editor.isDestroyed || !view.dom.isConnected || view.state.selection.head !== position) return
        const resolved = view.domAtPos(position, 1).node
        const target = resolved.nodeType === 1 ? resolved as Element : resolved.parentElement
        target?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
      })
      return true
    },
    command(name, arg, altText='') {
      if (name === 'find') {
        if (finder?.open()) finder.focus()
        else finder = visualFind(host, editor)
        return
      }
      if (opts.mode !== 'Write' || !ready) return
      const chain = editor.chain().focus()
      switch (name) {
        case 'undo': opts.onUndo(); break
        case 'redo': opts.onRedo(); break
        case 'bold': chain.toggleBold().run(); break
        case 'italic': chain.toggleItalic().run(); break
        case 'strike': chain.toggleStrike().run(); break
        case 'heading': if (/^[1-6]$/.test(arg ?? '')) chain.toggleHeading({ level: Number(arg) as 1 | 2 | 3 | 4 | 5 | 6 }).run(); break
        case 'paragraph': chain.setParagraph().run(); break
        case 'bulletList': chain.toggleBulletList().run(); break
        case 'orderedList': chain.toggleOrderedList().run(); break
        case 'taskList': chain.toggleTaskList().run(); break
        case 'blockquote': chain.toggleBlockquote().run(); break
        case 'codeBlock': chain.toggleCodeBlock().run(); break
        case 'horizontalRule': chain.setHorizontalRule().run(); break
        case 'addRowAfter': case 'addColumnAfter': case 'deleteRow': case 'deleteColumn': case 'deleteTable':
          resizeTable(name); break
        case 'unlink': chain.extendMarkRange('link').unsetLink().run(); break
        case 'link': {
          if (!arg) break
          if (editor.state.selection.empty && editor.isActive('link')) chain.extendMarkRange('link').setLink({ href: arg }).run()
          else if (editor.state.selection.empty) {
            chain.insertContent({ type: 'text', text: arg, marks: [{ type: 'link', attrs: { href: arg } }] }).run()
            editor.view.dispatch(editor.state.tr.removeStoredMark(editor.schema.marks.link))
          } else chain.setLink({ href: arg }).run()
          break
        }
        case 'embed': {
          if (!opts.onVaultLink || !arg || !/\.(?:md|markdown|png|jpe?g|gif|webp)$/i.test(arg)
              || /^\/|[\[\]?#|:\\\x00-\x1f]/.test(arg)
              || arg.split('/').some(part => !part || part === '.' || part === '..')) {
            opts.onError('Choose a note or image inside the vault.')
            break
          }
          const { state, view } = editor
          const at = state.selection.to
          const point = state.doc.resolve(at)
          if (!point.parent.isTextblock || point.parent.type.spec.code
              || point.marks().some(mark => mark.type.spec.code || mark.type.name === 'link')) {
            opts.onError('Place the caret in ordinary text to insert a vault embed.')
            break
          }
          const source = `![[${arg}]]`
          const canonical = serialize(editor.schema.nodes.paragraph.create(null, editor.schema.text(source)))
          view.dispatch(state.tr.insertText(source, at, at).setMeta('vault-embed', { source, canonical }).scrollIntoView())
          view.focus()
          break
        }
        case 'image':
          if (/[\[\]\\\r\n]/.test(altText)) opts.onError('Use plain alt text without brackets, backslashes or line breaks.')
          else if (arg) chain.setImage({ src: arg.trim().replaceAll(' ', '%20'), alt: altText.trim() }).run()
          break
        case 'table': chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); break
      }
    },
  }
}
