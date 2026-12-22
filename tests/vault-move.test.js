import { afterEach, expect, test } from "vitest";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs/promises";
import os from "node:os";
import mover from "../electron/vault-move.cjs";
import files from "../electron/files.cjs";

const roots = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { force: true, recursive: true });
});
async function fixture(count = 2) {
  const directory = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "hearth-move-")));
  roots.push(directory);
  const root = path.join(directory, "Vault");
  await fs.mkdir(root);
  const key = randomBytes(32);
  const protection = {
    seal(purpose, input) {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(purpose));
      const bytes = Buffer.concat([cipher.update(input, "utf8"), cipher.final()]);
      return "H1:" + Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64");
    },
    open(purpose, input) {
      const bytes = Buffer.from(input.slice(3), "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0,12));
      cipher.setAAD(Buffer.from(purpose));
      cipher.setAuthTag(bytes.subarray(12,28));
      return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()]).toString("utf8");
    },
  };
  const original = path.join(root, "Source.md");
  const destination = path.join(root, "Renamed.md");
  await fs.writeFile(original, Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),Buffer.from("# SOURCE_CANARY\r\n[[Source#Heading|Self]]\n")]));
  const source = await files.read(original);
  const repairs = [{snapshot:source,text:source.text.replace("[[Source", "[[Renamed")}];
  for (let i = 0; i < count; i++) {
    const file = path.join(root, "Dependent-" + i + ".md");
    await fs.writeFile(file,"[[Source#Heading|Alias]]\r\nKeep this\n");
    repairs.push({snapshot:await files.read(file),text:"[[Renamed#Heading|Alias]]\r\nKeep this\n"});
  }
  return { root, directory, protection, source, destination, repairs, key:key.toString('base64') };
}

async function assertComplete(fixture, abandonedEmpty = false) {
  const {source,destination,repairs,root} = fixture;
  await expect(fs.stat(source.path)).rejects.toMatchObject({ code:"ENOENT" });
  expect(await fs.readFile(destination)).toEqual(files.encode(repairs[0].text,source.encoding));
  for (const {snapshot,text} of repairs.slice(1)) {
    expect(await fs.readFile(snapshot.path)).toEqual(files.encode(text,snapshot.encoding));
  }
  const leftovers = (await fs.readdir(root)).filter(name => name.startsWith(".hearth-vault-move-"));
  if (abandonedEmpty) {
    expect(leftovers).toHaveLength(1);
    expect((await fs.stat(path.join(root,leftovers[0]))).size).toBe(0);
  } else expect(leftovers).toEqual([]);
}

// macOS local SSD proof. Other systems need their own metadata/volume qualification.
test.skipIf(process.platform !== "darwin")("recovers reviewed moves at each durable boundary", async () => {
  for (const [phase, at] of [
    ["prepared",0],["staged",0],["staged",1],["staged",2],["linked",0],
    ["written",0],["written",1],["written",2],["before-remove",3],["removed",3],
  ]) {
    const data = await fixture();
    const pending = mover.createVaultMover({
      ...data, interrupt(step,index) { if (step === phase && index === at) throw Error("Fixture interruption"); },
    });
    await expect(pending.move(data)).rejects.toThrow("Fixture interruption");
    expect(await pending.pending(data.root)).toBe(true);
    const sealed = await fs.readFile(path.join(data.directory,"vault-move-v1.sealed"),"utf8");
    expect(sealed).not.toContain("SOURCE_CANARY");
    expect(sealed).not.toContain(data.root);
    const restarted = mover.createVaultMover(data);
    await expect(restarted.recover(data.root)).resolves.toMatchObject({ destination:data.destination });
    expect(await restarted.pending(data.root)).toBe(false);
    await assertComplete(data);
  }
}, 30000);

test.skipIf(process.platform !== "darwin")("rejects stale reviewed inputs and preserves external edits on recovery", async () => {
  const data = await fixture();
  const external = data.repairs.at(-1).snapshot.path;
  const archive = path.join(data.directory,"vault-move-v1.sealed");
  const pending = mover.createVaultMover({ ...data, interrupt(step) { if (step === "prepared") throw Error("Fixture interruption"); } });
  await fs.writeFile(external,"External preflight edit");
  await expect(pending.move(data)).rejects.toThrow("VAULT_MOVE_CONFLICT");
  expect(await pending.pending(data.root)).toBe(false);
  await fs.writeFile(external,data.repairs.at(-1).snapshot.text);
  data.repairs.at(-1).snapshot = await files.read(external);
  await expect(pending.move(data)).rejects.toThrow("Fixture interruption");
  await fs.writeFile(external,"External recovery edit");
  const before = await fs.readFile(archive);
  await expect(mover.createVaultMover(data).recover(data.root)).rejects.toThrow("VAULT_MOVE_CONFLICT");
  expect(await fs.readFile(archive)).toEqual(before);
  expect(await fs.readFile(external,"utf8")).toBe("External recovery edit");
  await expect(fs.stat(data.destination)).rejects.toMatchObject({ code:"ENOENT" });
});

test.skipIf(process.platform !== "darwin")("recovers the complete 26-note set after a mid-commit interruption", async () => {
  const data = await fixture(25);
  const pending = mover.createVaultMover({
    ...data, interrupt(step,index) { if (step === "written" && index === 13) throw Error("Fixture interruption"); },
  });
  await expect(pending.move(data)).rejects.toThrow("Fixture interruption");
  const paths = await pending.blockedPaths();
  expect(new Set(paths)).toEqual(new Set([data.source.path,data.destination,...data.repairs.map(item => item.snapshot.path)]));
  await mover.createVaultMover(data).recover(data.root);
  expect(await pending.blockedPaths()).toEqual([]);
  await assertComplete(data);
}, 30000);

async function killAt(phase,at,notes=25) {
  const data=await fixture(notes)
  const {spawn}=await import('node:child_process')
  const {once}=await import('node:events')
  const {protection,...plan}=data
  // Use a disposable fixture key over child IPC only.
  const child=spawn(process.execPath,['-e',`
    const mover=require('./electron/vault-move.cjs')
    process.once('message',async data=>{
      const {createCipheriv,createDecipheriv}=require('node:crypto')
      const key=Buffer.from(data.key,'base64')
      const protection={
        seal(purpose,text){
          const iv=require('node:crypto').randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv)
          c.setAAD(Buffer.from(purpose))
          const out=Buffer.concat([c.update(text,'utf8'),c.final()])
          return 'H1:'+Buffer.concat([iv,c.getAuthTag(),out]).toString('base64')
        },
        open(purpose,s){
          const bytes=Buffer.from(s.slice(3),'base64'), c=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
          c.setAAD(Buffer.from(purpose)); c.setAuthTag(bytes.subarray(12,28))
          return Buffer.concat([c.update(bytes.subarray(28)),c.final()]).toString()
        }
      }
      await mover.createVaultMover({...data,protection,interrupt(step,index){
        if(step===data.phase&&index===data.at)process.kill(process.pid,'SIGKILL')
      }}).move(data)
      process.exit(2)
    })
  `],{stdio:['ignore','ignore','inherit','ipc']})
  const stopped=once(child,'exit')
  child.send({...plan,phase,at})
  expect(await stopped).toEqual([null,'SIGKILL'])
  const restarted=mover.createVaultMover(data)
  expect((await restarted.blockedPaths()).length).toBe(notes+2)
  await restarted.recover(data.root)
  await assertComplete(data,phase === 'temp-open')
}

test.skipIf(process.platform!=='darwin')('SIGKILL during a 26-note move recovers the acknowledged plan in a fresh process',async()=>{
  await killAt('written',12);
},20000);

test.skipIf(process.platform!=="darwin" || process.env.HEARTH_T07_FULL!=="1")("T07 SIGKILL matrix covers every staged, displaced and committed path",async()=>{
  const trials = [["prepared",0],["linked",0],["temp-synced",0],["temp-synced",25],
    ["before-remove",26],["displaced",26],["removed",26],["before-cleanup",26]];
  for (let index=0; index<26; index++) {
    for (const phase of ["temp-open","temp-identity","staged","written"]) trials.push([phase,index]);
    if (index > 0) trials.push(["displaced",index],["cleaned",index]);
  }
  trials.push(["cleaned",26]);
  let cursor = 0;
  const started = Date.now();
  await Promise.all(Array.from({length:6},async()=>{
    while (cursor < trials.length) {
      const [phase,at] = trials[cursor++];
      try { await killAt(phase,at); }
      catch (error) { throw Error("T07 " + phase + " " + at,{cause:error}); }
    }
  }));
  console.log("T07: " + trials.length + " SIGKILL/reopen trials, 26 notes each, " + (Date.now()-started) + " ms.");
},900000);

test.skipIf(process.platform !== "darwin")("preserves edits raced into displacement and exports every conflict version",async()=>{
  const data = await fixture();
  const edit = data.repairs[1].snapshot.path;
  const service = mover.createVaultMover({...data, async interrupt(step,index) {
    if (step === "before-displace" && index === 1) await fs.writeFile(edit,"Outside editor won the race");
  }});
  await expect(service.move(data)).rejects.toThrow("VAULT_MOVE_CONFLICT");
  await expect(service.recover(data.root)).rejects.toThrow("VAULT_MOVE_CONFLICT");
  const exported = await fs.mkdtemp(path.join(os.tmpdir(),"hearth-move-export-"));
  roots.push(exported);
  const canonical = await fs.realpath(exported);
  await expect(service.exportConflict(data.root,canonical)).resolves.toMatchObject({files:expect.any(Number)});
  expect(await fs.readFile(path.join(exported,"002-displaced.md"),"utf8")).toBe("Outside editor won the race");
  expect(await fs.readFile(path.join(exported,"002-proposed.md"),"utf8")).toBe(data.repairs[1].text);
  expect(await fs.readFile(path.join(exported,"002-reviewed.md"),"utf8")).toBe(data.repairs[1].snapshot.text);
  expect(await service.pending(data.root)).toBe(true);
  await expect(service.exportConflict(data.root,canonical)).rejects.toThrow(/empty folder/);
});

test.skipIf(process.platform !== "darwin")("exports protected originals when a live directory cannot be resolved",async()=>{
  const data = await fixture();
  const nested = path.join(data.root,"subfolder");
  await fs.mkdir(nested);
  const old = data.repairs[1].snapshot.path;
  const renamed = path.join(nested,path.basename(old));
  await fs.rename(old,renamed);
  data.repairs[1].snapshot = await files.read(renamed);
  const service = mover.createVaultMover({...data, interrupt(step) {
    if (step === "prepared") throw Error("Fixture interruption");
  }});
  await expect(service.move(data)).rejects.toThrow("Fixture interruption");
  await fs.rename(nested,path.join(data.root,"Moved separately"));
  const exported = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"hearth-move-export-")));
  roots.push(exported);
  await service.exportConflict(data.root,exported);
  const manifest = JSON.parse(await fs.readFile(path.join(exported,"recovery.json"),"utf8"));
  const entry = manifest.entries.find(row=>row.path.startsWith("subfolder/"));
  expect(entry.unavailable).toEqual(["current","displaced","staged"]);
  expect(entry.versions.map(version=>version.kind)).toEqual(["reviewed","proposed"]);
  expect(await service.pending(data.root)).toBe(true);
});
