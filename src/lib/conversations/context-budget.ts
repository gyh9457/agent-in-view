import { isToolUIPart, type FilePart, type TextPart, type UIMessage } from "ai";
import { isAttachmentPart, type AttachmentPart, type ContextUsage } from "./contracts";

const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
const truncation = " […]";
export const attachmentTextTokenLimit = 4_000;
export const imageAttachmentTokens = 1_000;

export function estimateTokens(text: string) {
  const wide = text.match(cjk)?.length ?? 0;
  return wide + Math.ceil((text.replace(cjk, "").length) / 4);
}

export function contextBudget(windowOverride?: number) {
  const window = Number(process.env.OPENAI_CONTEXT_WINDOW);
  const threshold = Number(process.env.OPENAI_COMPACTION_THRESHOLD);
  return {
    contextWindow: windowOverride ?? (Number.isSafeInteger(window) && window > 0 ? window : 128_000),
    threshold: threshold > 0 && threshold <= 1 ? threshold : 0.8,
  };
}

export function modelInputBudget({ contextWindow, threshold }: ReturnType<typeof contextBudget>) {
  return Math.floor(contextWindow * Math.max(0.9, threshold));
}

export function textPrefix(text: string, budget: number, count = estimateTokens) {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (count(text.slice(0, middle)) <= budget) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low).replace(/[\uD800-\uDBFF]$/, "");
}

export function clipText(text: string, budget: number) {
  if (estimateTokens(text) <= budget) return text;
  const markerTokens = estimateTokens(truncation);
  if (budget < markerTokens) return "";
  return textPrefix(text, budget - markerTokens) + truncation;
}

export function modelHistory(messages: UIMessage[], contextWindow: number) {
  const toolBudget = Math.max(1, Math.min(4_000, Math.floor(contextWindow * 0.1)));
  return messages.map((message) => ({
    ...message,
    parts: message.parts.flatMap<UIMessage["parts"][number]>((part) => {
      if (isToolUIPart(part)) {
        if (part.state === "output-error") return [{ ...part, errorText: clipText(part.errorText, toolBudget) }];
        if (part.state === "output-denied") return [part];
        if (part.state !== "output-available") return [];
        const output = typeof part.output === "string" ? part.output : JSON.stringify(part.output) ?? "";
        return [estimateTokens(output) > toolBudget ? { ...part, output: clipText(output, toolBudget) } : part];
      }
      return part.type.startsWith("data-") && !isAttachmentPart(part) ? [] : [part];
    }),
  })).filter((message) => message.parts.length > 0);
}

type AttachmentInputs = ReadonlyMap<AttachmentPart, TextPart | FilePart>;

function messageTokens(message: UIMessage, attachments?: AttachmentInputs) {
  return 4 + message.parts.reduce((sum, part) => {
    if (isAttachmentPart(part)) {
      const expanded = attachments?.get(part);
      if (expanded?.type === "text") return sum + estimateTokens(expanded.text);
      return sum + (part.data.kind === "image" ? imageAttachmentTokens : 0);
    }
    return sum + estimateTokens(part.type === "text" || part.type === "reasoning" ? part.text : JSON.stringify(part));
  }, 0);
}

export function estimatedInput(system: string, history: UIMessage[], attachments?: AttachmentInputs) {
  return estimateTokens(system) + history.reduce((sum, message) => sum + messageTokens(message, attachments), 0);
}

export type InputTokenCalibration = { inputTokens: number; estimatedInputTokens: number };

export function contextUsage(system: string, history: UIMessage[],
  calibration: { inputTokens: number | null; estimatedInputTokens: number | null } | undefined,
  attachments?: AttachmentInputs,
  budget = contextBudget(),
): ContextUsage {
  const estimated = estimatedInput(system, history, attachments);
  const actual = calibration?.inputTokens;
  const reference = calibration?.estimatedInputTokens;
  const calibrated = actual != null && reference != null;
  return {
    ...budget,
    inputTokens: calibrated ? Math.max(estimateTokens(system), actual + estimated - reference) : estimated,
    calibrated,
  };
}

// A tool call and its result are encoded in the same persisted assistant part.
// Split only between messages and always include the latest user message.
export function tailStart(history: UIMessage[], budget: number, attachments?: AttachmentInputs) {
  const lastUser = history.findLastIndex(({ role }) => role === "user");
  let start = history.length;
  while (start > 0) {
    const cost = messageTokens(history[start - 1], attachments);
    if (cost > budget && (lastUser === -1 || start - 1 < lastUser)) break;
    budget -= cost;
    start--;
  }
  return start;
}

export function fitHistory(history: UIMessage[], budget: number, attachments: AttachmentInputs) {
  const tail = history.slice(tailStart(history, budget, attachments));
  if (estimatedInput("", tail) <= budget) return tail;
  // A retry may have a large partial assistant reply after the triggering user.
  const user = tail.find(({ role }) => role === "user");
  if (!user) return [];
  const images = user.parts.filter((part) => isAttachmentPart(part) && part.data.kind === "image").length;
  let remaining = Math.max(0, budget - 4 - images * imageAttachmentTokens);
  const parts = user.parts.map((part) => {
    if (part.type !== "text") return part;
    const text = clipText(part.text, remaining);
    remaining -= estimateTokens(text);
    return { ...part, text };
  });
  return [{ ...user, parts }];
}
