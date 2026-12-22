// Only a local transport address and a self-reported label live in config.
// The one-time challenge is displayed to the client operator on stderr.
const net = require('node:net');
const readline = require('node:readline');
const endpoint = process.env.HEARTH_AGENT_SOCKET;
if (!endpoint || !(process.platform==='win32' ? /^\\\\\.\\pipe\\hearth-[a-z\d-]+$/i.test(endpoint) :
  require('node:path').isAbsolute(endpoint))) process.exit(1);
const socket = net.createConnection(endpoint);
const pending = [];
let bytes=0, paired=false;
const input = readline.createInterface({input:process.stdin,crlfDelay:Infinity});
input.on('line',line=>{
  const size=Buffer.byteLength(line)+1;
  if(size>1048576 || (!paired && (bytes+size>1048576 || pending.length>=10))) return socket.destroy();
  if(paired) socket.write(line+'\n');
  else {pending.push(line);bytes+=size;}
});
socket.once('connect',()=>socket.write(JSON.stringify({type:'pair',name:process.env.HEARTH_AGENT_NAME||'Local client'})+'\n'));
readline.createInterface({input:socket,crlfDelay:Infinity}).on('line',line=>{
  if(paired){process.stdout.write(line+'\n');return;}
  let frame;
  try{frame=JSON.parse(line);}catch{return socket.destroy();}
  if(frame.type==='challenge' && /^\d{6}$/.test(frame.code)) {
    process.stderr.write('Enter this one-time code in Hearth → Agent access: '+frame.code+'\n');
  } else if(frame.type==='paired'){
    paired=true;
    for(const message of pending.splice(0)) socket.write(message+'\n');
  } else socket.destroy();
});
input.on('close',()=>socket.end());
socket.on('error',()=>{process.stderr.write('Hearth local connection unavailable.\n');process.exitCode=1;});
socket.on('close',()=>{input.close();process.stdin.pause();});
