import { afterEach, expect, test } from "vitest";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sessionModule from "../electron/session.cjs";

const profiles = [];
afterEach(async () => {
  for (const profile of profiles.splice(0)) await fs.rm(profile, { recursive: true, force: true });
});
async function setup() {
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), "hearth-protected-"));
  profiles.push(profile);
  const key = randomBytes(32);
  let fail = false;
  const protection = {
    seal(purpose, text) {
      if (fail) throw new Error("Simulated interruption before storage commit");
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      cipher.setAAD(Buffer.from(purpose));
      const encrypted = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return "H1:" + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
    },
    open(purpose, sealed) {
      const data = Buffer.from(sealed.slice(3), "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(purpose));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
    },
  };
  const session = sessionModule.createSession(profile, protection);
  return { profile, protection, session, interrupt() { fail = true; } };
}

test("protects metadata and replays encrypted checkpoint and delta frames after reopening", async () => {
  const { profile, protection, session } = await setup();
  const canary = "PRIVATE TEST CANARY";
  const text = (canary + "🙂").repeat(500);
  const first = { id: "test", revision: 1, text };
  const next = { ...first, revision: 2, text: text + "edited" };
  await session.sessionSave({ notes: [{ text: canary }] });
  await session.journal(first);
  await session.journal(next);
  const file = path.join(profile, "studio-journal/test.json");
  const journal = await fs.readFile(file, "utf8");
  expect(journal.split("\n")).toHaveLength(4);
  expect(journal).not.toContain(canary);
  for (const name of await fs.readdir(profile)) {
    if (name.startsWith("studio-session.sqlite")) {
      expect((await fs.readFile(path.join(profile, name))).includes(canary)).toBe(false);
    }
  }
  const restarted = sessionModule.createSession(profile, protection);
  expect(await restarted.journalLoad()).toEqual([next]);
  expect(await restarted.sessionLoad()).toEqual({ notes: [{ text: canary }] });
  await fs.writeFile(file, journal.split("\n").slice(0, -1).join("\n"));
  expect(await restarted.journalLoad(true)).toEqual({ drafts: [], skipped: ["test.json"] });
  await fs.writeFile(file, journal);
  await restarted.journalRemove("test", 1);
  expect(await restarted.journalLoad()).toEqual([next]);
});

test("preserves the old revision when protection fails before changing either store", async () => {
  const { session, interrupt } = await setup();
  const draft = { id: "test", revision: 1, text: "a".repeat(2000) };
  await session.sessionSave({ notes: [{ text: draft.text }] });
  await session.journal(draft);
  interrupt();
  await expect(session.journal({ ...draft, revision: 2, text: draft.text + "x" })).rejects.toThrow(/interruption/);
  await expect(session.sessionSave({ notes: [] })).rejects.toThrow(/interruption/);
  expect(await session.journalLoad()).toEqual([draft]);
  expect(await session.sessionLoad()).toEqual({ notes: [{ text: draft.text }] });
});

test("preserves unverifiable legacy storage on interrupted migration and migrates valid records on retry", async () => {
  const { profile, protection, session } = await setup();
  const legacy = sessionModule.createSession(profile);
  const draft = { id: "test", revision: 2, text: "LEGACY_CANARY_1639" };
  const databasePath = path.join(profile, "studio-session.sqlite");
  const file = path.join(profile, "studio-journal/test.json");
  await legacy.sessionSave({ notes: [{ text: draft.text }] });
  await legacy.journal(draft);
  const interrupted = sessionModule.createSession(profile, { ...protection, open() { throw new Error("Interrupted verification"); } });
  await expect(interrupted.sessionLoad()).rejects.toThrow(/Interrupted/);
  expect(await interrupted.journalLoad(true)).toEqual({ drafts: [], skipped: ["test.json"] });
  expect(await fs.readFile(file, "utf8")).toBe(JSON.stringify(draft));
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    expect(database.prepare("SELECT payload FROM workspace_session").get().payload).toContain(draft.text);
  } finally { database.close(); }
  expect(await session.sessionLoad()).toEqual({ notes: [{ text: draft.text }] });
  expect(await session.journalLoad()).toEqual([draft]);
  expect((await fs.readFile(databasePath)).includes(draft.text)).toBe(false);
  expect((await fs.readFile(file)).includes(draft.text)).toBe(false);
  await fs.appendFile(file, "\nH1:bad");
  expect(await session.journalLoad(true)).toEqual({ drafts: [], skipped: ["test.json"] });
  await expect(session.journalRemove("test", 2)).rejects.toThrow();
  expect(await fs.readFile(file, "utf8")).toMatch(/H1:bad$/);
});
