import { bookmarks } from './editor/bookmarks'
import { EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, drawSelection } from '@codemirror/view'
import { defaultKeymap } from '@codemirror/commands'
import { gotoLine, openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { markdown } from '@codemirror/lang-markdown'
import { javascript } from '@codemirror/lang-javascript'
import { json } from '@codemirror/lang-json'
import { python } from '@codemirror/lang-python'
import { html } from '@codemirror/lang-html'
import { css } from '@codemirror/lang-css'
import { applyPatches, lineEnding, lineMap, type Patch } from './editor/source-map'
import { mountVisual } from './editor/visual'

export interface EditorOptions {
  text: string
  mode: 'Write' | 'Source' | 'Read'
  kind: string
  bookmarkKey?: string
  path?: string | null
  onOpenRelative?(href: string): void
  onOpenExternal?(url: string): void
  onVaultLink?(target: string): void
  vaultImage?(target: string): Promise<string>
  vaultPreview?(target: string): Promise<string>
  onChange(text: string): void
  onError(message: string): void
  onCursor?(line:number, column:number):void
  onSelection(selection: string): void
  onUndo(): void
  onRedo(): void
}

export interface EditorPosition { anchor: number; head: number }

export interface EditorHandle {
  linkHref?(): string
  getPosition(): EditorPosition
  restorePosition(position: EditorPosition): void
  destroy(): void
  focus(): void
  command(name: string, arg?: string, altText?: string): void
  getSelection(): string
  reveal(text: string): void
  revealAnchor(fragment: string): boolean
}

function language(kind: string) {
  switch (kind.toLowerCase()) {
    case 'md': case 'markdown': return markdown()
    case 'js': case 'javascript': return javascript({ jsx: true })
    case 'ts': case 'typescript': return javascript({ typescript: true, jsx: true })
    case 'json': return json()
    case 'py': case 'python': return python()
    case 'html': return html()
    case 'css': return css()
    default: return []
  }
}

function mountSource(host: HTMLElement, options: EditorOptions): EditorHandle {
  const marks = bookmarks(options.bookmarkKey)
  let source = options.text
  let map = lineMap(source)
  const readOnly = options.mode === 'Read'
  function selection() {
    const { from, to } = view.state.selection.main
    return source.slice(map.rawOffset(from), map.rawOffset(to))
  }
  const undo = () => { options.onUndo(); return true }
  const redo = () => { options.onRedo(); return true }
  const view = new EditorView({
    parent: host,
    state: EditorState.create({
      doc: map.normalized,
      extensions: [
        marks.extension, lineNumbers(), drawSelection(), search({ top: true }), language(options.kind),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        EditorState.allowMultipleSelections.of(true),
        EditorState.readOnly.of(readOnly),
        EditorView.editable.of(!readOnly),
        EditorView.contentAttributes.of({ 'aria-label': readOnly ? 'Read text' : 'Source document' }),
        keymap.of([
          { key: 'Mod-z', run: undo, preventDefault: true },
          { key: 'Mod-Shift-z', run: redo, preventDefault: true },
          { key: 'Mod-y', run: redo, preventDefault: true },
          ...searchKeymap, ...defaultKeymap,
        ]),
        EditorView.updateListener.of(update => {
          if (update.docChanged) {
            const patches: Patch[] = []
            const eol = lineEnding(source)
            update.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
              patches.push({ from: map.rawOffset(from), to: map.rawOffset(to), insert: inserted.toString().replaceAll('\n', eol) })
            })
            source = applyPatches(source, patches)
            map = lineMap(source)
            options.onChange(source)
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head
            const line = update.state.doc.lineAt(head)
            options.onCursor?.(line.number, head - line.from + 1)
            options.onSelection(selection())
          }
        }),
      ],
    }),
  })
  function select(from: number, to = from) {
    view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true })
    view.focus()
  }
  return {
    destroy: () => view.destroy(),
    focus: () => view.focus(),
    getSelection: selection,
    getPosition: () => ({ anchor: view.state.selection.main.anchor, head: view.state.selection.main.head }),
    restorePosition(position) {
      const clamp = (offset: number) => Math.min(view.state.doc.length, Math.max(0, offset))
      view.dispatch({ selection: { anchor: clamp(position.anchor), head: clamp(position.head) } })
    },
    reveal(text) {
      const normalized = lineMap(text).normalized
      const index = map.normalized.indexOf(normalized)
      if (index >= 0) select(index, index + normalized.length)
    },
    revealAnchor(fragment) {
      const bare = fragment.replace(/^#/, '').trim()
      const lines = map.normalized.split('\n')
      const number = lines.findIndex(line => bare.startsWith('^')
        ? line.trimEnd().endsWith(' ' + bare) || line.trim() === bare
        : /^#{1,6}\s/.test(line) && line.replace(/^#{1,6}\s+|\s+#+\s*$/g, '').trim().toLowerCase() === bare.toLowerCase())
      if (number < 0) return false
      const position = view.state.doc.line(number + 1).from
      select(position)
      view.dom.ownerDocument.defaultView?.requestAnimationFrame(() => {
        if (view.dom.isConnected && view.state.selection.main.head === position) {
          view.dispatch({ effects: EditorView.scrollIntoView(position, { y: 'center' }) })
        }
      })
      return true
    },
    command(name, arg) {
      switch (name) {
        case 'find': case 'replace': openSearchPanel(view); break
        case 'undo': undo(); break
        case 'redo': redo(); break
        case 'toggleBookmark': case 'nextBookmark': case 'previousBookmark':
          if (!marks.run(view, name)) options.onError('Use Toggle Bookmark to mark a line first.')
          break
        case 'goToLine': {
          if (!arg) { gotoLine(view); break }
          const line = Number(arg)
          if (Number.isInteger(line) && line > 0 && line <= view.state.doc.lines) select(view.state.doc.line(line).from)
          else options.onError('Enter a line number within the document.')
          break
        }
      }
    },
  }
}

export function mountEditor(host: HTMLElement, options: EditorOptions): EditorHandle {
  const visual = options.mode !== 'Source' && ['md', 'markdown'].includes(options.kind.toLowerCase())
  return visual ? mountVisual(host, options) : mountSource(host, options)
}
