// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createFileTransactions, retargetDocument } from "../src/file-transactions";
import type { Doc, Native } from "../src/shell-types";

function setup() {
  const item: Doc = { id: "target", name: "draft.md", path: "/draft.md", token: "old", kind: "md", mode: "Write",
    text: "first", saved: "", encoding: "utf8", revision: 1, savedRevision: 0, status: "Unsaved", undo: [], redo: [] };
  const native = {
    pickSave: vi.fn<Native["pickSave"]>(),
    save: vi.fn<Native["save"]>(async input => ({ ...input, token: "new", encoding: "utf8" })),
  };
  const options = {
    docs: () => [item], native, saving: new Set<string>(), retarget: retargetDocument,
    clearRecovery: vi.fn(async (_id: string, _revision: number) => {}),
    enqueueRecovery: vi.fn(), persist: vi.fn(), refreshAfterSave: vi.fn(), notice: vi.fn(), report: vi.fn(), onIssue: vi.fn(),
  };
  return { item, native, options, save: createFileTransactions(options) };
}

it("acknowledges the written snapshot and queues newer edits", async () => {
  const { save, item, native, options } = setup();
  let unblock!: () => void;
  native.save.mockImplementationOnce(async input => {
    await new Promise<void>(resolve => { unblock = resolve; });
    return { ...input, token: "new", encoding: "utf8" };
  });
  const first = save(item.id);
  await vi.waitFor(() => expect(native.save).toHaveBeenCalledTimes(1));
  item.text = "second";
  item.revision = 2;
  unblock();
  await expect(first).resolves.toBe(true);
  expect(item).toMatchObject({ savedRevision: 1, saved: "first", text: "second", status: "Unsaved" });
  expect(options.clearRecovery).toHaveBeenCalledWith(item.id, 1);
  expect(options.enqueueRecovery).toHaveBeenCalledWith(item);
  await expect(save(item.id)).resolves.toBe(true);
  expect(native.save.mock.calls[1][0]).toMatchObject({ revision: 2, token: "new", text: "second" });
});

it("preserves the document on Save a Copy and retargets on Save As", async () => {
  const { save, item, native, options } = setup();
  native.pickSave.mockResolvedValueOnce("/copy.md").mockResolvedValueOnce("/renamed.txt");
  await expect(save(item.id, "save-copy")).resolves.toBe(true);
  expect(native.save.mock.calls[0][0]).toMatchObject({ copy: true, path: "/copy.md", sourcePath: "/draft.md" });
  expect(item).toMatchObject({ path: "/draft.md", savedRevision: 0, status: "Unsaved" });
  expect(options.persist).not.toHaveBeenCalled();
  await expect(save(item.id, "save-as")).resolves.toBe(true);
  expect(item).toMatchObject({ path: "/renamed.txt", name: "renamed.txt", kind: "txt", mode: "Source", savedRevision: 1 });
});

it("preserves the saved state on cancellation and identifies a conflict", async () => {
  const { save, item, native, options } = setup();
  native.pickSave.mockResolvedValue(null);
  await expect(save(item.id, "save-as")).resolves.toBe(false);
  expect(native.save).not.toHaveBeenCalled();
  native.save.mockRejectedValueOnce(new Error("CANCELLED: overwrite"));
  await expect(save(item.id)).resolves.toBe(false);
  expect(item.status).toBe("Unsaved");
  expect(options.notice).toHaveBeenCalledWith("Save cancelled");
  native.save.mockRejectedValueOnce(new Error("CONFLICT: changed on disk"));
  await expect(save(item.id)).resolves.toBe(false);
  expect(item).toMatchObject({ token: "old", savedRevision: 0, status: "Conflict" });
  expect(options.onIssue).toHaveBeenCalledWith(item.id, "conflict");
  expect(options.saving.size).toBe(0);
  expect(options.clearRecovery).not.toHaveBeenCalled();
});
