const path = require('node:path');
const { randomUUID } = require('node:crypto');

const policy = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const head = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
  policy + '"><title>Offline report</title><style>';
const middle = '</style></head><body><main>';
const end = '</main></body></html>';
const pngPrefix = 'data:image/png;base64,';
const reportLimit = 20 * 1024 * 1024;
const formats = new Set(['html','pdf','print','csv','tsv','svg','png','docx','xlsx']);
const reports = new Set(['html','pdf','print','docx']);

function check(ok, message = 'The export preview is invalid. Rebuild the preview and try again.') {
  if (!ok) throw Error(message);
}

function pngBytes(uri) {
  check(uri.startsWith(pngPrefix));
  const encoded = uri.slice(pngPrefix.length);
  const bytes = Buffer.from(encoded,'base64');
  check(bytes.length > 45 && bytes.toString('base64') === encoded &&
    bytes.subarray(0,16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
    bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082' && bytes.includes('IDAT'));
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  check(width > 0 && height > 0 && width <= 8192 && height <= 8192 && width * height <= 12_000_000);
  return bytes;
}

// Accept only the renderer’s small generated grammar. No source HTML, URLs,
// SVG references, arbitrary attributes, active content or downloadable fonts.
function checkMarkup(text, svg, links=[]) {
  const stack = [];
  for (let i = text.indexOf('<'); i !== -1;) {
    const next = text.indexOf('>',i);
    check(next !== -1);
    const tag = text.slice(i+1,next);
    if (tag[0] === '/') {
      check(tag.slice(1) === stack.pop());
    } else if (svg) {
      const name = tag.split(' ',1)[0];
      check(/^(svg|g|rect|path|title|desc|text)$/.test(name));
      check(/^(?: (?:xmlns="http:\/\/www.w3.org\/2000\/svg"|role="img"|aria-labelledby="chart-title chart-scope"|id="chart-(?:title|scope)"|(?:x|y|width|height|viewBox|font-size)="[0-9 .e+%-]+"|d="[M0-9 V]+"|(?:fill|stroke)="#[0-9a-f]+"|font-family="sans-serif"|font-weight="bold"))*\/?$/i.test(tag.slice(name.length)));
      if (!tag.endsWith('/')) stack.push(name);
    } else if (/^ol start="[0-9]{1,9}"$/.test(tag)) {
      stack.push('ol');
    } else if (/^span data-reference="[0-9]{1,2}"$/.test(tag)) {
      check(Number(tag.split('"')[1])<links.length);
      stack.push('span');
    } else if (tag.startsWith('img ')) {
      const match = tag.match(/^img alt="[^"<>]*" src="([^"<>]+)"$/);
      check(match);
      pngBytes(match[1]);
    } else if (tag !== 'br' && tag !== 'hr') {
      check(/^(h[1-6]|p|strong|em|del|blockquote|ul|ol|li|code|pre|table|thead|tbody|tr|td|th|small)$/.test(tag));
      stack.push(tag);
    }
    check(stack.length <= 128);
    i = text.indexOf('<',next+1);
  }
  check(stack.length === 0);
}

function validate(kind, content, links=[]) {
  check(typeof content === 'string' && content.length && !content.includes('\0'));
  check(Buffer.byteLength(content) <= (reports.has(kind) ? reportLimit : 64 * 1024 * 1024),
    'The export exceeds its size limit. Choose a smaller selection.');
  if (reports.has(kind)) {
    const split = content.indexOf(middle);
    check(content.startsWith(head) && content.endsWith(end) && split > head.length);
    const css = content.slice(head.length, split);
    check(!/[<>\\]|url\s*\(|@import/i.test(css));
    const body = content.slice(split + middle.length,-end.length);
    check(Array.isArray(links) && links.length<=100 && (!links.length||kind==='docx'));
    for(const link of links){
      check(typeof link==='string' && link.length<=2048 && require('./external.cjs').webAddress(link)===link &&
        link.startsWith('https://') && !new URL(link).search && !/sk-(?:flux-|ant-)?[a-z0-9_-]{12,}/i.test(decodeURIComponent(link)));
    }
    checkMarkup(body,false,links);
    if (kind === 'docx') return require('./office-export.cjs').document(body,pngBytes,links);
  } else if (kind === 'svg') {
    check(content.startsWith('<svg xmlns="http://www.w3.org/2000/svg" ') && content.endsWith('</svg>'));
    checkMarkup(content,true);
  } else if (kind === 'png') return pngBytes(content);
  else if (kind === 'xlsx') return require('./office-export.cjs').workbook(JSON.parse(content));
  return Buffer.from(content,'utf8');
}

// Serve the exact snapshot from an ephemeral session. Large reports must not
// be turned into Chromium navigation URLs or written to plaintext temp files.
async function render({BrowserWindow,session}, parent, bytes, print) {
  const unique = randomUUID();
  const isolated = session.fromPartition('hearth-print-' + unique,{cache:false});
  const url = 'hearth-print://offline/' + unique;
  isolated.setPermissionRequestHandler((_contents,_permission,callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest(({url:target},callback) =>
    callback({cancel:target !== url && !target.startsWith(pngPrefix)}));
  isolated.protocol.handle('hearth-print', request => request.url === url
    ? new Response(bytes,{headers:{'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':policy}})
    : new Response(null,{status:403}));
  let hidden, timer;
  const close = () => { if (hidden && !hidden.isDestroyed()) hidden.destroy(); };
  try {
    hidden = new BrowserWindow({
      show:false, skipTaskbar:true,
      webPreferences:{session:isolated,sandbox:true,nodeIntegration:false,contextIsolation:true,
        javascript:false,webSecurity:true,devTools:false,plugins:false},
    });
    parent.once('closed',close);
    const contents = hidden.webContents;
    contents.setWindowOpenHandler(() => ({action:'deny'}));
    contents.on('will-navigate', event => event.preventDefault());
    const interrupted = new Promise((_resolve,reject) => {
      const fail = () => reject(Error('The print preview was interrupted.'));
      hidden.once('closed',fail);
      contents.once('render-process-gone',fail);
      timer = setTimeout(fail,30000);
    });
    await Promise.race([hidden.loadURL(url),interrupted]);
    if (print) {
      clearTimeout(timer); // The user decides when to dismiss the system dialog.
      const job = new Promise((resolve,reject) => {
        contents.print({silent:false,printBackground:true},(success,reason) => {
          if (success || /cancel/i.test(reason)) resolve(success);
          else reject(Error('Print failed. Check the printer and try again.'));
        });
      });
      return await Promise.race([job,interrupted]);
    }
    const pdf = await Promise.race([contents.printToPDF({printBackground:true,preferCSSPageSize:true}),interrupted]);
    check(Buffer.isBuffer(pdf) && pdf.subarray(0,5).toString() === '%PDF-' &&
      pdf.subarray(-1024).toString('latin1').trimEnd().endsWith('%%EOF'), 'PDF rendering did not complete.');
    return pdf;
  } finally {
    clearTimeout(timer);
    parent.removeListener('closed',close);
    close();
    isolated.protocol.unhandle('hearth-print');
    isolated.webRequest.onBeforeRequest(null);
  }
}

function createPublisher(electron, writeArtifact) {
  return async function publish(win,openedPaths,{kind,html,name,content,links}) {
    check(formats.has(kind), 'Choose an available export format.');
    check(typeof name === 'string' && name.trim() && !/[\\/\x00-\x1f]/.test(name) && !/^\.+$/.test(name),
      'Choose a valid export filename.');
    let bytes = validate(kind,reports.has(kind) ? html : content,links);
    if (kind === 'print') return render(electron,win,bytes,true);
    const extension = '.' + kind;
    // The document dialog supplies the original document name. Data exports
    // already carry their requested output filename, including its extension.
    const defaultPath = reports.has(kind) ? path.parse(name).name + extension : name;
    const wrongType = 'Choose a filename ending in ' + extension + '.';
    check(path.extname(defaultPath).toLowerCase() === extension,wrongType);
    const chosen = await electron.dialog.showSaveDialog(win,{
      title:'Export ' + kind.toUpperCase(),defaultPath,filters:[{name:kind.toUpperCase(),extensions:[kind]}],
    });
    if (chosen.canceled) return false;
    check(typeof chosen.filePath === 'string' && path.isAbsolute(chosen.filePath) &&
      path.extname(chosen.filePath).toLowerCase() === extension,wrongType);
    if (kind === 'pdf') bytes = await render(electron,win,bytes,false);
    if (win.isDestroyed()) return false;
    check(!openedPaths.has(chosen.filePath), 'Choose a new name. That file is open in Hearth.');
    await writeArtifact(chosen.filePath,bytes);
    return true;
  };
}

function publish(win,openedPaths,request,verify) {
  return createPublisher(require('electron'),(file,bytes)=>require('./files.cjs').writeArtifact(file,bytes,verify))(win,openedPaths,request);
}

module.exports = {publish,createPublisher};
