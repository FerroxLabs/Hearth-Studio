import {test,expect} from 'vitest'
import {shortcutLabel} from '../src/shortcuts'
import shortcuts from '../electron/shortcuts.json'
import registry from '../electron/commands.json'

test('menu labels use the same accelerator IDs and avoid platform collisions',()=>{
  const ids=Object.values(registry).flat().map(([id])=>id)
  for(const mac of [true,false]){
    const keys=new Set<string>()
    for(const id of Object.keys(shortcuts)){
      expect(ids).toContain(id)
      const label=shortcutLabel(id,mac)
      expect(label).not.toMatch(/CmdOrCtrl/)
      expect(keys.has(label),label).toBe(false)
      keys.add(label)
    }
  }
  expect(shortcutLabel('save',true)).toBe('⌘S')
  expect(shortcutLabel('save-as',false)).toBe('Ctrl+Shift+S')
  expect(shortcutLabel('back',false)).toBe('Alt+←')
})
