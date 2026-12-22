const { Menu } = require('electron');
const commands = require('./commands.json');
const mac = process.platform === 'darwin';
const roles = new Set(['cut','copy','paste','pasteAndMatchStyle','selectAll','zoomIn','zoomOut','resetZoom']);
const keys = require('./shortcuts.json');
const accelerators = Object.fromEntries(Object.entries(keys).map(([id,key]) =>
  [id, Array.isArray(key) ? key[mac?0:1] : key]));
const breaks = new Set(['save','export','close','duplicate','trash','cut','find','trim','toggleBookmark','write','zoomIn','addRowAfter']);
function installMenu(dispatch, recent, openRecent, updates = []) {
  const separator = {type:'separator'};
  const quit = { label:'Quit Hearth Studio', accelerator:mac?'Cmd+Q':'Alt+F4', click:()=>dispatch('quit') };
  const template = Object.entries(commands).map(([label,items])=>{
    const submenu = [];
    for (const [id,title] of items) {
      if (!mac && id === 'toggle-inline-menu') continue;
      if (breaks.has(id)) submenu.push(separator);
      if (id === 'recent') submenu.push({label:'Open Recent',submenu:recent.length
        ? recent.map(file=>({label:file,click:()=>openRecent(file)})) : [{label:'No Recent Files',enabled:false}]});
      else if (roles.has(id)) submenu.push({role:id,accelerator:accelerators[id]});
      else submenu.push({id,label:title,accelerator:accelerators[id],click:()=>dispatch(id)});
    }
    if (label === 'Help' && updates.length) submenu.push(separator,...updates);
    if (label === 'File' && !mac) submenu.push(separator,quit);
    if (label === 'Window') submenu.push(separator,{role:'minimize'},{role:'zoom'},...(mac?[{role:'front'}]:[]));
    return {label,submenu,...(label === 'Window'?{role:'windowMenu'}:label === 'Help'?{role:'help'}:{})};
  });
  if (mac) template.unshift({label:'Hearth Studio',submenu:[{role:'about'},separator,{role:'hide'},{role:'hideOthers'},{role:'unhide'},separator,quit]});
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
module.exports = { installMenu };
