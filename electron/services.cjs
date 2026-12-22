const { createAvailability } = require('./agent-availability.cjs');
const { createAgent } = require('./agent.cjs');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { registerAI } = require('./ai.cjs');

function registerServices({ ipcMain, getWindow, profile, records, studioFiles }) {
  const rendererUrl = pathToFileURL(path.join(__dirname, '../dist/index.html')).href;
  const handle = (channel, callback) => ipcMain.handle(channel, (event, ...args) => {
    if (event.sender !== getWindow()?.webContents || event.senderFrame !== event.sender.mainFrame || event.senderFrame?.url !== rendererUrl)
      throw new Error('Untrusted renderer.');
    return callback(...args);
  });
  const cancelAI = registerAI({ handle, profile });
  const {dialog}=require('electron');
  const studio=process.platform==='darwin'&&studioFiles?require('./studio-access.cjs').createStudioAccess({
    profile,records,...studioFiles,
    pick:async()=>{
      const result=await dialog.showOpenDialog(getWindow(),{title:'Choose a Studio folder',properties:['openDirectory']});
      return result.canceled?null:result.filePaths[0];
    },
    confirm:async(message,detail)=>{
      const win=getWindow();
      if(!win||win.isDestroyed()||detail.length>30000)return false;
      const result=await dialog.showMessageBox(win,{type:'warning',message,detail,buttons:['Cancel','Allow'],defaultId:0,cancelId:0});
      return result.response===1&&win===getWindow()&&!win.isDestroyed();
    }
  }):undefined;
  const agent = createAgent({
    studio,
    candidateC:true,
    murage:require('./murage-runtime.cjs').runtime(profile,require('electron').app),
    activityChanged: phase => {
      const contents = getWindow()?.webContents;
      if (contents && !contents.isDestroyed() && !contents.isCrashed()) contents.send('agent:activity',phase);
    },
    send: request => getWindow()?.webContents.send('agent:request', request),
    cancelled: id => getWindow()?.webContents.send('agent:cancelled', id),
    revoked: id => {
      const contents = getWindow()?.webContents;
      if (contents && !contents.isDestroyed() && !contents.isCrashed()) contents.send('agent:revoked', id);
    },
  });
  if(studio)handle('agent:studioTabs',studioFiles.setTabs);
  const availability = createAvailability(agent,records);
  for (const [name, callback] of Object.entries({...agent,...availability.ipc})) handle('agent:' + name, callback);
  const {powerMonitor} = require('electron');
  const interrupt=()=>{cancelAI();void availability.interrupt();};
  powerMonitor.on('suspend',interrupt);
  powerMonitor.on('lock-screen',interrupt);
  const close = async () => {
    cancelAI();
    await availability.interrupt();
  };
  return {close, restore:async()=>{await studio?.restore();return availability.restore();}, assertExport:agent.assertExport, reviewCommitted(proof) {
    agent.decision(proof.requestId,'applied',proof.revision+1);
  }, assertReviewGrant(proof) {
    agent.assertPending(proof);
    const grant = agent.status().grants.find(g => g.id === proof.grantId);
    if (!grant || grant.client !== proof.client || grant.docId !== proof.docId ||
        grant.revision !== proof.revision || !grant.actions.includes('propose') ||
        !Number.isSafeInteger(proof.start) || !Number.isSafeInteger(proof.end) ||
        proof.start < grant.start || proof.end > grant.end || proof.end < proof.start) {
      throw new Error('Agent permission changed. Request a new proposal.');
    }
  }};
}

module.exports = { registerServices };
