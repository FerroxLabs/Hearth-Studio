const lastPointerActivation = new WeakMap<Document, { time: number; x: number; y: number }>()

const trackedDocuments = new WeakSet<Document>()
const editorLinks = new WeakSet<EventTarget>()

function trackPointerSequence(link: HTMLAnchorElement) {
  const doc = link.ownerDocument
  editorLinks.add(link)
  if (trackedDocuments.has(doc)) return
  trackedDocuments.add(doc)
  doc.addEventListener('pointerdown', event => {
    const previous = lastPointerActivation.get(doc)
    if (previous && (!event.composedPath().some(target => editorLinks.has(target))
        || Math.hypot(event.clientX - previous.x, event.clientY - previous.y) >= 5)) {
      lastPointerActivation.delete(doc)
    }
  }, true)
}

export function bindEditorLink(link: HTMLAnchorElement, open: () => void, title: string, editing: boolean) {
  trackPointerSequence(link)
  let start: { x: number; y: number } | undefined
  let dragged = false
  link.href = '#'
  link.title = editing ? title + ' · Edit link in Source' : title
  link.addEventListener('pointerdown', event => {
    start = { x: event.clientX, y: event.clientY }
    dragged = false
  })
  function checkDrag(event: MouseEvent) {
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) dragged = true
  }
  link.addEventListener('pointermove', checkDrag)
  link.addEventListener('pointerup', checkDrag)
  link.addEventListener('pointercancel', () => { dragged = true })
  link.addEventListener('click', event => {
    event.preventDefault()
    event.stopPropagation()
    checkDrag(event)
    const activate = event.button === 0 && event.detail < 2 && !dragged
    start = undefined
    dragged = false
    if (!activate) return
    if (event.detail > 0) {
      const previous = lastPointerActivation.get(link.ownerDocument)
      if (previous && event.timeStamp - previous.time >= 0 && event.timeStamp - previous.time < 320
          && Math.hypot(event.clientX - previous.x, event.clientY - previous.y) < 5) return
      lastPointerActivation.set(link.ownerDocument, { time: event.timeStamp, x: event.clientX, y: event.clientY })
    }
    open()
  })
  link.addEventListener('auxclick', event => event.preventDefault())
  link.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || event.repeat) return
    event.preventDefault()
    event.stopPropagation()
    open()
  })
}

export function webLink(href: string) {
  if (!/^https?:\/\//i.test(href) || /[\x00-\x20]/.test(href)) return undefined
  try {
    const url = new URL(href)
    return url.hostname && !url.username && !url.password && ['http:', 'https:'].includes(url.protocol)
      ? url.href : undefined
  } catch {
    return undefined
  }
}

export function localLink(href: string, vault: boolean) {
  if (!href || /[\x00-\x1f?\\]|^[\w+.-]+:|^\//.test(href)) return false
  const [path, fragment] = href.split('#', 2)
  if (!path) return !!fragment
  return vault || /\.(?:md|markdown|txt)$/i.test(path)
}
