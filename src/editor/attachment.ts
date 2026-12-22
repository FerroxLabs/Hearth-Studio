// Native Copy and insert still confirms the exact, non-overwriting destination.
export function attachmentDescription(path:string, signal:AbortSignal): Promise<string | null> {
  const dialog=document.createElement('dialog')
  if (!dialog.showModal) return Promise.resolve('')
  dialog.className='dialog'
  dialog.setAttribute('aria-label','Describe the image')
  dialog.style.cssText='border:0;width:min(460px,90vw);overflow-wrap:anywhere'
  const title=document.createElement('h2')
  title.textContent='Insert image'
  title.style.marginTop='0'
  const form=document.createElement('form')
  const label=document.createElement('label')
  label.textContent='Alt text (optional)'
  const input=document.createElement('input')
  input.placeholder='Describe the image for readers'
  input.maxLength=512
  input.autofocus=true
  input.autocomplete='off'
  label.append(input)
  const detail=document.createElement('p')
  detail.textContent='Confirm the copy location beside '+path.split(/[\\/]/).at(-1)+' in the next step. Undo removes the reference only. To remove an unused copy, move it to Trash in your file manager.'
  const actions=document.createElement('div')
  actions.className='dialog-actions'
  const cancel=document.createElement('button')
  cancel.type='button'
  cancel.textContent='Cancel'
  const next=document.createElement('button')
  next.className='primary'
  next.textContent='Continue'
  actions.append(cancel,next)
  form.append(label,detail,actions)
  dialog.append(title,form)
  return new Promise(resolve=>{
    const finish=(value:string|null)=>{
      signal.removeEventListener('abort',stop)
      dialog.close()
      dialog.remove()
      resolve(value)
    }
    function stop(){ finish(null) }
    signal.addEventListener('abort',stop,{once:true})
    dialog.onkeydown=event=>event.stopPropagation()
    dialog.oncancel=stop
    cancel.onclick=stop
    input.oninput=()=>input.setCustomValidity('')
    form.onsubmit=event=>{
      event.preventDefault()
      if (/[\[\]\\]/.test(input.value)) {
        input.setCustomValidity('Use plain alt text without brackets or backslashes.')
        input.reportValidity()
        return
      }
      finish(input.value.trim())
    }
    document.body.append(dialog)
    dialog.showModal()
  })
}
