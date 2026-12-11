import { isToolUIPart, type ReasoningUIPart, type UIMessage } from "ai";

export function formatReasoningDuration(milliseconds: number): string {
  return `${Math.floor(milliseconds / 1000)}s`;
}

export function isReasoningVisible(part: ReasoningUIPart): boolean {
  return part.state === "streaming" || part.text.trim() !== "";
}

export function isVisibleReasoningOutput(part: UIMessage["parts"][number]): boolean {
  return part.type === "text" ? part.text.trim() !== "" : isToolUIPart(part);
}

export function isReasoningOpen(streaming: boolean, hasLaterOutput: boolean, manualOpen?: boolean): boolean {
  return manualOpen ?? (streaming && !hasLaterOutput);
}
