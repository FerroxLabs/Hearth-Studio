const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');

const limit = 1024 * 1024;
const maxPeers = 16;

// Windows Node named pipes cannot set a DACL at creation. Use a local .NET
// pipe with the current user's SID and a network logon deny rule, or fail
// closed. The program is constant. Only bytes flow through the duplex relay.
const windowsRelay = [
  "$ErrorActionPreference='Stop'",
  "$owner=[Security.Principal.WindowsIdentity]::GetCurrent().User",
  "$network=[Security.Principal.SecurityIdentifier]::new([Security.Principal.WellKnownSidType]::NetworkSid,$null)",
  "$acl=[IO.Pipes.PipeSecurity]::new()",
  "$acl.SetAccessRuleProtection($true,$false)",
  "$acl.SetOwner($owner)",
  "$acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($network,'FullControl','Deny'))",
  "$acl.AddAccessRule([IO.Pipes.PipeAccessRule]::new($owner,'FullControl','Allow'))",
  "$pipe=[IO.Pipes.NamedPipeServerStream]::new($env:HEARTH_PIPE,'InOut',18,'Byte','Asynchronous',8192,8192,$acl)",
  "try {",
  "  $parent=[Diagnostics.Process]::GetProcessById([int]$env:HEARTH_PARENT)",
  "  $waiting=$pipe.WaitForConnectionAsync()",
  "  [Console]::Error.WriteLine('ready')",
  "  while (!$waiting.Wait(1000)) { if ($parent.HasExited) { return } }",
  "  [Console]::Error.WriteLine('connected')",
  "  $upstream=$pipe.CopyToAsync([Console]::OpenStandardOutput())",
  "  $downstream=[Console]::OpenStandardInput().CopyToAsync($pipe)",
  "  [void][Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]@($upstream,$downstream))",
  "} finally { $pipe.Dispose() }",
].join('\n');

async function windowsTransport(accept) {
  const name = 'hearth-' + randomUUID();
  const root = process.env.SystemRoot;
  if (!root || !path.win32.isAbsolute(root)) throw Error('Windows private IPC is unavailable.');
  const exe = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const relays = new Set();
  let stopped = false;
  function stop() {
    stopped = true;
    for (const child of relays) child.kill();
  }
  function listen() {
    return new Promise((resolve, reject) => {
      const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsRelay], {
        windowsHide: true,
        env: {SystemRoot:root, WINDIR:root, HEARTH_PIPE:name, HEARTH_PARENT:String(process.pid)},
      });
      relays.add(child);
      const timer = setTimeout(fail, 10000);
      function fail() {
        clearTimeout(timer);
        child.kill();
        reject(Error('Windows owner-only pipe is unavailable.'));
      }
      child.once('error', fail);
      child.once('close', () => {
        relays.delete(child);
        clearTimeout(timer);
        reject(Error('Windows owner-only pipe could not start.'));
      });
      child.stdin.on('error', () => child.kill());
      createInterface({input:child.stderr}).on('line', line => {
        if (stopped) return;
        if (line === 'ready') { clearTimeout(timer); resolve(); }
        else if (line === 'connected') {
          accept(child.stdout, child.stdin, () => child.kill());
          listen().catch(stop);
        } else fail();
      });
    });
  }
  // Keep two listening instances so clients can connect concurrently.
  try { await Promise.all([listen(), listen()]); }
  catch (error) { stop(); throw error; }
  return {endpoint:'\\\\.\\pipe\\' + name, stop};
}

async function unixTransport(accept) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hearth-'));
  const endpoint = path.join(dir,'ipc');
  const server = net.createServer(socket => accept(socket, socket, () => socket.destroy()));
  async function stop() {
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, {recursive:true,force:true});
  }
  async function privateMode(file, mode) {
    await fs.chmod(file,mode);
    const stat = await fs.lstat(file);
    if (stat.uid !== process.getuid() || (stat.mode & 0o777) !== mode) throw Error('Private local IPC is unavailable.');
  }
  try {
    await privateMode(dir, 0o700);
    if (Buffer.byteLength(endpoint) > 103) throw Error('Temporary path is too long for a local socket.');
    await new Promise((resolve,reject) => server.once('error',reject).listen(endpoint, resolve));
    await privateMode(endpoint, 0o600);
    return {endpoint,stop};
  } catch (error) { await stop(); throw error; }
}

function createTransport({onPair, onDisconnect, onRequest, onResume}) {
  const peers = new Map();
  let listener;
  function challenge({id,name,code,until,workspace,studio}) {
    return {id,name,code,until,...(workspace ? {workspace:true} : {}),...(studio?{studio}:{})};
  }
  function accept(input, output, close) {
    if (!listener || peers.size >= maxPeers) { close(); return; }
    const id = randomUUID();
    const peer = {id,paired:false,close,timers:new Set(),name:'',code:'',output};
    peers.set(id,peer);
    const drop = () => disconnect(id);
    input.once('close',drop);
    input.once('end',drop);
    input.once('error',drop);
    peer.expiry = setTimeout(drop,5000);
    function prompt(){
      do { peer.code = String(randomInt(1000000)).padStart(6,'0'); }
      while ([...peers.values()].some(p => p !== peer && p.code === peer.code));
      clearTimeout(peer.expiry);
      peer.until = Date.now()+60000;
      peer.expiry = setTimeout(drop,60000);
      if (write(peer,{type:'challenge',code:peer.code})) onPair(challenge(peer));
    }
    async function authenticate(frame){
      try{
        const {verifyBridge}=require('./studio-identity.cjs');
        peer.studio=verifyBridge(peer.claim,peer.name,peer.nonce,frame.proof);
        delete peer.nonce;
        const resume=await onResume({id,name:peer.name,studio:peer.studio});
        if(peers.get(id)!==peer)return;
        peer.checking=false;
        if(resume!==true)return prompt();
        clearTimeout(peer.expiry);
        peer.paired=true;
        write(peer,{type:'paired',id});
      }catch{drop()}
    }
    let buffer = Buffer.alloc(0);
    input.on('data', chunk => {
      let offset = 0;
      while (offset < chunk.length && peers.has(id)) {
        const end = chunk.indexOf(10,offset);
        const bytes = chunk.subarray(offset,end < 0 ? chunk.length : end);
        if (buffer.length + bytes.length >= (peer.paired ? limit : 1024)) { drop(); return; }
        buffer = buffer.length ? Buffer.concat([buffer,bytes]) : bytes;
        if (end < 0) return;
        let frame;
        try { frame = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer)); }
        catch { drop(); return; }
        buffer = Buffer.alloc(0);
        offset = end + 1;
        if (!peer.paired) {
          if(peer.checking)return drop();
          if(peer.nonce){
            if(frame?.type!=='proof')return drop();
            peer.checking=true;
            void authenticate(frame);
            continue;
          }
          if (peer.code || frame?.type !== 'pair' || typeof frame.name !== 'string' || !frame.name.trim() ||
              frame.name.length > 100 || /[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(frame.name)) {
            drop(); return;
          }
          peer.name = frame.name.trim();
          peer.workspace = frame.workspace === 1;
          if(frame.studio!==undefined){
            if(peer.workspace||!frame.studio||!onResume)return drop();
            peer.claim=frame.studio;
            peer.nonce=randomBytes(32).toString('hex');
            write(peer,{type:'nonce',nonce:peer.nonce});
          }else prompt();
        } else {
          void request(peer,frame);
        }
      }
    });
  }
  function write(peer,value) {
    if (!peers.has(peer.id)) return false;
    const line = JSON.stringify(value)+'\n';
    if (Buffer.byteLength(line)>limit || peer.output.writableLength>limit || !peer.output.writable) {
      disconnect(peer.id); return false;
    }
    peer.output.write(line);
    return true;
  }
  async function request(peer,rpc) {
    if (rpc?.jsonrpc!=='2.0' || typeof rpc.method!=='string' ||
        (rpc.id!==undefined && typeof rpc.id!=='string' && !Number.isSafeInteger(rpc.id)) ||
        peer.timers.size>=10) { disconnect(peer.id); return; }
    const timer=setTimeout(()=>disconnect(peer.id),30000);
    peer.timers.add(timer);
    let response;
    try { response={result:await onRequest(peer.id,rpc)}; }
    catch(error) {
      response={error:{code:Number.isInteger(error?.code)?error.code:-32000,message:error?.message || 'Request failed.'}};
    } finally { clearTimeout(timer); peer.timers.delete(timer); }
    if (rpc.id!==undefined) write(peer,{jsonrpc:'2.0',id:rpc.id,...response});
  }
  function disconnect(id) {
    const peer=peers.get(id);
    if (!peer) return false;
    peers.delete(id);
    clearTimeout(peer.expiry);
    for (const timer of peer.timers) clearTimeout(timer);
    peer.close();
    onDisconnect(id);
    return true;
  }
  function confirm(id,code) {
    const peer=peers.get(id);
    if (!peer?.code || peer.paired) return false;
    if (Date.now()>=peer.until || peer.code!==code) { disconnect(id); return false; }
    clearTimeout(peer.expiry);
    peer.paired=true;
    peer.code='';
    return write(peer,{type:'paired',id});
  }
  function deny(id) {
    return peers.get(id)?.code ? disconnect(id) : false;
  }
  async function start() {
    if (!listener) listener=await (process.platform==='win32'?windowsTransport:unixTransport)(accept);
    return listener.endpoint;
  }
  async function stop() {
    const previous=listener;
    listener=undefined;
    for(const id of peers.keys()) disconnect(id);
    await previous?.stop();
  }
  return {
    start,stop,confirm,deny,disconnect,
    pending:()=>[...peers.values()].filter(peer=>peer.code).map(challenge),
    clients:()=>[...peers.values()].filter(peer=>peer.paired).map(({id,name})=>({id,name})),
  };
}

module.exports={createTransport};
