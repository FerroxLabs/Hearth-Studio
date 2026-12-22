const { contextBridge, ipcRenderer, webUtils } = require('electron');
const invoke = name => (...args) => ipcRenderer.invoke('hearth:' + name, ...args);
const listen = name => callback => {
  const listener = (_event, detail) => callback(detail);
  ipcRenderer.on('hearth:' + name, listener);
  return () => ipcRenderer.removeListener('hearth:' + name, listener);
};

const methods = [
  'googleReady','googleImport','cancelGoogle','connectSource','disconnectSource',
  'intake', 'readImport', 'sourcePreview', 'cancelSource', 'publish', 'open', 'read', 'save', 'pickSave', 'pickImage', 'attachImage', 'desktopCommand', 'pickFolder', 'list', 'search', 'cancelSearch', 'rename', 'duplicate',
  'trash', 'mkdir', 'reveal', 'copyPath', 'recent', 'sessionLoad', 'confirmRestore', 'loadLinks', 'storeLinks', 'checkLinkedFile', 'sessionSave', 'journal',
  'journalRemove', 'journalLoad', 'closeReady', 'closeCancelled', 'image', 'openRelative', 'openExternal',
];

contextBridge.exposeInMainWorld('hearth', {
  keptWork:invoke('keptWork'),
  suggestionMutes:invoke('suggestionMutes'),
  writingDefaults:invoke('writingDefaults'),
  projectSources:invoke('projectSources'),
  manageHistory:invoke('manageHistory'),
  onHistoryChanged:listen('history-changed'),
  vault: Object.fromEntries(['open', 'refresh', 'close', 'move', 'read', 'preview', 'image', 'search', 'discover', 'cancelDiscovery', 'evidence'].map(name => [name, invoke('vault:' + name)])),
  ...Object.fromEntries(methods.map(name => [name, invoke(name)])),
  ...require('./services-preload.cjs').createServices(ipcRenderer),
  onStudioOpen:listen('studio-open'),
  readStudioOpen:invoke('readStudioOpen'),
  ackStudioOpen:invoke('ackStudioOpen'),
  onOpen: callback => {
    const unsubscribe = listen('open-files')(callback);
    void invoke('rendererReady')();
    return unsubscribe;
  },
  onCommand: listen('command'),
  onGoogleProgress: listen('google-progress'),
  onSuspend: listen('suspend'),
  onSample: callback => listen('sample')(([folder, file]) => callback(folder, file)),
  droppedPaths: files => Array.from(files, file => webUtils.getPathForFile(file)).filter(Boolean),
});
