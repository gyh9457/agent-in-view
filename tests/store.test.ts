import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { TaskStore } from "@/lib/db/task-store";

test("confirming the reviewed draft twice returns the same library document", () => {
  const store = new TaskStore(":memory:");
  try {
    const task = store.createTask("happy-path");
    const { runId } = store.start(task.id, { id: "prompt", text: "Summarize this week" });
    const ready = store.finishDraft(task.id, runId, { title: "Weekly feedback", markdown: "[FB-001]" });
    const version = ready.drafts[0];
    const request = { decision: "approve" as const, draftVersion: version.version, contentHash: version.contentHash, idempotencyKey: "confirm" };

    const first = store.decide(task.id, ready.approval!.id, request);
    const retry = store.decide(task.id, ready.approval!.id, request);

    expect(retry.document).toEqual(first.document);
    expect(store.listLibrary()).toEqual([expect.objectContaining({ title: "Weekly feedback", markdown: "[FB-001]" })]);
  } finally {
    store.close();
  }
});

test("rolls back the approval if the library document cannot be written", () => {
  const directory = mkdtempSync(join(tmpdir(), "agent-in-view-store-"));
  const filename = join(directory, "atomicity.db");
  const store = new TaskStore(filename);
  const fault = new Database(filename);
  try {
    const task = store.createTask("happy-path");
    const { runId } = store.start(task.id, { id: "prompt", text: "Summarize this week" });
    const ready = store.finishDraft(task.id, runId, { title: "Weekly feedback", markdown: "[FB-001]" });
    const version = ready.drafts[0];
    const input = {
      decision: "approve" as const, draftVersion: version.version,
      contentHash: version.contentHash, idempotencyKey: "confirm",
    };
    const approvalId = ready.approval!.id;
    fault.exec(`
      CREATE TRIGGER fail_library_write BEFORE INSERT ON library_documents
      BEGIN SELECT RAISE(ABORT, 'Fixture forced a library write failure'); END;
    `);

    expect(() => store.decide(task.id, approvalId, input)).toThrow("Fixture forced a library write failure");
    expect(store.get(task.id).snapshot).toMatchObject({ status: "awaiting_approval", approval: { status: "pending" } });
    expect(store.listLibrary()).toEqual([]);

    fault.exec("DROP TRIGGER fail_library_write");
    expect(store.decide(task.id, approvalId, input).document?.title).toBe("Weekly feedback");
    expect(store.listLibrary()).toHaveLength(1);
  } finally {
    fault.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
