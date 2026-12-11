import { describe, expect, it, vi } from "vitest";
import { formatApprovalInput, formatPreviewJson, slicePreviewText, TOOL_PREVIEW_CHARS } from "../src/components/conversations/payload-preview";

describe("slicePreviewText", () => {
  it("reports the entire text at or below the limit, including empty text", () => {
    expect(slicePreviewText("", 3)).toEqual({
      visibleText: "", totalChars: 0, visibleChars: 0, truncated: false, remainingChars: 0,
    });
    expect(slicePreviewText("abc", 3, 1)).toEqual({
      visibleText: "abc", totalChars: 3, visibleChars: 3, truncated: false, remainingChars: 0,
    });
    expect(slicePreviewText("abc", 0).visibleText).toBe("");
    expect(slicePreviewText("abc", 3, 0).visibleText).toBe("");
  });

  it("stops at the character limit", () => {
    expect(slicePreviewText("abcdef", 3)).toEqual({
      visibleText: "abc", totalChars: 6, visibleChars: 3, truncated: true, remainingChars: 3,
    });
  });

  it("uses the earlier limit and counts LF, CRLF and CR as line breaks", () => {
    const text = "ab\r\ncd\ref\ngh";
    expect(slicePreviewText(text, 20, 3)).toEqual({
      visibleText: "ab\r\ncd\ref", totalChars: 12, visibleChars: 9, truncated: true, remainingChars: 3,
    });
    expect(slicePreviewText(text, 6, 3).visibleText).toBe("ab\r\ncd");
    expect(slicePreviewText("a\nb", 20, 1).visibleText).toBe("a");
  });

  it("preserves surrogate pairs and CRLF at the cutoff", () => {
    expect(slicePreviewText("a😀b", 2).visibleText).toBe("a");
    expect(slicePreviewText("ab\r\ncd", 3).visibleText).toBe("ab");
  });

  it("supports repeated increases to the window until the full text fits", () => {
    const text = "abcdefghi";
    expect([4, 8, 12].map((limit) => slicePreviewText(text, limit).remainingChars)).toEqual([5, 1, 0]);
    expect(slicePreviewText(text, 12).visibleText).toBe(text);
  });
});

describe("formatPreviewJson", () => {
  it("uses indented JSON and evaluates serialization only when invoked", () => {
    const toJSON = vi.fn(() => ({ hello: ["world"] }));
    const value = { toJSON };
    expect(toJSON).not.toHaveBeenCalled();
    expect(formatPreviewJson(value)).toBe('{\n  "hello": [\n    "world"\n  ]\n}');
    expect(toJSON).toHaveBeenCalledTimes(1);
    expect(formatPreviewJson(null)).toBe("null");
  });

  it("handles values without a JSON representation and serialization errors", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatPreviewJson(undefined)).toBeUndefined();
    expect(formatPreviewJson(Symbol())).toBeUndefined();
    expect(formatPreviewJson(circular)).toBeUndefined();
    expect(formatPreviewJson(1n)).toBeUndefined();
  });
});

describe("formatApprovalInput", () => {
  it("indents stored JSON and prefers it over live input", () => {
    expect(formatApprovalInput('{"text":"stored"}', { text: "live" })).toBe('{\n  "text": "stored"\n}');
    expect(formatApprovalInput("null", { text: "live" })).toBe("null");
  });

  it("preserves malformed stored text and uses live input when there is no stored value", () => {
    expect(formatApprovalInput("[malformed", { text: "live" })).toBe("[malformed");
    expect(formatApprovalInput(null, { text: "live" })).toBe('{\n  "text": "live"\n}');
    expect(formatApprovalInput(null, undefined)).toBeUndefined();
  });

  it("supports chunking when formatting expands an approval past the preview limit", () => {
    const stored = JSON.stringify({ values: Array<number>(4_500).fill(0) });
    const full = formatApprovalInput(stored, undefined)!;
    expect(slicePreviewText(full, TOOL_PREVIEW_CHARS)).toMatchObject({
      visibleText: full.slice(0, TOOL_PREVIEW_CHARS),
      visibleChars: TOOL_PREVIEW_CHARS,
      totalChars: full.length,
      truncated: true,
    });
    expect(slicePreviewText(full, TOOL_PREVIEW_CHARS * 2).visibleText).toBe(full);
  });
});
