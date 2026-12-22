// Real disposable local sockets. No document store, app profile or network.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { lstat } from 'node:fs/promises';
import path from 'node:path';
import transport from '../electron/agent-transport.cjs';

let server, endpoint, pairs, closed, dispatch;
const sockets = new Set();
beforeEach(async () => {
  pairs = [];
  closed = [];
  dispatch = vi.fn(async (client, rpc) => ({ client, method:rpc.method }));
  server = transport.createTransport({
    onPair:info=>pairs.push(info),
    onDisconnect:id=>closed.push(id),
    onRequest:dispatch,
  });
  endpoint = await server.start();
},15000);
afterEach(async () => {
  vi.restoreAllMocks();
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await server.stop();
});

async function connect() {
  const socket = createConnection(endpoint);
  sockets.add(socket);
  await once(socket, 'connect');
  socket.on('error', () => {});
  const lines = createInterface({input:socket})[Symbol.asyncIterator]();
  return {
    socket,
    send:frame=>socket.write(JSON.stringify(frame)+'\n'),
    async read() { const next=await lines.next(); expect(next.done).toBe(false); return JSON.parse(next.value); },
    gone: new Promise(resolve=>socket.once('close',resolve)),
  };
}
async function pending() {
  const client=await connect();
  client.send({type:'pair',name:'Editor'});
  const {type,code}=await client.read();
  expect(type).toBe('challenge');
  expect(code).toMatch(/^\d{6}$/);
  const info=pairs.find(item=>item.code===code);
  expect(server.pending()).toContainEqual(info);
  return {...client,...info};
}
async function pair() {
  const peer=await pending();
  expect(server.confirm(peer.id,peer.code)).toBe(true);
  expect(await peer.read()).toEqual({type:'paired',id:peer.id});
  expect(server.confirm(peer.id,peer.code)).toBe(false);
  return peer;
}
const ping={jsonrpc:'2.0',id:1,method:'ping'};
it('uses only a private OS channel, removes it on stop and restarts with a new name', async () => {
  if (process.platform==='win32') {
    expect(endpoint).toMatch(/^\\\\\.\\pipe\\hearth-/);
  } else {
    const dir=await lstat(path.dirname(endpoint)), socket=await lstat(endpoint);
    expect(dir.mode&0o777).toBe(0o700);
    expect(socket.mode&0o777).toBe(0o600);
    expect(socket.isSocket()).toBe(true);
    expect(socket.uid).toBe(process.getuid());
    expect(dir.uid).toBe(process.getuid());
  }
  const client=await pair();
  await server.stop();
  await client.gone;
  expect(closed).toEqual([client.id]);
  if(process.platform!=='win32')await expect(lstat(endpoint)).rejects.toMatchObject({code:'ENOENT'});
  expect(await server.start()).not.toBe(endpoint);
},15000);

it('isolates identically named peers and never accepts an ID supplied by the peer', async () => {
  const first=await pair(), second=await pair();
  expect(first.id).not.toBe(second.id);
  expect(server.clients()).toEqual([{name:'Editor',id:first.id},{name:'Editor',id:second.id}]);
  expect(server.pending()).toEqual([]);
  second.send({...ping,client:first.id});
  expect(await second.read()).toEqual({jsonrpc:'2.0',id:1,result:{client:second.id,method:'ping'}});
  first.socket.end();
  await vi.waitFor(()=>expect(closed).toContain(first.id));
  expect(server.clients()).toEqual([{name:'Editor',id:second.id}]);
  second.send(ping);
  expect((await second.read()).result.client).toEqual(second.id);
  expect(server.disconnect(second.id)).toBe(true);
  await second.gone;
  expect(server.disconnect(second.id)).toBe(false);
  expect(closed).toEqual([first.id,second.id]);
});

it('refuses RPCs before pairing and destroys failed, denied and expired pairings', async () => {
  const first=await pending();
  first.send(ping);
  await first.gone;
  expect(dispatch).not.toHaveBeenCalled();
  const second=await pending();
  expect(server.confirm(second.id,'bad')).toBe(false);
  expect(server.confirm(second.id,second.code)).toBe(false);
  await second.gone;
  const third=await pending();
  expect(server.deny(third.id)).toBe(true);
  await third.gone;
  const fourth=await pending();
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+61000);
  expect(server.confirm(fourth.id,fourth.code)).toBe(false);
  await fourth.gone;
  expect(server.clients()).toEqual([]);
  expect(server.pending()).toEqual([]);
},15000);

it('reassembles fragmented UTF-8, separates records, and bounds message size in bytes', async () => {
  const peer=await pair();
  const bytes=Buffer.from(JSON.stringify({...ping,method:'αβ'})+'\n'+JSON.stringify({...ping,id:2})+'\n');
  const start=bytes.indexOf('α')+1;
  peer.socket.write(bytes.subarray(0,start));
  peer.socket.write(bytes.subarray(start));
  expect((await peer.read()).result.method).toBe('αβ');
  expect((await peer.read()).id).toBe(2);
  peer.send({...ping,method:'α'.repeat(524288)});
  await peer.gone;
  expect(dispatch).toHaveBeenCalledTimes(2);
});

it('abandons late responses after revocation and closes malformed frames', async () => {
  const peer=await pair();
  const deferred=Promise.withResolvers();
  dispatch.mockImplementationOnce(()=>deferred.promise);
  peer.send(ping);
  await vi.waitFor(()=>expect(dispatch).toHaveBeenCalledOnce());
  server.disconnect(peer.id);
  await peer.gone;
  deferred.resolve({late:true});
  const other=await pair();
  other.socket.write('bad JSON\n');
  await other.gone;
  expect(dispatch).toHaveBeenCalledOnce();
  expect(server.clients()).toEqual([]);
});
