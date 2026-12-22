function createServices(ipcRenderer) {
  const invoke = (namespace, name) => (...args) => ipcRenderer.invoke(namespace + ':' + name, ...args);
  const agent = Object.fromEntries(['studioTabs','studioConfig','pairStudioConfig','authorizeStudio','pickStudioFolder','stopStudio','forgetStudio','rollbackStudio','status', 'config', 'jobConfig', 'confirm', 'deny', 'disconnect', 'start', 'stop', 'grant', 'revoke', 'invalidate', 'reply', 'decision', 'approveImport', 'revokeImport','canCreateDraft','approveWorkspace','endJob','finishSharing','stageDraft','setResumeListening'].map(name => [name, invoke('agent', name)]));
  return {
    ai: Object.fromEntries(['settings', 'configure', 'models', 'run', 'cancel', 'bookBegin', 'bookStage', 'bookEnd'].map(name => [name, invoke('ai', name)])),
    agent: {
      ...agent,
      onActivity(callback) {
        const listener = (_event, phase) => callback(phase);
        ipcRenderer.on('agent:activity', listener);
        return () => ipcRenderer.removeListener('agent:activity', listener);
      },
      onCancelled(callback) {
        const listener = (_event, id) => callback(id);
        ipcRenderer.on('agent:cancelled', listener);
        return () => ipcRenderer.removeListener('agent:cancelled', listener);
      },
      onRevoked(callback) {
        const listener = (_event, id) => callback(id);
        ipcRenderer.on('agent:revoked', listener);
        return () => ipcRenderer.removeListener('agent:revoked', listener);
      },
      onRequest(callback) {
        const listener = (_event, request) => callback(request);
        ipcRenderer.on('agent:request', listener);
        return () => ipcRenderer.removeListener('agent:request', listener);
      },
    },
  };
}

module.exports = { createServices };
