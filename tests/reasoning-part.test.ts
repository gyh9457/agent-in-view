import { expect, test } from "vitest";
import type { UIMessage } from "ai";
import {
  formatReasoningDuration,
  isReasoningOpen,
  isReasoningVisible,
  isVisibleReasoningOutput,
} from "@/components/conversations/reasoning-presentation";

test.each([
  [0, "0s"],
  [999, "0s"],
  [1_000, "1s"],
  [2_750, "2s"],
])("formats %i milliseconds as %s", (milliseconds, expected) => {
  expect(formatReasoningDuration(milliseconds)).toBe(expected);
});

test("keeps empty reasoning visible only while streaming", () => {
  expect(isReasoningVisible({ type: "reasoning", state: "streaming", text: "" })).toBe(true);
  expect(isReasoningVisible({ type: "reasoning", state: "done", text: " \n " })).toBe(false);
  expect(isReasoningVisible({ type: "reasoning", text: "" })).toBe(false);
  expect(isReasoningVisible({ type: "reasoning", text: "历史思考" })).toBe(true);
});

test("only visible text and tool parts count as output for folding", () => {
  const parts: UIMessage["parts"] = [
    { type: "text", text: " \n " },
    { type: "step-start" },
    { type: "reasoning", text: "稍后继续思考" },
    { type: "data-example", data: "元数据" },
    { type: "text", text: "答复" },
    { type: "tool-createArtifact", toolCallId: "first", state: "input-streaming", input: undefined },
    { type: "dynamic-tool", toolName: "lookup", toolCallId: "second", state: "input-available", input: {} },
  ];
  expect(parts.map(isVisibleReasoningOutput)).toEqual([false, false, false, false, true, true, true]);
});

test("opens during streaming until output or completion, with manual choices taking priority", () => {
  expect(isReasoningOpen(true, false)).toBe(true);
  expect(isReasoningOpen(true, true)).toBe(false);
  expect(isReasoningOpen(false, false)).toBe(false);
  expect(isReasoningOpen(true, false, false)).toBe(false);
  expect(isReasoningOpen(true, true, true)).toBe(true);
  expect(isReasoningOpen(false, true, true)).toBe(true);
});
