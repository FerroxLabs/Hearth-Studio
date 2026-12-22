const { app, BrowserWindow, ipcMain, dialog, clipboard, shell } = require('electron');
const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const files = require('./files.cjs');
const { webAddress } = require('./external.cjs');
const { createVault } = require('./vault.cjs');
const { createSession } = require('./session.cjs');
const { installMenu } = require('./menu.cjs');

app.setName('Hearth Studio');
if (app.isPackaged) {
  app.commandLine.removeSwitch('remote-debugging-port');
  app.commandLine.removeSwitch('remote-debugging-pipe');
}
if (process.platform === 'win32') app.setAppUserModelId('com.foundry.hearthstudio');
if (process.env.HEARTH_PROFILE) app.setPath('userData', path.resolve(process.env.HEARTH_PROFILE));

const index = path.join(__dirname, '../dist/index.html');
const rendererUrl = pathToFileURL(index).href;
const initialArgs = (argv, cwd = process.cwd()) => argv.slice(process.defaultApp ? 2 : 1).filter(arg => !arg.startsWith('-')).map(arg => path.resolve(cwd, arg));
let queuedFiles = initialArgs(process.argv);
let win;
let rendererReady = false;
let closeAuthorized = false;
let recent = [];
let quitting = false;
let cleanupServices = async () => {};
let restoreServices, openingWindow=false;
const openedPaths = new Set();
// openedPaths is a lifetime allowlist for native reads. The write guard needs
// the live tab set, including files still being opened by the desktop.
let studioTabs;
const studioKey=file=>file.normalize().toLowerCase();
function markOpened(file){
  openedPaths.add(file);
  studioTabs?.add(studioKey(file));
}
let records, updates;
let currentSearch;
function cancelSearch(id) {
  if (currentSearch && (id === undefined || currentSearch.id === id)) {
    currentSearch.controller.abort();
    currentSearch = undefined;
  }
}
const vault = createVault(async () => {
  const prior = await records.load('last-vault');
  const previous = prior === null ? null : JSON.parse(prior);
  const picked = await dialog.showOpenDialog(win, {
    properties: ['openDirectory'], title: 'Open Vault',
    ...(typeof previous === 'string' ? {defaultPath:previous} : {}),
  });
  if (picked.canceled) return null;
  const selected = picked.filePaths[0];
  await records.store('last-vault', JSON.stringify(selected));
  return selected;
});
const getWindow = () => win;
const dispatch = id => {
  if (id === 'quit') { quitting = true; app.quit(); }
  else if (id === 'sample-project') {
    void openSample().catch(error => dialog.showErrorBox('Could not open the sample project', error.message));
  } else win?.webContents.send('hearth:command', id);
};

function deliver(paths = []) {
  queuedFiles.push(...paths);
  if (rendererReady && queuedFiles.length && win) win.webContents.send('hearth:open-files', queuedFiles.splice(0));
}

async function openSample() {
  const samples = path.join(app.getPath('userData'), 'samples');
  await fs.mkdir(samples, { recursive: true, mode: 0o700 });
  const folder = await fs.mkdtemp(path.join(samples, 'Island weekend '));
  const bundled = path.join(__dirname, '../resources/Island weekend');
  try {
    for (const entry of await fs.readdir(bundled, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      await fs.copyFile(path.join(bundled, entry.name), path.join(folder, entry.name), constants.COPYFILE_EXCL);
    }
  } catch (error) {
    await fs.rm(folder, { recursive: true, force: true });
    throw error;
  }
  win?.webContents.send('hearth:sample', [folder, path.join(folder, 'Passage plan.md')]);
}

function updateMenu() {
  installMenu(dispatch, recent, file => deliver([file]), updates?.menu());
}

async function setup() {
  const profile = app.getPath('userData');
  await fs.mkdir(profile, { recursive: true, mode: 0o700 });
  let protection;
  while (!protection) {
    try {
      protection = await require('./profile-protection.cjs').openProtection({
        profile, safeStorage: require('electron').safeStorage,
      });
    } catch {
      const choice = await dialog.showMessageBox({
        type:'warning', message:'Hearth could not unlock this profile.',
        detail:'Unlock your operating system credential store and retry. Existing recovery files have been kept.',
        buttons:['Retry','Quit'], defaultId:0, cancelId:1,
      });
      if (choice.response !== 0) { app.quit(); return; }
    }
  }
  const migration = require('./migrate-profile.cjs');
  const directory = await migration.prepareSessionProfile(profile, protection);
  const session = createSession(directory, protection);
  records = require('./private-records.cjs').privateRecords(directory, protection);
  const {chartImage}=require('./studio-files.cjs').createStudioFiles({records,isOpen:()=>true});
  try {
    const stored = await records.load('recent');
    recent = stored === null ? [] : JSON.parse(stored);
    if (!Array.isArray(recent) || recent.some(entry => typeof entry !== 'string')) recent = [];
  }
  catch { recent = []; }
  const remember = async opened => {
    if (opened.length) {
      for (const file of opened) markOpened(file.path);
      recent = [...new Set([...opened.map(file => file.path), ...recent])].slice(0, 20);
      updateMenu();
      await records.store('recent', JSON.stringify(recent)).catch(() => {});
    }
  };
  const mover=require('./vault-move.cjs').createVaultMover({directory,protection});
  let blocked=await mover.blockedPaths();
  let activeWrites=0, moving=false;
  const verifyAvailable = file=>{
    if(file && blocked.some(p=>p.normalize().toLowerCase()===file.normalize().toLowerCase()))
      throw Error('Open the original vault to recover an interrupted move before accessing this file.');
  };
  async function exclusiveMove(operation) {
    if(moving||activeWrites)throw Error('Wait for the active file operation and retry.');
    vault.cancelDiscovery();
    moving=true;
    try{return await operation()}
    finally{try{blocked=await mover.blockedPaths()}finally{moving=false}}
  }
  async function moveNote(plan) {
    const index=await vault.refresh();
    const signature=values=>JSON.stringify(values.map(({path,digest})=>[path,digest]).sort(([a],[b])=>a.localeCompare(b)));
    if(index.root!==plan.root||index.failures.length||signature(index.files)!==signature(plan.inventory))
      throw Error('Vault changed. Refresh and review the move again.');
    const notes=new Set(index.files.filter(file=>file.kind==='note').map(file=>file.path));
    if(!notes.has(plan.source.path)||plan.repairs.some(row=>!notes.has(row.snapshot.path)))
      throw Error('Review only indexed vault notes.');
    return mover.move(plan);
  }
  // Project identity is a main-process capability. Never expose it as a vault command.
  const {hasRoot,projectContext,discover,cancelDiscovery,...vaultActions}=vault;
  const projectSources=require('./project-sources.cjs').createProjectSources({directory,protection,vault,verifyAvailable});
  const vaultHandlers = Object.fromEntries(Object.entries(vaultActions).map(([name, callback]) => ['vault:' + name, callback]));
  const suggestionMutes=require('./suggestion-mutes.cjs').createSuggestionMutes({directory,protection,vault});
  const writingDefaults=require('./writing-defaults.cjs').createWritingDefaults({directory,protection,vault});
  const keptWork=require('./kept-work.cjs').createKeptWork({directory,protection,openedPaths,inVault:hasRoot});
  app.on('browser-window-created',(_event,window)=>{
    if(window===win || !win){
      window.once('closed',()=>{keptWork.invalidate();projectSources.invalidate();writingDefaults.invalidate();suggestionMutes.invalidate();sourceReader.reset();google.close()});
      window.webContents.on('render-process-gone',()=>{keptWork.invalidate();projectSources.invalidate();writingDefaults.invalidate();suggestionMutes.invalidate();sourceReader.reset();google.close()});
    }
  });
  const {createSourceReader,sourceExtensions,isSource}=require('./source-reader.cjs')
  const sourceReader=createSourceReader(profile)
  const google=require('./google-import.cjs').createGoogleImport(url=>shell.openExternal(url),stage=>{
    if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('hearth:google-progress',stage)
  })
  const googleConfig=!app.isPackaged && process.env.HEARTH_GOOGLE_WEB_CLIENT_ID && process.env.HEARTH_GOOGLE_PICKER_KEY
    ? {client:process.env.HEARTH_GOOGLE_WEB_CLIENT_ID,key:process.env.HEARTH_GOOGLE_PICKER_KEY}
    : require('node:fs').existsSync(path.join(__dirname,'google-public.cjs')) ? require('./google-public.cjs') : null
  const googleReady=()=>!!googleConfig
  const studioOpen = require('./studio-open.cjs').createStudioOpen({
    windowFor:()=>rendererReady&&!quitting&&!closeAuthorized?win:undefined,
    checkFile:file=>{
      if(moving||activeWrites)throw Error('File operation in progress.');
      verifyAvailable(file);
    },
    register:file=>openedPaths.add(file)
  });
  const handlers = {
    readStudioOpen:studioOpen.read,
    ackStudioOpen:studioOpen.ack,
    googleReady,
    googleImport:()=>{if(!googleConfig)throw Error('Google Drive is unavailable in this build.');return google.start(googleConfig)},
    cancelGoogle:()=>google.close(),
    connectSource:input=>sourceReader.connect(input),
    disconnectSource:id=>sourceReader.disconnect(id),
    sourcePreview:(file,options)=>sourceReader.request(file,options),
    cancelSource:()=>sourceReader.cancel(),
    suggestionMutes:(action,input)=>suggestionMutes.request(action,input),
    writingDefaults:(action,input)=>writingDefaults.request(action,input),
    projectSources:(action,input)=>projectSources.request(action,input),
    async manageHistory(action,input){
      const result=await keptWork.manage(action,input,async item=>{
        const reveal=action==='list',remove=action==='remove';
        const choice=await dialog.showMessageBox(win,{
          type:remove?'warning':'question',defaultId:0,cancelId:0,
          buttons:['Cancel',reveal?'Show saved items':remove?'Forget item':'Reconnect'],
          message:reveal?'Show private history for this profile?':remove?'Forget '+item.kind+' '+item.code+'?':'Reconnect '+item.kind+' '+item.code+' to this file?',
          detail:reveal?'Only saved titles, types, dates and reference codes will appear for two minutes.':
            remove?'This removes one saved entry and its evidence. Files, backups and other saved items stay unchanged.':
            'Hearth will verify the original file and its contents before moving its private association to '+item.path,
        });
        return choice.response===1;
      });
      if(result?.done)win?.webContents.send('hearth:history-changed');
      return result;
    },
    async keptWork(action,input){
      if(action!=='clear')return keptWork.request(action,input);
      const choice=await dialog.showMessageBox(win,{
        type:'warning',buttons:['Cancel','Forget all saved work'],defaultId:0,cancelId:0,
        message:'Forget all saved work and writing preferences?',
        detail:'This removes all private assistant answers, calculation methods, saved project source sets, writing preferences and suggestion mutes in this profile, including those for moved or missing files. Your documents, drafts and backups stay unchanged. This cannot be undone.',
      });
      if(choice.response!==1)return {state:'cancelled'};
      // Refuse before changing any store if one cannot be read by this build.
      try{await Promise.all([keptWork.checkReadable(),projectSources.checkReadable(),writingDefaults.checkReadable(),suggestionMutes.checkReadable()])}
      catch{throw Error('History unavailable. No saved work was removed.')}
      // Always wait for all stores before reporting completion or failure.
      const results=await Promise.allSettled([keptWork.request('clear',{confirm:true}),projectSources.clear(),writingDefaults.clear(),suggestionMutes.clear()]);
      interrupt();
      if(results.some(r=>r.status==='rejected'))throw Error('Some saved work could not be removed. Unlock the profile and retry.');
      win?.webContents.send('hearth:history-changed');
      return results[0].value;
    },
    ...vaultHandlers,
    'vault:discover': (root,query,...extra) => {
      if(extra.length)throw Error('Check the vault and search terms.');
      return discover(root,query,verifyAvailable);
    },
    'vault:cancelDiscovery': (...args) => {
      if(args.length)throw Error('Invalid discovery cancellation.');
      cancelDiscovery();
    },
    'vault:move': plan => exclusiveMove(()=>moveNote(plan)),
    'vault:open': () => exclusiveMove(async()=>{
      const index=await vault.open();
      if(!index)return null;
      try{
        const recovered=await mover.recover(index.root);
        return recovered ? vault.refresh() : index;
      }catch(error){
        vault.close();
        const {response}=await dialog.showMessageBox(win,{
          type:'error',message:'Vault move needs recovery',buttons:['Keep protected copies','Export recovery copies…'],
          cancelId:0,defaultId:0,
          detail:String(error.message)+'\nNo external edits will be overwritten. You can export the available versions as unencrypted files to a separate empty folder. The protected recovery record stays in place.'
        });
        if(response===1){
          const chosen=await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory'],title:'Choose an empty folder outside the vault'});
          if(!chosen.canceled){
            const result=await mover.exportConflict(index.root,chosen.filePaths[0]);
            await dialog.showMessageBox(win,{message:'Recovery copies exported',detail:result.files+' files in '+chosen.filePaths[0]});
          }
        }
        throw error;
      }
    }),
    async 'vault:read'(file) {
      const snapshot = await vault.read(file);
      markOpened(snapshot.path);
      return snapshot;
    },
    ...session,
    sessionSave(value, proof) {
      return Promise.resolve(session.sessionSave(value, proof ? () => services.assertReviewGrant(proof) : undefined))
        .then(result=>{if(proof?.requestId)services.reviewCommitted(proof);return result;});
    },
    async confirmRestore() {
      const skipped = await migration.migrationWarnings(directory, protection);
      const retained = await migration.finalizeMigration(profile, directory, protection);
      return [skipped, retained].filter(Boolean).join(' ');
    },
    async checkLinkedFile(file,token,identity){
      if(moving || !identity || !openedPaths.has(file))return false;
      try{
        verifyAvailable(file);
        if(await fs.realpath(file)!==file)return false;
        const current=await files.checked(file,token);
        verifyAvailable(file);
        return !moving && current.linkIdentity===identity;
      }catch{return false}
    },
    loadLinks: () => records.load('links'),
    storeLinks(text) {
      if (typeof text !== 'string' || !Array.isArray(JSON.parse(text))) throw new Error('Invalid linked values.');
      return records.store('links', text);
    },
    async intake(paths,force=false) {
      const {extensions}=require('./intake.cjs');
      if(!paths){
        const picked=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections'],
          ...(force?{title:'Import',filters:[{name:'Documents and datasets',extensions:[...extensions,...sourceExtensions]},{name:'SQLite and Parquet',extensions:sourceExtensions}]}:{})});
        if(picked.canceled)return [];
        paths=picked.filePaths;
      }
      for(const file of paths)sourceReader.allow(file)
      return paths.map(file=>({file,convert:force||isSource(file)||/\.(docx|xlsx|ods|pdf)$/i.test(file)}));
    },
    readImport: file=>require('./intake.cjs').readImport(file),
    async open(paths, encoding, mixed=false) {
      if (!paths) {
        const picked = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
        if (picked.canceled) return [];
        paths = picked.filePaths;
      }
      const opened = [];
      let skipFailures = false;
      for (const file of paths) {
        for (;;) {
          try {
            verifyAvailable(file);
            opened.push(await files.read(file, encoding));
            break;
          } catch (error) {
            if (paths.length === 1 && !mixed) throw error;
            if (skipFailures) break;
            const {response} = await dialog.showMessageBox(win, {
              type: 'warning', message: 'Could not open ' + path.basename(file),
              detail: path.dirname(file) + '\n' + error.message,
              buttons: ['Skip file','Retry','Skip remaining errors'], defaultId:0, cancelId:0,
            });
            if (response === 1) continue;
            skipFailures = response === 2;
            break;
          }
        }
      }
      await remember(opened);
      return opened;
    },
    async read(file, encoding) {
      const snapshot = await files.read(file, encoding);
      markOpened(snapshot.path);
      return snapshot;
    },
    openExternal: url => shell.openExternal(webAddress(url)),
    async openRelative(docPath, href) {
      if (!openedPaths.has(docPath)) throw new Error('Open the source document before following its local links.');
      const snapshot = await files.localDocument(docPath, href);
      await remember([snapshot]);
      return snapshot;
    },
    async publish(request) {
      const proof=request.agent && {...request.agent,format:request.kind};
      if(proof)services.assertExport(proof);
      let finish;
      const verify=proof?()=>{finish=services.assertExport(proof,true)}:undefined;
      let ok=false;
      try {
        ok=await require('./publish.cjs').publish(win,openedPaths,request,verify);
        return ok;
      } finally { finish?.(ok); }
    },
    async desktopCommand(command) {
      if (command === 'recover-previous') {
        const choice = await dialog.showMessageBox(win, {
          type:'warning', message:'Recover a copy of the previous profile?',
          detail:'The previous version requires unencrypted files. The new folder may contain private drafts, notes and recent paths from before the upgrade. Choose a private local destination. Your current profile stays intact.',
          buttons:['Cancel','Choose folder…'], defaultId:0, cancelId:0,
        });
        if (choice.response !== 1) return;
        const picker = await dialog.showOpenDialog(win,{properties:['openDirectory','createDirectory']});
        if (picker.canceled) return;
        const {restored, skipped} = await migration.restoreLegacyCopy(directory,protection,picker.filePaths[0]);
        await dialog.showMessageBox(win,{message:'Previous profile copy verified',detail:restored +
          (skipped ? '\nSome unreadable records were preserved separately.' : '')});
        return;
      }
      if (command === 'sample-project') return openSample();
      if (!win) return;
      if (['cut','copy','paste','pasteAndMatchStyle','selectAll'].includes(command)) win.webContents[command]();
      if (['zoomIn','zoomOut','resetZoom'].includes(command)) {
        const next = win.webContents.getZoomLevel() + (command === 'zoomIn' ? 1 : -1);
        win.webContents.setZoomLevel(command === 'resetZoom' ? 0 : Math.max(-3, Math.min(5, next)));
      }
    },
    async attachImage(docPath, bytes) {
      if (!openedPaths.has(docPath)) throw new Error('Save the document before adding images.');
      return require('./attachments.cjs').attachImage(win, docPath, bytes);
    },
    async pickImage(docPath) {
      if (!openedPaths.has(docPath)) throw new Error('Save the document before choosing an image.');
      const directory = path.dirname(docPath);
      const choice = await dialog.showOpenDialog(win, {
        title: 'Choose an image in the document folder', defaultPath: directory, properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp'] }],
      });
      if (choice.canceled || !choice.filePaths.length) return null;
      const relative = path.relative(directory, choice.filePaths[0]);
      if (path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') {
        throw new Error('Choose an image in the document folder or one of its subfolders.');
      }
      return relative.split(path.sep).map(encodeURIComponent).join('/');
    },
    image: (docPath, relativePath) => {
      if (!openedPaths.has(docPath)) throw new Error('Open the source document before previewing its local images.');
      return files.localImage(docPath, relativePath, chartImage);
    },
    async save(request) {
      await require('./intake.cjs').protectOrigin(request.path,request.importOrigin);
      let destinationToken;
      if (request.as && !request.copy) {
        const destination = await files.inspect(request.path).catch(error => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        files.assertSaveFormat(request, destination?.bytes);
        if (destination) {
          const canonical = await fs.realpath(request.path);
          if (request.openTargets?.includes(canonical)) throw new Error('OPEN_DESTINATION: Close the destination tab before replacing its file.');
          const answer = await dialog.showMessageBox(win, {
            type: 'warning', buttons: ['Cancel', 'Replace File'], defaultId: 0, cancelId: 0,
            message: 'Replace ' + path.basename(request.path) + '?', detail: request.path,
          });
          if (answer.response !== 1) throw new Error('CANCELLED: Save As was cancelled.');
          destinationToken = destination.token;
        }
      }
      const previousIdentity=await keptWork.beforeSave(request).catch(()=>undefined);
      const saved = await files.save(request, { destinationToken });
      // A history failure cannot change the outcome of an acknowledged disk write.
      // A missed rebind remains detached and requires a fresh user decision.
      void keptWork.afterSave(request,saved,previousIdentity).catch(()=>keptWork.invalidate());
      await remember([saved]);
      return saved;
    },
    async pickSave(defaultPath) {
      const result = await dialog.showSaveDialog(win, { defaultPath });
      return result.canceled ? null : result.filePath;
    },
    async pickFolder() {
      const result = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
      return result.canceled ? null : result.filePaths[0];
    },
    list: files.list,
    cancelSearch,
    async search(directory, query, regex, matchCase, id) {
      cancelSearch();
      const controller = new AbortController();
      currentSearch = { id, controller };
      try {
        return await require('./search.cjs')(directory, query, regex, matchCase, controller.signal);
      } finally {
        if (currentSearch?.controller === controller) currentSearch = undefined;
      }
    },
    async rename(file,target,token){
      const saved=await files.relocate(file,target,token,true);
      if(token && openedPaths.has(file)){
        markOpened(saved.path);
        void keptWork.afterMove(file,token,saved).catch(()=>keptWork.invalidate());
      }
      return saved;
    },
    duplicate: (file, target, token) => files.relocate(file, target, token, false),
    mkdir: directory => fs.mkdir(directory),
    reveal: file => shell.showItemInFolder(file),
    copyPath: file => clipboard.writeText(file),
    trash: (file, token) => files.serialize(file, async () => {
      const source = token === undefined ? await files.inspect(file) : await files.checked(file, token);
      const response = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Cancel', 'Move to Trash'], defaultId: 0, cancelId: 0,
        message: 'Move ' + path.basename(file) + ' to Trash?', detail: file,
      });
      if (response.response !== 1) return false;
      await files.checked(file, source.token);
      await shell.trashItem(file).catch(() => { throw new Error('Trash is unavailable for this file. The file was kept.'); });
      return true;
    }),
    recent: () => [...recent],
    rendererReady: () => { rendererReady = true; deliver(); },
    closeReady: async () => {
      await Promise.all([keptWork.drain(),projectSources.drain(),writingDefaults.drain(),suggestionMutes.drain()]);
      await cleanupServices().catch(() => {});
      closeAuthorized = true;
      if (updates?.afterClose()) return;
      if (quitting) app.quit();
      else win?.close();
    },
    closeCancelled: () => { quitting = false; updates?.cancelClose(); },
  };
  for (const [name, handler] of Object.entries(handlers)) {
    ipcMain.handle('hearth:' + name, (event, ...args) => {
      if (event.sender !== win?.webContents || event.senderFrame?.url !== rendererUrl ||
          event.senderFrame !== event.sender.mainFrame) throw new Error('Untrusted renderer.');
      if (name==='read'||name==='readImport'||name==='sourcePreview'||name==='vault:read')verifyAvailable(args[0]);
      if(name==='vault:evidence')verifyAvailable(args[1]);
      if (moving && ['open','read','readImport','sourcePreview','vault:read','vault:refresh','vault:close','vault:evidence','vault:discover','projectSources','writingDefaults','suggestionMutes'].includes(name))
        throw Error('Wait for the vault operation to finish.');
      if (['save','publish','trash','duplicate','rename','mkdir','attachImage'].includes(name)) {
        if(moving)throw Error('A vault move is in progress. Retry when it finishes.');
        if(name==='save')verifyAvailable(args[0].path);
        if(['trash','duplicate','rename'].includes(name)){verifyAvailable(args[0]);if(name!=='trash')verifyAvailable(args[1])}
        activeWrites++;
        return Promise.resolve().then(()=>handler(...args)).finally(()=>activeWrites--);
      }
      return handler(...args);
    });
  }
  const {powerMonitor}=require('electron');
  const interrupt=()=>{ vault.cancelDiscovery(); google.close(); sourceReader.disconnect(); sourceReader.cancel(); keptWork.invalidate(); projectSources.invalidate();writingDefaults.invalidate();suggestionMutes.invalidate(); if(win&&!win.isDestroyed()&&!win.webContents.isDestroyed())win.webContents.send('hearth:suspend'); };
  powerMonitor.on('suspend',interrupt);
  powerMonitor.on('lock-screen',interrupt);
  const services = require('./services.cjs').registerServices({ ipcMain, getWindow, profile, records,
    studioFiles:{
      setTabs:paths=>{
        if(!Array.isArray(paths)||paths.some(p=>typeof p!=='string'||!path.isAbsolute(p)))throw Error('Invalid open tabs.');
        studioTabs=new Set(paths.map(studioKey));
      },
      open:studioOpen.open,
      isOpen:file=>{
        verifyAvailable(file);
        return !rendererReady||!studioTabs||studioOpen.isOpening(file)||studioTabs.has(studioKey(file));
      },
      write:async operation=>{
        if(moving||activeWrites)throw Error('Wait for the active file operation.');
        activeWrites++;
        try{return await operation()}finally{activeWrites--}
      }
    }
  });
  cleanupServices = services.close;
  restoreServices = services.restore;
  updates = require('./updates.cjs').createUpdates({
    version:app.getVersion(), records,
    supported:app.isPackaged && require('node:fs').existsSync(path.join(process.resourcesPath,'app-update.yml')) &&
      (process.platform !== 'linux' || Boolean(process.env.APPIMAGE)),
    load:()=>require('electron-updater').autoUpdater,
    verifyDownload:process.platform==='linux' ? require('./linux-update.cjs').verifyLinux : undefined,
    prompt:options=>dialog.showMessageBox(win,options),
    ready:()=>Boolean(win && !win.isDestroyed() && rendererReady && !quitting && !closeAuthorized),
    refresh:updateMenu,
    close:()=>win.close(),
    installing:()=>win?.setEnabled(false),
    recover:()=>{
      closeAuthorized=false; quitting=false;
      if(win && !win.isDestroyed()) win.setEnabled(true);
      void restoreServices().catch(()=>dialog.showErrorBox('Hearth Studio','Restart Hearth to reconnect services.'));
    }
  });
  await updates.start();
  updateMenu();
  await openWindow();
}

// macOS can reopen the window while the process and its IPC handlers live on.
async function openWindow() {
  if (!restoreServices || win || openingWindow || quitting) return;
  openingWindow=true;
  try {
    await restoreServices();
    if (!win && !quitting) createWindow();
  } finally {
    openingWindow=false;
  }
}

function createWindow() {
  rendererReady = false;
  closeAuthorized = false;
  // Keep automated development journeys from accepting the operator's keyboard input.
  const isolatedJourney = !app.isPackaged && process.platform === 'darwin' &&
    process.env.HEARTH_PROFILE && process.env.HEARTH_QUALIFICATION_NONFOCUS === '1';
  win = new BrowserWindow({
    ...(isolatedJourney ? { focusable: false } : {}),
    width: 1440, height: 900, minWidth: 420, minHeight: 400,
    icon: path.join(__dirname, '../resources/icons/128x128.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.bundle.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
    },
  });
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);
  win.webContents.on('render-process-gone', () => { cancelSearch(); vault.close(); void cleanupServices().catch(() => {}); });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('close', event => {
    if (closeAuthorized || !rendererReady || win.webContents.isCrashed()) return;
    event.preventDefault();
    dispatch('close-app');
  });
  win.on('closed', () => {
    win = undefined;
    rendererReady = false;
    cancelSearch();
    openedPaths.clear();
    studioTabs=undefined;
    vault.close();
    void cleanupServices().catch(() => {});
  });
  void win.loadFile(index);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_event, argv, cwd) => {
    deliver(initialArgs(argv, cwd));
    if (win?.isMinimized()) win.restore();
    win?.focus();
  });
  app.on('open-file', (event, file) => { event.preventDefault(); deliver([file]); });
  app.whenReady().then(setup).catch(error => {
    dialog.showErrorBox('Hearth Studio could not start', error.message);
    app.exit(1);
  });
  app.on('activate', () => { void openWindow().catch(()=>dialog.showErrorBox('Hearth Studio','Could not reopen the workspace.')); });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
