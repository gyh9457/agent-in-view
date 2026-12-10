import type { FilePart, TextPart, UIMessage } from "ai";
import type { createAttachmentStore } from "./attachment-store";
import { isAttachmentPart, type AttachmentPart, type AttachmentReference } from "./contracts";
import { attachmentTextTokenLimit, estimatedInput, estimateTokens, imageAttachmentTokens, textPrefix } from "./context-budget";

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

function reservedTokens(file: AttachmentReference) {
  return file.kind === "image" ? imageAttachmentTokens : estimateTokens(textBlock(file, "", file.sizeBytes));
}

export async function expandAttachments(store: ReturnType<typeof createAttachmentStore>, history: UIMessage[],
  system: string, inputBudget: number, signal: AbortSignal,
) {
  const expanded = new Map<AttachmentPart, TextPart | FilePart>();
  const references = history.toReversed().flatMap((message) => message.parts.filter(isAttachmentPart));
  if (!references.length) return expanded;

  const plainHistory = history.map((message) => ({ ...message, parts: message.parts.filter((part) => !isAttachmentPart(part)) }));
  let remaining = inputBudget - estimatedInput(system, plainHistory);
  // Reserve space for every retained reference before giving the latest messages attachment text.
  for (const { data } of references) remaining -= reservedTokens(data);

  for (const part of references) {
    signal.throwIfAborted();
    const file = part.data;
    const row = store.get(file.id);
    const bytes = row && await store.read(row.sha256);
    if (file.kind === "image" && bytes) {
      const mediaType = file.mediaType.split(";")[0].trim();
      expanded.set(part, { type: "file", data: bytes, mediaType, filename: file.filename });
      continue;
    }

    let text = "[附件 " + file.filename + " 内容已不可用]";
    if (bytes) {
      const content = new TextDecoder().decode(bytes);
      const budget = Math.max(0, Math.min(remaining, attachmentTextTokenLimit));
      const count = (value: string) => estimateTokens(escapeClosingTag(value));
      if (count(content) <= budget) {
        text = textBlock(file, content);
      } else {
        const prefix = textPrefix(content, budget, count);
        text = textBlock(file, prefix, Array.from(prefix).length);
      }
    }
    remaining += reservedTokens(file) - estimateTokens(text);
    expanded.set(part, { type: "text", text });
  }
  return expanded;
}
