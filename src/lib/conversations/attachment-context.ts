import type { FilePart, TextPart, UIMessage } from "ai";
import type { createAttachmentStore } from "./attachment-store";
import { isAttachmentPart, type AttachmentPart, type AttachmentReference } from "./contracts";
import { attachmentTextTokenLimit, estimatedInput, estimateTokens, textPrefix } from "./context-budget";

type AttachmentStore = ReturnType<typeof createAttachmentStore>;
export type AttachmentText = ReadonlyMap<AttachmentPart, string>;

function attachmentReferences(history: UIMessage[]) {
  return history.toReversed().flatMap((message) => message.parts.filter(isAttachmentPart));
}

function readAttachment(store: AttachmentStore, { id }: AttachmentReference) {
  const row = store.get(id);
  return row && store.read(row.sha256);
}

function unavailable({ filename }: AttachmentReference) {
  return "[附件 " + filename + " 内容已不可用]";
}

function escapeAttribute(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function escapeClosingTag(text: string) {
  return text.replace(/<\/(?=attachment\b)/gi, "&lt;/");
}

function textBlock(file: AttachmentReference, body: string, characters?: number) {
  const header = '<attachment name="' + escapeAttribute(file.filename) + '" mediaType="' +
    escapeAttribute(file.mediaType) + '" truncated="' + (characters !== undefined) + '">\n';
  const notice = characters === undefined ? "" : "\n[已截断：原始 " + file.sizeBytes + " 字节，仅展示前 " + characters + " 字符]";
  return header + escapeClosingTag(body) + notice + "\n</attachment>";
}

export async function readAttachmentText(store: AttachmentStore, history: UIMessage[], signal?: AbortSignal) {
  const text = new Map<AttachmentPart, string>();
  for (const part of attachmentReferences(history)) {
    if (part.data.kind !== "text") continue;
    signal?.throwIfAborted();
    const bytes = await readAttachment(store, part.data);
    // Keep one extra code unit so even ASCII text beyond the per-file cap is marked as truncated.
    if (bytes) text.set(part, new TextDecoder().decode(bytes).slice(0, attachmentTextTokenLimit * 4 + 1));
  }
  return text;
}

export function planAttachmentText(history: UIMessage[], contents: AttachmentText, system: string, inputBudget: number) {
  const planned = new Map<AttachmentPart, TextPart>();
  const references = attachmentReferences(history).filter(({ data }) => data.kind === "text");
  if (!references.length) return planned;
  let remaining = inputBudget - estimatedInput(system, history);
  const reserved = references.map((part) => estimateTokens(
    contents.has(part) ? textBlock(part.data, "", part.data.sizeBytes) : unavailable(part.data),
  ));
  for (const cost of reserved) remaining -= cost;

  for (const [index, part] of references.entries()) {
    const file = part.data;
    const content = contents.get(part);
    let text = unavailable(file);
    if (content !== undefined) {
      const budget = Math.max(0, Math.min(remaining, attachmentTextTokenLimit));
      const count = (value: string) => estimateTokens(escapeClosingTag(value));
      if (count(content) <= budget) {
        text = textBlock(file, content);
      } else {
        const prefix = textPrefix(content, budget, count);
        text = textBlock(file, prefix, Array.from(prefix).length);
      }
    }
    remaining += reserved[index] - estimateTokens(text);
    planned.set(part, { type: "text", text });
  }
  return planned;
}

export async function expandAttachments(store: AttachmentStore, history: UIMessage[],
  text: ReadonlyMap<AttachmentPart, TextPart>, signal: AbortSignal,
) {
  const expanded = new Map<AttachmentPart, TextPart | FilePart>(text);
  for (const part of attachmentReferences(history)) {
    const file = part.data;
    if (file.kind !== "image") continue;
    signal.throwIfAborted();
    const bytes = await readAttachment(store, file);
    const mediaType = file.mediaType.split(";")[0].trim();
    expanded.set(part, bytes ? { type: "file", data: bytes, mediaType, filename: file.filename } :
      { type: "text", text: unavailable(file) });
  }
  return expanded;
}
