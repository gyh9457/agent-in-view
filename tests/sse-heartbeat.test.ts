import { expect, test, vi } from "vitest";
import { openConversationDatabase } from "@/lib/conversations/connection";
import { RunService } from "@/lib/conversations/run-service";
import { createStore } from "@/lib/conversations/store";

const failHeartbeatWrite = vi.hoisted(() => vi.fn(() => {
  throw new TypeError("The stream controller is already closed");
}));

vi.mock("ai", async (importOriginal) => {
  const ai = await importOriginal<typeof import("ai")>();
  return {
    ...ai,
    createUIMessageStream: (options: Parameters<typeof ai.createUIMessageStream>[0]) => ai.createUIMessageStream({
      ...options,
      execute: ({ writer }) => options.execute({
        writer: {
          ...writer,
          write(chunk) {
            if (chunk.type === "data-heartbeat") failHeartbeatWrite();
            writer.write(chunk);
          },
        },
      }),
    }),
  };
});

test("disconnects and clears the interval when writing an idle SSE heartbeat throws", async () => {
  vi.stubEnv("AGENT_IN_VIEW_SSE_HEARTBEAT_MS", "10");
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const database = openConversationDatabase(":memory:");
  const store = createStore(database);
  const service = new RunService(store);
  const { conversation, run } = store.create("idle model");
  const model = Promise.withResolvers<never>();
  const request = new AbortController();
  service.launch(run, model.promise);

  try {
    const response = service.stream(conversation.id, run.id, store.getRun(run.id).lastSeq, request.signal);
    expect(vi.getTimerCount()).toBe(1);
    expect(() => vi.advanceTimersByTime(10)).not.toThrow();
    expect(failHeartbeatWrite).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect(await response.text()).toBe("data: [DONE]\n\n");
    expect(store.getRun(run.id).status).toBe("running");
  } finally {
    request.abort();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    model.reject(new Error("End the idle model fixture"));
    await vi.waitFor(() => expect(store.getRun(run.id).status).toBe("failed"));
    database.close();
  }
});
