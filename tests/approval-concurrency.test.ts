import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { expect, test } from "vitest";
import { createStore } from "@/lib/conversations/store";
import { openConversationDatabase } from "@/lib/conversations/connection";

const workerSource = `
  const { parentPort, workerData } = require("node:worker_threads");
  require("node:module").registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith(workerData.root) && specifier.startsWith(".") && !specifier.endsWith(".ts")) {
        return next(specifier + ".ts", context);
      }
      return next(specifier, context);
    }
  });
  (async () => {
    const { createStore } = await import(workerData.root + "store.ts");
    const { openConversationDatabase } = await import(workerData.root + "connection.ts");
    const database = openConversationDatabase(workerData.filename);
    parentPort.postMessage("ready");
    const barrier = new Int32Array(workerData.barrier);
    Atomics.wait(barrier, 0, 0, 4000);
    try {
      const { conversationId, approvalId, input } = workerData;
      parentPort.postMessage(createStore(database).decide(conversationId, approvalId, input));
    } finally {
      database.close();
    }
  })().catch((error) => { throw error; });
`;

test("two concurrent SQLite writers share one publish outcome", async () => {
  const directory = mkdtempSync(join(tmpdir(), "agent-in-view-approval-"));
  const filename = join(directory, "workbench.db");
  const database = openConversationDatabase(filename);
  const workers: Worker[] = [];
  try {
    const store = createStore(database);
    const { conversation, run } = store.create("准备发布");
    const version = store.createArtifact(conversation.id, { title: "计划", kind: "markdown", content: "审阅内容" });
    const approval = store.requestPublish(run, version.artifactId);
    const barrier = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
    const ready: Promise<void>[] = [];
    const results = ["click-a", "click-b"].map((idempotencyKey) => {
      const worker = new Worker(workerSource, { eval: true, execArgv: ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON"], workerData: {
        root: new URL("../src/lib/conversations/", import.meta.url).href,
        filename, barrier, conversationId: conversation.id, approvalId: approval.id,
        input: { decision: "approve", idempotencyKey, version: 1, contentHash: version.contentHash },
      } });
      workers.push(worker);
      let markReady!: () => void;
      let failReady!: (error: Error) => void;
      ready.push(new Promise<void>((resolve, reject) => { markReady = resolve; failReady = reject; }));
      return new Promise<{ libraryItemId: string }>((resolve, reject) => {
        worker.on("message", (message) => { if (message === "ready") markReady(); else resolve(message); });
        worker.once("error", (error) => { failReady(error); reject(error); });
      });
    });
    const completion = Promise.all(results);
    const [first, second] = await Promise.all([
      completion,
      Promise.all(ready).then(() => {
        const lock = new Int32Array(barrier);
        Atomics.store(lock, 0, 1);
        Atomics.notify(lock, 0);
      }),
    ]).then(([values]) => values);
    expect(first.libraryItemId).toBe(second.libraryItemId);
    expect(store.listLibrary("审阅内容")).toMatchObject([{ id: first.libraryItemId, approvalId: approval.id }]);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
