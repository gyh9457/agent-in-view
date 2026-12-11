export const TOOL_PREVIEW_CHARS = 20_000;
export const ATTACHMENT_PREVIEW_CHARS = 50_000;
export const ATTACHMENT_PREVIEW_LINES = 500;

export function slicePreviewText(text: string, maxChars: number, maxLines?: number) {
  const totalChars = text.length;
  let end = Math.min(totalChars, Math.max(0, maxChars));

  if (maxLines !== undefined) {
    if (maxLines <= 0) end = 0;
    let lines = 1;
    for (let index = 0; index < end; index++) {
      const char = text[index];
      if (char !== "\r" && char !== "\n") continue;
      if (lines === maxLines) {
        end = index;
        break;
      }
      lines++;
      if (char === "\r" && text[index + 1] === "\n") index++;
    }
  }

  // Keep the prefix valid at boundaries that occupy two UTF-16 code units.
  if (end < totalChars && end > 0) {
    const before = text.charCodeAt(end - 1);
    const after = text.charCodeAt(end);
    const splitSurrogate = before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
    if (splitSurrogate || (text[end - 1] === "\r" && text[end] === "\n")) end--;
  }

  return {
    visibleText: text.slice(0, end),
    totalChars,
    visibleChars: end,
    truncated: end < totalChars,
    remainingChars: totalChars - end,
  };
}

export function formatPreviewJson(value: unknown): string | undefined {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return undefined;
  }
}

export function formatApprovalInput(storedInput: string | null | undefined, fallbackInput: unknown): string | undefined {
  if (storedInput == null) return formatPreviewJson(fallbackInput);

  try {
    return formatPreviewJson(JSON.parse(storedInput)) ?? storedInput;
  } catch {
    return storedInput;
  }
}
