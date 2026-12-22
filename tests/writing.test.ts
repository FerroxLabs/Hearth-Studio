// @vitest-environment jsdom
import {expect,test,vi} from 'vitest'
import {mountEditor, type EditorOptions} from '../src/editor'
import type {Editor} from '@tiptap/core'

function visual(text:string, options:Partial<EditorOptions>={}){
  const host=document.createElement('div')
  document.body.append(host)
  const onChange=vi.fn(),onError=vi.fn()
  const handle=mountEditor(host,{text,mode:'Write',kind:'md',onChange,onError,onSelection:vi.fn(),onUndo:vi.fn(),onRedo:vi.fn(),...options})
  const editor=(host.querySelector('.tiptap') as HTMLElement & {editor:Editor}).editor
  editor.view.setProps({handleScrollToSelection:()=>true})
  return {host,handle,editor,onChange,onError,close(){handle.destroy();host.remove()}}
}

test.each([['taskList','input[type=checkbox]'],['horizontalRule','hr'],['codeBlock','pre code']])('creates and reopens %s', (name,selector)=>{
  const view=visual('Prepare supplies')
  try {
    view.handle.restorePosition({anchor:17,head:17})
    view.handle.command(name)
    expect(view.onError).not.toHaveBeenCalled()
    expect(view.onChange).toHaveBeenCalledOnce()
    const next=visual(view.onChange.mock.calls[0][0])
    try {
      expect(next.host.querySelector(selector)).toBeTruthy()
      expect(next.host.textContent).toContain('Prepare supplies')
    } finally { next.close() }
  } finally { view.close() }
})

test('toggle task preserves adjacent complex source and an unrelated edit preserves all unsupported blocks',()=>{
  const source='---\r\nkind: note\n---\r\n\r\n<!-- original -->\r\n\r\n- [ ] Action\r\n\r\n[^foot]: Note\n\n[ref]: https://example.invalid\r\n\r\n<div>Unsupported</div>\n\n:::hint\n\nLast line'
  const view=visual(source)
  try {
    const checkbox=view.host.querySelector<HTMLInputElement>('input[type=checkbox]')!
    checkbox.click()
    expect(view.onError).not.toHaveBeenCalled()
    expect(view.onChange).toHaveBeenLastCalledWith(source.replace('[ ]','[x]'))
    const pos=view.editor.state.doc.content.size-1
    view.editor.view.dispatch(view.editor.state.tr.insertText('!',pos,pos))
    expect(view.onChange).toHaveBeenLastCalledWith(source.replace('[ ]','[x]')+'!')
  } finally {view.close()}
})

test('Read ignores checkbox activation',()=>{
  const view=visual('- [ ] Action',{mode:'Read'})
  try {
    const checkbox=view.host.querySelector<HTMLInputElement>('input[type=checkbox]')!
    checkbox.click()
    expect(checkbox.checked).toBe(false)
    expect(view.onChange).not.toHaveBeenCalled()
  } finally {view.close()}
})

test('image description reaches Markdown, no remote image requests',async()=>{
  const image=vi.fn(async()=>'data:image/png;base64,AA==')
  const original=Object.getOwnPropertyDescriptor(window,'hearth')
  Object.defineProperty(window,'hearth',{configurable:true,value:{image}})
  const view=visual('',{path:'/fixture/Note.md'})
  try{
    view.handle.command('image','Rise map.png','City at dawn')
    expect(view.onChange).toHaveBeenCalledExactlyOnceWith('![City at dawn](Rise%20map.png)')
    await vi.waitFor(()=>expect(view.host.querySelector('img')?.alt).toBe('City at dawn'))
    const remote=visual('![Remote](https://example.invalid/remote.png)',{path:'/fixture/Note.md'})
    try {
      expect(remote.host.querySelector('img')).toBeNull()
      expect(image).toHaveBeenCalledExactlyOnceWith('/fixture/Note.md','Rise%20map.png')
    } finally { remote.close() }
  } finally {
    if(original)Object.defineProperty(window,'hearth',original)
    else Reflect.deleteProperty(window,'hearth')
    view.close()
  }
})

test('drop asks before copying, cancellation keeps bytes untouched and stale selection blocks insertion',async()=>{
  const original=Object.getOwnPropertyDescriptor(window,'hearth')
  const show=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'showModal')
  const close=Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype,'close')
  const attachImage=vi.fn(async()=>'approved.png')
  Object.defineProperty(window,'hearth',{configurable:true,value:{attachImage}})
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value(){this.open=true}})
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value(){this.open=false}})
  const view=visual('Draft',{path:'/fixture/Note.md'})
  const read=vi.fn(async()=>new Uint8Array([1,2,3]).buffer)
  vi.spyOn(view.editor.view,'posAtCoords').mockReturnValue({pos:6,inside:0})
  const drop=()=>{
    const event=new Event('drop',{bubbles:true,cancelable:true})
    Object.defineProperty(event,'dataTransfer',{value:{files:[{size:3,type:'image/png',arrayBuffer:read}]}})
    view.host.querySelector('.tiptap')!.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    return document.querySelector<HTMLDialogElement>('dialog[open]')!
  }
  try {
    const popup=drop()
    expect(popup.textContent).toContain('Note.md')
    popup.querySelector<HTMLButtonElement>('button[type=button]')!.click()
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(read).not.toHaveBeenCalled()
    expect(attachImage).not.toHaveBeenCalled()
    const second=drop()
    view.handle.restorePosition({anchor:3,head:3})
    second.querySelector('form')!.dispatchEvent(new Event('submit',{cancelable:true}))
    await new Promise(resolve=>setTimeout(resolve,0))
    expect(attachImage).not.toHaveBeenCalled()
    expect(view.onChange).not.toHaveBeenCalled()
    const third=drop()
    third.querySelector('input')!.value='Dawn'
    third.querySelector('form')!.dispatchEvent(new Event('submit',{cancelable:true}))
    await vi.waitFor(()=>expect(attachImage).toHaveBeenCalledOnce())
    expect(view.onChange.mock.calls.at(-1)?.[0]).toContain('![Dawn](approved.png)')
  } finally {
    view.close()
    for (const [obj,key,descriptor] of [[window,'hearth',original],[HTMLDialogElement.prototype,'showModal',show],[HTMLDialogElement.prototype,'close',close]] as const) {
      if(descriptor)Object.defineProperty(obj,key,descriptor)
      else Reflect.deleteProperty(obj,key)
    }
  }
})
