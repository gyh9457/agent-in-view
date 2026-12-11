import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { shouldShowAssistantWaiting } from "@/components/conversations/ttft-state";

function assistant(...parts: UIMessage["parts"]): UIMessage {
  return { id: "assistant", role: "assistant", parts };
}

describe("assistant waiting placeholder", () => {
  it.each(["ready", "error"] as const)("hides in %s without a retry", (status) => {
    expect(shouldShowAssistantWaiting(status, false)).toBe(false);
  });

  it("shows after submission", () => {
    expect(shouldShowAssistantWaiting("submitted", false)).toBe(true);
  });

  it.each([
    ["missing assistant message", undefined],
    ["a user message", { id: "user", role: "user", parts: [{ type: "text", text: "Hello" }] }],
    ["empty parts", assistant()],
    ["whitespace text", assistant({ type: "text", text: " \n\t" })],
    ["empty finished reasoning", assistant({ type: "reasoning", text: "", state: "done" })],
    ["metadata", assistant({ type: "step-start" }, { type: "data-trace", data: {} })],
  ] satisfies [string, UIMessage | undefined][])("keeps waiting with %s", (_, message) => {
    expect(shouldShowAssistantWaiting("streaming", false, message)).toBe(true);
  });

  it.each([
    ["nonblank text", { type: "text", text: " Hello " }],
    ["streaming reasoning", { type: "reasoning", text: "", state: "streaming" }],
    ["finished reasoning", { type: "reasoning", text: "Thinking", state: "done" }],
    ["a static tool call", { type: "tool-search", toolCallId: "call", state: "input-streaming", input: undefined }],
    ["a dynamic tool call", { type: "dynamic-tool", toolName: "search", toolCallId: "call", state: "input-streaming", input: undefined }],
  ] satisfies [string, UIMessage["parts"][number]][])("clears on %s", (_, part) => {
    const message = assistant({ type: "text", text: " " }, part);
    expect(shouldShowAssistantWaiting("streaming", false, message)).toBe(false);
    expect(shouldShowAssistantWaiting("streaming", true, message)).toBe(false);
  });

  it("waits for a retry and stays cleared after its response arrives", () => {
    expect(shouldShowAssistantWaiting("ready", true)).toBe(true);
    expect(shouldShowAssistantWaiting("error", true)).toBe(true);
    expect(shouldShowAssistantWaiting("ready", true, assistant({ type: "text", text: "Done" }))).toBe(false);
  });
});
