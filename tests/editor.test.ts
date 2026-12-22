// @vitest-environment jsdom
import { expect, test, vi } from 'vitest'
import type { Editor } from '@tiptap/core'
import { EditorView } from '@codemirror/view'
import { mountEditor, type EditorOptions } from '../src/editor'

const fixture = '---\r\ntitle: Here\n---\r\n\r\n<!-- keep -->\n\n[ref]: https://example.invalid\r\n\n# Heading\n\n| Name | Cost |\r\n| :--- | ---: |\n| A    |  120 |\r\n\n::custom\n'

function setup(text: string, mode: 'Write' | 'Read' | 'Source', onOpenRelative?: (href: string) => void, vault: Partial<EditorOptions> = {}) {
  const host = document.createElement('div')
  document.body.append(host)
  const onChange = vi.fn()
  const onError = vi.fn()
  const onUndo = vi.fn()
  const handle = mountEditor(host, { text, mode, kind: 'markdown', onChange, onError,
    onSelection: vi.fn(), onOpenRelative, onUndo, onRedo: vi.fn(), ...vault })
  return { host, onChange, onError, onUndo, handle }
}

test('changes a real visual table node and preserves every other source character', () => {
  const { host, onChange, onError, handle } = setup(fixture, 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    let position = -1
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === '120') position = pos
    })
    expect(position).toBeGreaterThan(0)
    editor.view.dispatch(editor.state.tr.insertText('180', position, position + 3))
    expect(onError).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledExactlyOnceWith(fixture.replace('120', '180'))
  } finally { handle.destroy(); host.remove() }
})

test('refuses removal of preserved source', () => {
  const { host, onChange, onError, handle } = setup(fixture, 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.firstChild!.nodeSize))
    expect(onError).toHaveBeenCalledOnce()
    expect(onChange).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test('CodeMirror offsets keep mixed endings and undo delegates to the shell', () => {
  const { host, onChange, onUndo, handle } = setup('one\r\ntwo\nthree\rfour', 'Source')
  try {
    const view = EditorView.findFromDOM(host.querySelector('.cm-editor')!)!
    view.dispatch({ changes: { from: 4, to: 7, insert: 'TWO' } })
    expect(onChange).toHaveBeenCalledExactlyOnceWith('one\r\nTWO\nthree\rfour')
    handle.command('undo')
    expect(onUndo).toHaveBeenCalledOnce()
  } finally { handle.destroy(); host.remove() }
})

test.each([
  ['', '', 'Two words here', 'Two words here'],
  ['# Heading', 'Heading', ' two words', '# Heading two words'],
  ['| Name |\n| --- |\n| Cell |', 'Cell', ' two words', '| Name |\n| --- |\n| Cell two words |'],
])('accepts spaces typed one by one in %s', (text, fragment, typing, expected) => {
  const { host, onChange, onError, handle } = setup(text, 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    let position = 1
    editor.state.doc.descendants((node, pos) => {
      if (node.text === fragment) position = pos + fragment.length
    })
    for (const key of typing) {
      editor.view.dispatch(editor.state.tr.insertText(key, position, position))
      position++
    }
    expect(onError).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenLastCalledWith(expected)
  } finally { handle.destroy(); host.remove() }
})

test('visual typing and backspace join ordinary paragraphs', () => {
  const { host, onChange, onError, handle } = setup('First paragraph', 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    editor.commands.setTextSelection(16)
    editor.commands.splitBlock()
    editor.view.dispatch(editor.state.tr.insertText('Second paragraph'))
    expect(onChange).toHaveBeenLastCalledWith('First paragraph\n\nSecond paragraph')
    editor.commands.setTextSelection(18)
    editor.commands.joinBackward()
    expect(onChange).toHaveBeenLastCalledWith('First paragraphSecond paragraph')
    expect(onError).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test('heading and link formatting round trips through canonical source', () => {
  const { host, onChange, onError, handle } = setup('Head\n\nLink', 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    editor.commands.setTextSelection(2)
    editor.commands.toggleHeading({ level: 2 })
    expect(onChange).toHaveBeenLastCalledWith('## Head\n\nLink')
    editor.commands.setTextSelection({ from: 7, to: 11 })
    editor.commands.setLink({ href: 'https://example.invalid' })
    expect(onChange).toHaveBeenLastCalledWith('## Head\n\n[Link](https://example.invalid)')
    expect(onError).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test.each(['Write', 'Read'] as const)('opens local links deliberately in %s', mode => {
  const onOpenRelative = vi.fn()
  const { host, handle } = setup('[Crew](Crew%20notes.md) and [External](https://example.invalid/read.md).', mode, onOpenRelative)
  try {
    const [local, external] = host.querySelectorAll('a')
    expect(local.getAttribute('href')).toBe('#')
    expect(external.hasAttribute('href')).toBe(false)
    local.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(onOpenRelative).toHaveBeenCalledTimes(1)
    local.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true }))
    expect(onOpenRelative).toHaveBeenLastCalledWith('Crew%20notes.md')
    external.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
    expect(onOpenRelative).toHaveBeenCalledTimes(2)
  } finally { handle.destroy(); host.remove() }
})

test.each([
  '## [[A name]]',
  'See [[Note|alias]] and ![[Map.png]]',
  'See \\[[Literal]]',
  'See [[Name]], \\[\\[Name\\]\\], and `[[Name]]` in code',
])('preserves source wiki notation when appending to %s', text => {
  const { host, onChange, onError, handle } = setup(text, 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    const position = editor.state.doc.firstChild!.nodeSize - 1
    editor.view.dispatch(editor.state.tr.insertText(' check', position, position))
    expect(onError).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenLastCalledWith(text + ' check')
  } finally { handle.destroy(); host.remove() }
})

test('blocks a visual edit inside an existing wiki link', () => {
  const { host, onChange, onError, handle } = setup('## [[A name]]', 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    editor.view.dispatch(editor.state.tr.insertText('new ', 3, 3))
    expect(onChange).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledOnce()
  } finally { handle.destroy(); host.remove() }
})

test('wiki notation stays intact when typing next to it in a table cell', () => {
  const text = '| Link |\r\n| --- |\n| [[A note]] |'
  const { host, onChange, onError, handle } = setup(text, 'Write')
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    let position = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.text === '[[A note]]') position = pos + node.nodeSize
    })
    expect(position).toBeGreaterThan(0)
    editor.view.dispatch(editor.state.tr.insertText(' check', position, position))
    expect(onError).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenLastCalledWith(text.replace('[[A note]]', '[[A note]] check'))
  } finally { handle.destroy(); host.remove() }
})

test.each(['Write', 'Read'] as const)('vault mode shows aliases that open on a regular or modified click in %s', mode => {
  const onVaultLink = vi.fn()
  const text = 'See [[Notes/Trip#Arrivals|the route]], \\[\\[Notes/Trip#Arrivals\\|the route\\]\\], and `[[Code]]`.'
  const { host, onChange, handle } = setup(text, mode, undefined, { onVaultLink })
  try {
    const links = host.querySelectorAll<HTMLAnchorElement>('.vault-link')
    expect(links).toHaveLength(1)
    expect(links[0].textContent).toBe('the route')
    links[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(onVaultLink).toHaveBeenCalledTimes(1)
    links[0].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }))
    expect(onVaultLink).toHaveBeenLastCalledWith('Notes/Trip#Arrivals')
    expect(onChange).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test('renders escaped table aliases, bounded image widths and nonrecursive note previews', async () => {
  const onVaultLink = vi.fn()
  const vaultImage = vi.fn(async () => 'data:image/png;base64,iVBORw0KGgo=')
  const vaultPreview = vi.fn(async () => '![[Nested]] <img src="https://example.invalid">')
  const text = '| Destination |\n| --- |\n| [[Crew\\|Crew notes]] |\n\n![[Map.png|320]] and ![[Crew]]'
  const { host, handle, onChange } = setup(text, 'Read', undefined, { onVaultLink, vaultImage, vaultPreview })
  try {
    await Promise.resolve()
    const link = host.querySelector('.vault-link')
    expect(link?.textContent).toBe('Crew notes')
    expect(vaultImage).toHaveBeenCalledExactlyOnceWith('Map.png')
    expect(host.querySelector<HTMLImageElement>('.vault-embed img')?.width).toBe(320)
    expect(vaultPreview).toHaveBeenCalledExactlyOnceWith('Crew')
    expect(host.querySelector('.vault-note-preview')?.textContent).toContain('Nested')
    expect(host.querySelector('.vault-note-preview a')).toBeNull()
    expect(host.querySelector('.vault-note-preview')?.textContent).not.toContain('![[Nested]]')
    expect(host.querySelectorAll('img')).toHaveLength(1)
    expect(onChange).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test.each(['Write', 'Source'] as const)('reveals heading and block anchors in %s', mode => {
  const { host, handle } = setup('## Arrivals\n\nMaya arrived. ^maya', mode)
  try {
    expect(handle.revealAnchor('#Arrivals')).toBe(true)
    expect(handle.revealAnchor('#^maya')).toBe(true)
    expect(handle.revealAnchor('#Missing')).toBe(false)
  } finally { handle.destroy(); host.remove() }
})

test('editing adjacent to a rendered wiki link updates only the requested source bytes', () => {
  const text = '# A\r\n\r\nSee [[Crew#Arrivals|the crew]].\n\n![[Map.png|320]]\r\n'
  const { host, onChange, onError, handle } = setup(text, 'Write', undefined, { onVaultLink: vi.fn() })
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    expect(host.querySelector('.vault-link')?.textContent).toBe('the crew')
    let position = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.text?.includes('See ')) position = pos + 4
    })
    editor.view.dispatch(editor.state.tr.insertText('also ', position, position))
    expect(onChange).toHaveBeenLastCalledWith(text.replace('See ', 'See also '))
    expect(onError).not.toHaveBeenCalled()
    expect(host.querySelector('.vault-link')?.textContent).toBe('the crew')
  } finally { handle.destroy(); host.remove() }
})

test('shows collapsed read-only properties with safe values and vault links', () => {
  const onVaultLink = vi.fn()
  const text = '---\r\ntitle: "Morning watch"\ncrew:\n  - "[[Log#Watch|Watch list]]"\ntags: [sea, planning]\nunsafe: <iframe src="https://example.invalid">\r\n---\n\n## Deck'
  const { host, onChange, handle } = setup(text, 'Read', undefined, { onVaultLink })
  try {
    const details = host.querySelector<HTMLDetailsElement>('.vault-properties')!
    expect(details.open).toBe(false)
    expect(details.querySelector('summary')?.textContent).toBe('Properties')
    details.open = true
    expect(details.textContent).toContain('Morning watch')
    expect(details.textContent).toContain('sea, planning')
    expect(details.querySelector('iframe')).toBeNull()
    expect(details.querySelector('a')?.textContent).toBe('Watch list')
    details.querySelector('a')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(onVaultLink).toHaveBeenCalledExactlyOnceWith('Log#Watch')
    expect(onChange).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test('preview shows only the selected note section with plain, non-navigable content', async () => {
  const vaultPreview = vi.fn(async () => '# Log\n\nOutside.\n\n## Watch\n\nMaya took [[Deck|the deck]]. ^watch\n\n## Weather\n\nCloudy.')
  const { host, handle } = setup('![[Log#Watch|Watch excerpt]]', 'Read', undefined, { onVaultLink: vi.fn(), vaultPreview })
  try {
    await Promise.resolve()
    const preview = host.querySelector('.vault-note-preview')
    expect(vaultPreview).toHaveBeenCalledExactlyOnceWith('Log#Watch')
    expect(preview?.textContent).toBe('WatchMaya took the deck.')
    expect(preview?.closest('a')).toBeNull()
    expect(host.querySelector('a.vault-embed')?.textContent).toBe('Watch excerpt')
  } finally { handle.destroy(); host.remove() }
})

test.each([
  '| Name | Details |\r\n| --- | --- |\n| [[Character|Hero]] | note |\r\n',
  '| [[Character|Hero]] | Details |\r\n| --- | --- |\n| Extra | note |\r\n',
])('projects unescaped wiki aliases in vault tables and preserves physical columns %#', text => {
  const { host, onChange, onError, handle } = setup(text, 'Write', undefined, { onVaultLink: vi.fn() })
  try {
    expect(host.querySelector('.vault-link')?.textContent).toBe('Hero')
    expect(host.querySelectorAll('tbody td')).toHaveLength(2)
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    let position = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.text === 'note') position = pos + node.nodeSize
    })
    expect(position).toBeGreaterThan(0)
    editor.view.dispatch(editor.state.tr.insertText(' updated', position, position))
    expect(onChange).toHaveBeenLastCalledWith(text.replace('note |', 'note updated |'))
    expect(onError).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test('vault table pipe parsing leaves ordinary tables, prose and fenced code alone', () => {
  const text = '| Name | Other |\n| --- | --- |\n| [[Note|Alias]] | note |\n\nSee [[Note|Alias]].\n\n```text\n[[Note|Alias]]\n```'
  const ordinary = setup(text, 'Read')
  const vault = setup(text, 'Read', undefined, { onVaultLink: vi.fn() })
  try {
    expect(ordinary.host.querySelector('td:nth-child(2)')?.textContent).toBe('Alias]]')
    expect(vault.host.querySelector('td:nth-child(2)')?.textContent).toBe('note')
    expect(vault.host.querySelector('pre')?.textContent).toContain('[[Note|Alias]]')
    expect(vault.host.querySelectorAll('.vault-link')).toHaveLength(2)
    expect(vault.onChange).not.toHaveBeenCalled()
  } finally {
    ordinary.handle.destroy(); ordinary.host.remove()
    vault.handle.destroy(); vault.host.remove()
  }
})

test('vault projection preserves an unescaped wiki alias when typing in the same cell', () => {
  const text = '| Link | Number |\r\n| --- | --- |\n| [[Character|Hero]] | 1 |'
  const { host, onChange, onError, handle } = setup(text, 'Write', undefined, { onVaultLink: vi.fn() })
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    let position = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.text === '[[Character|Hero]]') position = pos + node.nodeSize
    })
    expect(position).toBeGreaterThan(0)
    editor.view.dispatch(editor.state.tr.insertText(' note', position, position))
    expect(onChange).toHaveBeenLastCalledWith(text.replace(']] |', ']] note |'))
    expect(onError).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test('routes eligible Markdown links with vault fragments through the local callback', () => {
  const open = vi.fn()
  const { host, handle } = setup('[Other](Other#Watch) [Here](#Watch) [External](https://example.invalid/Other)', 'Read',
    open, { onVaultLink: vi.fn() })
  try {
    for (const link of host.querySelectorAll('a')) link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    expect(open.mock.calls).toEqual([['Other#Watch'], ['#Watch']])
  } finally { handle.destroy(); host.remove() }
})

test('scrolls the actual Read heading after layout', async () => {
  const text = Array.from({ length: 100 }, (_, i) => 'Paragraph ' + i).join('\n\n') + '\n\n## Watch'
  const { host, handle } = setup(text, 'Read')
  try {
    const heading = host.querySelector('h2')!
    const scrollIntoView = vi.fn()
    heading.scrollIntoView = scrollIntoView
    expect(handle.revealAnchor('#Watch')).toBe(true)
    await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()))
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'center', inline: 'nearest' })
  } finally { handle.destroy(); host.remove() }
})

test('dragging across a link selects without opening and the second click does not activate', () => {
  const open = vi.fn()
  const { host, handle } = setup('[Crew](Crew.md)', 'Write', open)
  try {
    const link = host.querySelector('a')!
    const pointer = (type: string, x: number, detail = 0) => link.dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, detail }),
    )
    pointer('pointerdown', 10)
    pointer('pointermove', 30)
    pointer('pointerup', 30)
    pointer('click', 30, 1)
    expect(open).not.toHaveBeenCalled()
    pointer('pointerdown', 10)
    pointer('click', 10, 1)
    pointer('pointerdown', 10)
    pointer('click', 10, 2)
    expect(open).toHaveBeenCalledExactlyOnceWith('Crew.md')
    host.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 10 }))
    pointer('pointerdown', 10)
    pointer('click', 10, 1)
    expect(open).toHaveBeenCalledTimes(2)
    link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    expect(open).toHaveBeenCalledTimes(3)
  } finally { handle.destroy(); host.remove() }
})

test('routes text anchors locally and only explicit http(s) activation through the browser callback', () => {
  const local = vi.fn()
  const external = vi.fn()
  const markdown = '[Here](#Watch) [Other](Other.md#Watch) [Web](https://example.invalid/news) [Credentials](https://me:secret@example.invalid/) [File](file:///test.md) [Mail](mailto:a@example.invalid)'
  const { host, handle } = setup(markdown, 'Write', local, { onOpenExternal: external })
  try {
    expect(local).not.toHaveBeenCalled()
    expect(external).not.toHaveBeenCalled()
    for (const link of host.querySelectorAll('a')) link.click()
    expect(local.mock.calls).toEqual([['#Watch'], ['Other.md#Watch']])
    expect(external).toHaveBeenCalledExactlyOnceWith('https://example.invalid/news')
  } finally { handle.destroy(); host.remove() }
})

test.each([
  ['Crew/Log.md', 'note'],
  ['Assets/Map.png', 'image'],
])('inserts an unescaped vault embed at the caret for %s', async (path, kind) => {
  const text = '# Trip\r\n\r\nBefore  after.\n\n<!-- keep -->\r\n'
  const vaultPreview = vi.fn(async () => 'A note excerpt.')
  const vaultImage = vi.fn(async () => 'data:image/png;base64,iVBORw0KGgo=')
  const { host, handle, onChange, onError } = setup(text, 'Write', undefined, { onVaultLink: vi.fn(), vaultPreview, vaultImage })
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    let position = 0
    editor.state.doc.descendants((node, pos) => {
      if (node.text === 'Before  after.') position = pos + 'Before '.length
    })
    expect(position).toBeGreaterThan(0)
    editor.commands.setTextSelection(position)
    handle.command('embed', path)
    expect(onError).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenCalledExactlyOnceWith(text.replace('  ', ` ![[${path}]] `))
    await Promise.resolve()
    if (kind === 'image') {
      expect(vaultImage).toHaveBeenCalledExactlyOnceWith(path)
      expect(host.querySelector('.vault-embed img')?.getAttribute('alt')).toBe(path)
    } else {
      expect(vaultPreview).toHaveBeenCalledExactlyOnceWith(path)
      expect(host.querySelector('.vault-note-preview')?.textContent).toBe('A note excerpt.')
    }
  } finally { handle.destroy(); host.remove() }
})

test('refuses a vault embed when its target escapes the vault or the caret is in code', () => {
  const { host, handle, onChange, onError } = setup('```text\nCode\n```', 'Write', undefined, { onVaultLink: vi.fn() })
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    editor.commands.setTextSelection(2)
    handle.command('embed', '../Elsewhere.md')
    handle.command('embed', 'Crew/Log.md')
    expect(onChange).not.toHaveBeenCalled()
    expect(onError).toHaveBeenCalledTimes(2)
  } finally { handle.destroy(); host.remove() }
})

test('inserts a vault embed without normalizing surrounding emphasis', () => {
  const { host, handle, onChange, onError } = setup('__Before__ ', 'Write', undefined, { onVaultLink: vi.fn() })
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    editor.commands.setTextSelection(editor.state.doc.firstChild!.nodeSize - 1)
    handle.command('embed', 'Crew/Log.md')
    expect(onChange).toHaveBeenCalledExactlyOnceWith('__Before__ ![[Crew/Log.md]]')
    expect(onError).not.toHaveBeenCalled()
  } finally { handle.destroy(); host.remove() }
})

test('Insert link with only a caret adds a visible link immediately', () => {
  const { host, handle, onChange, onError } = setup('', 'Write')
  try {
    handle.command('link', 'https://example.invalid/route')
    expect(onError).not.toHaveBeenCalled()
    expect(host.querySelector('a')?.textContent).toBe('https://example.invalid/route')
    expect(onChange).toHaveBeenCalledOnce()
  } finally { handle.destroy(); host.remove() }
})

test('structural table edits preserve unrelated blocks and wikilink aliases', () => {
  const src = 'Intro\n\n| Person | ID |\n| :--- | --- |\n| [[Log\\|Crew]] | 3 |\n\nAfter'
  const {host, handle, onChange, onError} = setup(src, 'Write', undefined, {onVaultLink:vi.fn()})
  try {
    const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor
    editor.view.setProps({handleScrollToSelection: () => true}) // jsdom has no range geometry
    handle.reveal('3')
    handle.command('addColumnAfter')
    expect(onError).not.toHaveBeenCalled()
    expect(host.querySelectorAll('th')).toHaveLength(3)
    handle.command('addRowAfter')
    expect(host.querySelectorAll('tr')).toHaveLength(3)
    handle.command('deleteRow')
    handle.command('deleteColumn')
    expect(onError).not.toHaveBeenCalled()
    expect(onChange.mock.calls.at(-1)?.[0]).toBe(src)
    handle.command('deleteTable')
    expect(host.querySelector('table')).toBeNull()
  } finally {handle.destroy(); host.remove()}
})

test('edit and remove a link at the caret without changing its label', () => {
  const {host, handle, onChange,onError} = setup('Visit [hello](old.md) today', 'Write')
  try {
    handle.restorePosition({anchor:9,head:9})
    expect(handle.linkHref?.()).toBe('old.md')
    handle.command('link','new.md')
    expect(onError).not.toHaveBeenCalled()
    expect(onChange).toHaveBeenLastCalledWith('Visit [hello](new.md) today')
    handle.command('unlink')
    expect(onChange).toHaveBeenLastCalledWith('Visit hello today')
  } finally {handle.destroy(); host.remove()}
})

test('source bookmarks navigate in both directions without changing content', () => {
  const {host,handle,onChange} = setup('a\nb\nc','Source')
  try {
    handle.command('toggleBookmark')
    handle.command('goToLine','3')
    handle.command('toggleBookmark')
    handle.command('nextBookmark')
    expect(handle.getPosition().anchor).toBe(0)
    handle.command('previousBookmark')
    expect(handle.getPosition().anchor).toBe(4)
    expect(onChange).not.toHaveBeenCalled()
  } finally {handle.destroy();host.remove()}
})

test('image paste waits for attachment consent before inserting a relative reference', async () => {
  const attachImage = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce('image-approved.png')
  const original = Object.getOwnPropertyDescriptor(window, 'hearth')
  Object.defineProperty(window, 'hearth', { configurable:true, value: { attachImage } })
  const {host,handle,onChange,onError} = setup('', 'Write', undefined, {path:'/fixtures/Plan.md'})
  const paste = () => {
    const event = new Event('paste',{bubbles:true,cancelable:true})
    const file = {type:'image/png',size:4,arrayBuffer:async () => new Uint8Array([1,2,3,4]).buffer}
    Object.defineProperty(event,'clipboardData',{value:{files:[file]}})
    host.querySelector('.tiptap')!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
  }
  try {
    paste()
    await vi.waitFor(()=>expect(attachImage).toHaveBeenCalledOnce())
    expect(onChange).not.toHaveBeenCalled()
    paste()
    await vi.waitFor(()=>expect(onChange).toHaveBeenCalledExactlyOnceWith('![](image-approved.png)'))
    expect(onError).not.toHaveBeenCalled()
  } finally {
    if (original) Object.defineProperty(window,'hearth',original)
    else Reflect.deleteProperty(window,'hearth')
    handle.destroy(); host.remove()
  }
})
