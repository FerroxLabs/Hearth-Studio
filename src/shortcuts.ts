import shortcuts from '../electron/shortcuts.json'
export function shortcutLabel(id: string, mac: boolean) {
  const pair: string | string[] | undefined = (shortcuts as Record<string,string | string[]>)[id]
  if (!pair) return ''
  const keys = (Array.isArray(pair) ? pair[mac ? 0 : 1] : pair).split('+')
  const labels:Record<string,string> = mac ?
    {CmdOrCtrl:'⌘',Cmd:'⌘',Alt:'⌥',Ctrl:'⌃',Shift:'⇧',Left:'←',Right:'→',Enter:'↩',Plus:'+',Tab:'⇥'} :
    {CmdOrCtrl:'Ctrl',Left:'←',Right:'→',Plus:'+'}
  const mapped=keys.map(key=>labels[key]??key)
  if (mac) {
    const key = mapped.pop()
    mapped.sort((a,b)=>'⌃⌥⇧⌘'.indexOf(a)-'⌃⌥⇧⌘'.indexOf(b))
    return mapped.join('')+key
  }
  return mapped.join('+')
}

const nativeRoles = new Set(['cut','copy','paste','pasteAndMatchStyle','selectAll','zoomIn','zoomOut','resetZoom'])
export function commandForKey(event: KeyboardEvent, mac: boolean) {
  if (event.isComposing || event.getModifierState('AltGraph')) return
  const key = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key
  for (const [id, binding] of Object.entries(shortcuts)) {
    if (nativeRoles.has(id)) continue
    const parts=(Array.isArray(binding)?binding[mac?0:1]:binding)
      .replace('CmdOrCtrl',mac?'Cmd':'Ctrl').split('+')
    const target=parts.pop()!
    if(event.metaKey!==parts.includes('Cmd') || event.ctrlKey!==parts.includes('Ctrl') ||
       event.altKey!==parts.includes('Alt') || event.shiftKey!==parts.includes('Shift'))continue
    if(key.replace(/^Arrow/,'').toLowerCase()===target.toLowerCase())return id
  }
}
