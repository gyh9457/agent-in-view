import { isToolUIPart, type ChatStatus, type UIMessage } from "ai";

export function shouldShowAssistantWaiting(status: ChatStatus, retryPending: boolean, currentMessage?: UIMessage) {
  if (status === "submitted") return true;
  if (status !== "streaming" && !retryPending) return false;

  const hasVisiblePart = currentMessage?.role === "assistant" && currentMessage.parts.some((part) => {
    if (part.type === "text") return Boolean(part.text.trim());
    if (part.type === "reasoning") return part.state === "streaming" || Boolean(part.text.trim());
    return isToolUIPart(part);
  });
  return !hasVisiblePart;
}
