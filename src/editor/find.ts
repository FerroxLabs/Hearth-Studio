import type { Editor } from '@tiptap/core'

export function visualFind(host: HTMLElement, editor: Editor) {
  const form = document.createElement('form')
  form.setAttribute('role', 'search')
  form.style.cssText = 'position:sticky;top:0;z-index:3;background:white;padding:8px;display:flex;align-items:center;gap:6px;border-bottom:1px solid var(--line);flex-wrap:wrap'
  const input = document.createElement('input')
  input.type = 'search'
  input.placeholder = 'Find in document'
  input.setAttribute('aria-label', input.placeholder)
  input.style.cssText = 'min-width:80px;flex:1'
  const count = document.createElement('span')
  count.setAttribute('aria-live', 'polite')
  form.append(input, count)
  let index = -1
  function find(step: number) {
    const hits: number[] = []
    const needle = input.value
    if (needle) {
      const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
      editor.state.doc.descendants((node, pos) => {
        if (!node.isTextblock) return true
        const text = node.textBetween(0, node.content.size, '', '\u0000')
        for (const m of text.matchAll(pattern)) hits.push(pos + 1 + m.index)
        return false
      })
    }
    index = hits.length ? (index + step + hits.length) % hits.length : -1
    count.textContent = !needle ? '' : !hits.length ? 'No matches' : (index + 1) + ' of ' + hits.length
    if (index < 0) return
    const from = hits[index]
    editor.commands.setTextSelection({ from, to: from + needle.length })
    const { view } = editor
    const start = view.domAtPos(from, 1)
    const end = view.domAtPos(from + needle.length, -1)
    const range = document.createRange()
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    const block = start.node instanceof Element ? start.node : start.node.parentElement
    block?.scrollIntoView?.({ block: 'center' })
    CSS.highlights.set('hearth-match', new Highlight(range))
  }
  function close() {
    CSS.highlights.delete('hearth-match')
    form.remove()
  }
  for (const [name, action] of [
    ['Previous', () => find(-1)], ['Next', () => find(1)], ['Close', () => { close(); editor.view.focus() }],
  ] as const) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = name
    button.onclick = action
    form.append(button)
  }
  const style = document.createElement('style')
  style.textContent = '::highlight(hearth-match) { background-color:#ffda80;color:#162b38 }'
  form.append(style)
  input.oninput = () => { CSS.highlights.delete('hearth-match'); index = -1; find(1) }
  form.onsubmit = event => { event.preventDefault(); find(1) }
  form.onkeydown = event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); editor.view.focus() }
    if (event.key === 'Enter') { event.preventDefault(); find(event.shiftKey ? -1 : 1) }
  }
  host.prepend(form)
  input.focus({ preventScroll: true })
  return { close, open: () => form.isConnected, focus: () => { input.focus({ preventScroll: true }); input.select() } }
}
