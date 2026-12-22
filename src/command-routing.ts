// Only UI callers. MCP has its own tool allowlist.
const aliases = new Map([
  ['insert-table','table'], ['insert-image','image'], ['insert-link','link'],
  ['insert-embed','embed'], ['ai-settings','settings'],
])
const resultCommands = new Set([
  'new','open','open-windows1252','open-folder','recent','save-all','quit','close-app',
  'palette','reopen','toggle-navigation','toggle-copilot','focus','settings','agents','connections',
])
interface Context {
  dialog: boolean
  busy: boolean
  graph: boolean
  result: boolean
  field: boolean
  overlayEditor: boolean
}
export function routeCommand(command: string, c: Context) {
  const id = aliases.get(command) ?? command
  const undo = id === 'undo' || id === 'redo'
  if (undo && c.field) return {action:'field',id}
  if (c.dialog || c.graph) {
    if (id === 'close') return {action:c.busy ? 'ignore' : c.dialog ? 'close-dialog' : 'close-graph',id}
    if (id !== 'quit' && id !== 'close-app') {
      if (undo && c.overlayEditor) return {action:'field',id}
      return {action:c.dialog || id === 'connections' ? 'ignore' : 'notice',id}
    }
  }
  if (c.result) {
    if (id === 'close') return {action:'close-result',id}
    if (!resultCommands.has(id)) return {action:'notice',id}
  }
  return {action:'dispatch',id}
}
