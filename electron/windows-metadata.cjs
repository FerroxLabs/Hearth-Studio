// Read-only probes. No path is interpolated into executable PowerShell source.
const path = require('node:path').win32;
const { execFile, spawn } = require('node:child_process');
const { AsyncLocalStorage } = require('node:async_hooks');
const { performance } = require('node:perf_hooks');
const run = require('node:util').promisify(execFile);
const scope = new AsyncLocalStorage();
const diskChecks = [
  "$drive=[System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($p))",
  "if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { throw 'Unverified volume' }",
  "$descriptor='local'",
].join(';');
const fileChecks = [
  "$f=Get-Item -Force -LiteralPath $p",
  "if ([int]$f.Attributes -band (-bnot 160)) { throw 'Special file attributes' }",
  "$streams=@(Get-Item -Force -LiteralPath $p -Stream *)",
  "if ($streams.Count -ne 1 -or $streams[0].Stream -ne ':$DATA') { throw 'Named streams' }",
  "$acl=Get-Acl -LiteralPath $p",
  "$descriptor=$acl.GetSecurityDescriptorSddlForm([System.Security.AccessControl.AccessControlSections]'Owner,Group,Access')",
  "if (!$descriptor) { throw 'No security descriptor' }",
].join(';');

const oneShot = checks => "$ErrorActionPreference='Stop';$p=$env:HEARTH_METADATA_PATH;" +
  checks + ';[Console]::Write($descriptor)';

const sessionScript = [
  "$ErrorActionPreference='Stop'",
  "$reader=[System.IO.StreamReader]::new([Console]::OpenStandardInput(),[Text.Encoding]::ASCII)",
  "$writer=[System.IO.StreamWriter]::new([Console]::OpenStandardOutput(),[Text.Encoding]::ASCII)",
  "$writer.AutoFlush=$true",
  "while ($null -ne ($line=$reader.ReadLine())) {",
  "if (-not ($line -cmatch '^([1-9][0-9]*)\t([DF])\t([A-Za-z0-9+/]+={0,2})$')) { exit 1 }",
  "$id=$Matches[1];$kind=$Matches[2];$encoded=$Matches[3]",
  "try {",
  "$p=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded))",
  "if ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($p)) -cne $encoded) { throw 'Invalid path encoding' }",
  "$descriptor=$null",
  "if ($kind -eq 'D') {" + diskChecks + "} else {" + fileChecks + "}",
  "$reply=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($descriptor))",
  "$writer.WriteLine($id+[char]9+'OK'+[char]9+$reply)",
  "} catch {",
  "$writer.WriteLine($id+[char]9+'ERR')",
  "exit 1",
  "}",
  "}",
].join('\n');

const unavailable = () => Error('Metadata unavailable.');
const localPath = file => typeof file === 'string' && /^[a-z]:[\\/]/i.test(file) && !file.slice(2).includes(':');
const executable = root => path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
const environment = root => ({SystemRoot:root,WINDIR:root,PATH:path.join(root,'System32')});

function createProbe({spawn: launch = spawn, deadline = 8000} = {}) {
  let child, exitListener, closed, closeProcess, closing = false, failed = false;
  let closeTask, sequence = 0, pending = [], buffer = '';
  const maxLine = 1024 * 1024;

  function rejectPending() {
    for (const item of pending.splice(0)) {
      clearTimeout(item.timer);
      item.reject(unavailable());
    }
  }
  function kill() {
    try { child?.kill(); } catch { /* The close event or bounded wait settles teardown. */ }
  }
  function fail() {
    if (failed) return;
    failed = true;
    rejectPending();
    kill();
  }
  function send() {
    if (failed || closing || !pending.length) return;
    const {id,directory,file,expires} = pending[0];
    if (performance.now() >= expires) return fail();
    try {
      child.stdin.write(id + '\t' + (directory ? 'D' : 'F') + '\t' +
        Buffer.from(file,'utf16le').toString('base64') + '\n', error => {
          if (error) fail();
        });
    } catch { fail(); }
  }
  function receive(chunk) {
    if (failed) return;
    // No text decoder is allowed to silently replace invalid protocol bytes.
    const bytes = Buffer.from(chunk);
    if (bytes.some(byte => byte > 127)) return fail();
    buffer += bytes.toString('ascii');
    if (buffer.length > maxLine) return fail();
    const end = buffer.indexOf('\n');
    if (end === -1) return;
    const line = buffer.slice(0,end).replace(/\r$/,'');
    buffer = buffer.slice(end+1);
    const item = pending[0];
    const match = /^([1-9][0-9]*)\tOK\t([A-Za-z0-9+/]+={0,2})$/.exec(line);
    if (!item || !match || match[1] !== String(item.id) || buffer.length || performance.now() >= item.expires) return fail();
    const decoded = Buffer.from(match[2],'base64');
    if (!decoded.length || decoded.length % 2 || decoded.toString('base64') !== match[2]) return fail();
    const result = decoded.toString('utf16le');
    if (item.directory ? result !== 'local' :
        !/^[OGDS]:./.test(result) || /[\x00-\x1f\x7f]/.test(result)) return fail();
    pending.shift();
    clearTimeout(item.timer);
    item.resolve(result);
    send();
  }
  function start() {
    const root = process.env.SystemRoot;
    child = launch(executable(root), ['-NoProfile','-NonInteractive','-Command',sessionScript], {
      windowsHide:true, env:environment(root), stdio:['pipe','pipe','pipe'],
    });
    closed = new Promise(resolve => { closeProcess = resolve; });
    exitListener = () => kill();
    process.once('exit',exitListener);
    child.on('error',fail);
    child.stdin.on('error',fail);
    child.stdout.on('error',fail);
    child.stderr.on('error',fail);
    child.stdout.on('data',receive);
    child.stderr.on('data',fail);
    child.on('exit',(code,signal) => {
      if (!closing || code !== 0 || signal) fail();
    });
    child.on('close',(code,signal) => {
      process.removeListener('exit',exitListener);
      if (!closing || pending.length || buffer.length || code !== 0 || signal) fail();
      closeProcess();
    });
  }
  function request(file,directory = false) {
    if (closing || failed) return Promise.reject(unavailable());
    if (!localPath(file) || pending.length >= 2) {
      fail();
      return Promise.reject(unavailable());
    }
    return new Promise((resolve,reject) => {
      const expires = performance.now() + deadline;
      const timer = setTimeout(fail,deadline);
      const item = {id:++sequence,file,directory,resolve,reject,timer,expires};
      pending.push(item);
      if (pending.length !== 1) return;
      try {
        if (!child) start();
        send();
      } catch { fail(); }
    });
  }
  async function waitForClose() {
    let timer;
    try {
      return await Promise.race([closed.then(() => true), new Promise(resolve => {
        timer = setTimeout(() => resolve(false),2000);
      })]);
    } finally { clearTimeout(timer); }
  }
  async function finish() {
    closing = true;
    if (pending.length) fail();
    if (child) {
      if (!failed) {
        try { child.stdin.end(); } catch { fail(); }
      }
      if (!await waitForClose()) {
        fail();
        if (!await waitForClose()) {
          child.stdin.destroy();
          child.stdout.destroy();
          child.stderr.destroy();
          child.unref();
        }
      }
    }
    if (failed) throw unavailable();
  }
  return {request,close: () => closeTask ??= finish()};
}

async function withVaultMetadata(fn) {
  if (process.platform !== 'win32') return fn();
  const probe = createProbe();
  let completed = false;
  try {
    const result = await scope.run(probe, fn, probe.close);
    completed = true;
    return result;
  } finally {
    try { await probe.close(); } catch (error) {
      if (completed) throw error;
    }
  }
}

async function windowsMetadata(file, directory = false) {
  if (process.platform !== 'win32' || !localPath(file)) throw Error('Unverified local path.');
  const probe = scope.getStore();
  if (probe) return probe.request(file,directory);
  const root = process.env.SystemRoot;
  const {stdout,stderr} = await run(executable(root), ['-NoProfile','-NonInteractive','-Command',oneShot(directory ? diskChecks : fileChecks)], {
    timeout:8000, windowsHide:true, maxBuffer:256*1024,
    env:{...environment(root),HEARTH_METADATA_PATH:file},
  });
  if (stderr || !stdout || (directory && stdout !== 'local')) throw Error('Metadata unavailable.');
  return stdout;
}
module.exports={windowsMetadata,withVaultMetadata,createProbe};
