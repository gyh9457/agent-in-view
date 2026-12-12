import { describe, expect, it } from "vitest";
import {
  canQueueMessage,
  pauseReasonForRunStatus,
  queuedMessagePreview,
  shouldAutoSendQueued,
  type QueueDrainState,
} from "../src/components/conversations/message-queue";
import { useWorkbench } from "../src/components/conversations/ui-state";

function readyDrainState(overrides: Partial<QueueDrainState> = {}): QueueDrainState {
  return {
    queueLength: 1,
    pauseReason: null,
    status: "ready",
    isRetrying: false,
    isStopping: false,
    recovering: false,
    modelBlocked: false,
    hasActiveRun: false,
    hasPendingToolApproval: false,
    hasError: false,
    isSending: false,
    isSyncing: false,
    ...overrides,
  };
}

describe("message queue rules", () => {
  it("allows queuing only when a run is active and submission is ready", () => {
    expect(canQueueMessage({ runActive: true, recovering: false, modelBlocked: false, canSubmit: true })).toBe(true);
    expect(canQueueMessage({ runActive: false, recovering: false, modelBlocked: false, canSubmit: true })).toBe(false);
    expect(canQueueMessage({ runActive: true, recovering: true, modelBlocked: false, canSubmit: true })).toBe(false);
    expect(canQueueMessage({ runActive: true, recovering: false, modelBlocked: true, canSubmit: true })).toBe(false);
    expect(canQueueMessage({ runActive: true, recovering: false, modelBlocked: false, canSubmit: false })).toBe(false);
  });

  it("auto-sends only when idle, unpaused, and unblocked", () => {
    expect(shouldAutoSendQueued(readyDrainState())).toBe(true);
    expect(shouldAutoSendQueued(readyDrainState({ queueLength: 0 }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ pauseReason: "stopped" }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ pauseReason: "failed" }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ status: "streaming" }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ status: "submitted" }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ isRetrying: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ isStopping: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ recovering: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ modelBlocked: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ hasActiveRun: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ hasPendingToolApproval: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ hasError: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ isSending: true }))).toBe(false);
    expect(shouldAutoSendQueued(readyDrainState({ isSyncing: true }))).toBe(false);
  });

  it("maps terminal run statuses to pause reasons", () => {
    expect(pauseReasonForRunStatus("stopped")).toBe("stopped");
    expect(pauseReasonForRunStatus("failed")).toBe("failed");
    expect(pauseReasonForRunStatus("completed")).toBeNull();
    expect(pauseReasonForRunStatus("running")).toBeNull();
    expect(pauseReasonForRunStatus(undefined)).toBeNull();
  });

  it("formats text and attachment previews", () => {
    expect(queuedMessagePreview({ id: "1", text: "  第一行\n  第二行  ", attachments: [] })).toBe("第一行 第二行");
    expect(queuedMessagePreview({
      id: "2",
      text: "",
      attachments: [{
        id: "att-1", filename: "notes.md", mediaType: "text/markdown", sizeBytes: 120, kind: "text", url: "/api/attachments/att-1",
      }],
    })).toBe("附件：notes.md");
    expect(queuedMessagePreview({
      id: "3",
      text: "   ",
      attachments: [
        { id: "att-1", filename: "a.md", mediaType: "text/markdown", sizeBytes: 10, kind: "text", url: "/api/attachments/att-1" },
        { id: "att-2", filename: "b.png", mediaType: "image/png", sizeBytes: 20, kind: "image", url: "/api/attachments/att-2" },
      ],
    })).toBe("2 个附件");
  });

  it("manages per-conversation queue entries in workbench state", () => {
    const store = useWorkbench.getState();
    store.clearQueuedMessages("conv-1");
    store.enqueueMessage("conv-1", { id: "q1", text: "first", attachments: [] });
    store.enqueueMessage("conv-1", { id: "q2", text: "second", attachments: [] });
    expect(useWorkbench.getState().queuedMessages["conv-1"]?.map(({ id }) => id)).toEqual(["q1", "q2"]);

    store.removeQueuedMessage("conv-1", "q1");
    expect(useWorkbench.getState().queuedMessages["conv-1"]?.map(({ id }) => id)).toEqual(["q2"]);

    store.forget("conv-1", []);
    expect(useWorkbench.getState().queuedMessages["conv-1"]).toBeUndefined();
  });
});
