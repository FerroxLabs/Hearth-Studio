export function historyMessage(error:unknown){
  const message=String(error)
  if(message.includes('[identity]'))return 'No verified match. Open the unchanged original on its local disk outside a vault. Copies and entries without identity proof cannot reconnect.'
  if(message.includes('[occupied]'))return 'This file already has private work. No items were merged.'
  if(message.includes('[stale]'))return 'The file or saved work changed. Reopen the file and review it again.'
  if(message.includes('[locked]'))return 'Unlock the system credential store and retry.'
  if(message.includes('[version]'))return 'This saved work needs a different version of Hearth. The original has been preserved.'
  if(message.includes('[damaged]'))return 'Hearth could not read the protected history. Preserve the profile and check your backup.'
  if(message.includes('[space]'))return 'Private history is full (4 MiB). Remove a saved item before adding another.'
  if(message.includes('[ineligible]'))return 'This answer cannot be kept. Check for repeated quotes, key-like text or an oversized answer.'
  if(message.includes('[full]'))return 'This conversation has eight turns. Remove one before adding another.'
  if(message.includes('[capacity]'))return 'This profile has 32 saved items. Forget an item before keeping another.'
  return 'History unavailable. Check the file, access and size limits, or continue without saving history.'
}
