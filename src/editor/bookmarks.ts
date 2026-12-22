import { EditorView, GutterMarker, gutterLineClass, keymap } from '@codemirror/view'
import { StateField, StateEffect, RangeSet } from '@codemirror/state'

class Bookmark extends GutterMarker {
  elementClass = 'cm-hearth-bookmark'
}

const saved = new Map<string, number[]>()
const toggle = StateEffect.define<number>()
const mark = new Bookmark()

export function bookmarks(id: string = crypto.randomUUID()) {
  const state = StateField.define<RangeSet<GutterMarker>>({
    create({ doc }) {
      return RangeSet.of((saved.get(id) ?? []).filter(n => n <= doc.lines).map(n => mark.range(doc.line(n).from)))
    },
    update(value, tr) {
      if (!tr.docChanged && !tr.effects.some(e => e.is(toggle))) return value
      const lines = new Set<number>()
      for (let cursor = value.iter(); cursor.value; cursor.next()) {
        lines.add(tr.newDoc.lineAt(tr.changes.mapPos(cursor.from, 1)).number)
      }
      for (const e of tr.effects) if (e.is(toggle)) {
        if (lines.has(e.value)) lines.delete(e.value)
        else lines.add(e.value)
      }
      const sorted = [...lines].sort((a,b) => a - b)
      if (sorted.length) saved.set(id, sorted)
      else saved.delete(id)
      if (saved.size > 256) saved.delete(saved.keys().next().value!)
      return RangeSet.of(sorted.map(n => mark.range(tr.newDoc.line(n).from)))
    },
    provide: field => gutterLineClass.from(field),
  })
  function run(view: EditorView, command: string) {
    const current = view.state.doc.lineAt(view.state.selection.main.head).number
    const lines = saved.get(id)?.filter(n => n <= view.state.doc.lines) ?? []
    if (command === 'toggleBookmark') {
      view.dispatch({ effects: toggle.of(current) })
    } else if (lines.length) {
      const n = command === 'nextBookmark' ? lines.find(n => n > current) ?? lines[0]
        : lines.slice().reverse().find(n => n < current) ?? lines[lines.length - 1]
      view.dispatch({ selection: { anchor: view.state.doc.line(n).from }, scrollIntoView: true })
    } else return false
    view.focus()
    return true
  }
  return { run, extension: [
    state,
    EditorView.baseTheme({ '.cm-gutters .cm-hearth-bookmark': { backgroundColor:'#087368', color:'white', fontWeight:'bold' } }),
    keymap.of([
      { key:'Mod-F2', run: view => run(view, 'toggleBookmark') },
      { key:'F2', run: view => run(view, 'nextBookmark') },
      { key:'Shift-F2', run: view => run(view, 'previousBookmark') },
    ]),
  ] }
}
