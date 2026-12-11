import { describe, expect, it } from "vitest";
import { appendArtifactQuote, type ArtifactQuote } from "@/components/conversations/artifact-quote";
import { maxMessageLength } from "@/lib/conversations/contracts";

const quote: ArtifactQuote = { kind: "markdown", title: "计划", version: 2, draft: true, text: "第一行\r\n\r\n第二行" };

describe("quoting artifact previews", () => {
  it("appends Markdown lines to existing text and leaves room for a follow-up", () => {
    expect(appendArtifactQuote("保留这句话", quote))
      .toBe("保留这句话\n\n引用产物「计划」(v2 草稿)：\n> 第一行\n> \n> 第二行\n");
  });

  it("wraps code in a fence longer than the backticks in the selection", () => {
    expect(appendArtifactQuote("", { ...quote, draft: false, kind: "code", language: " ts ", text: "```\n  indented" }))
      .toBe("引用产物「计划」(v2)：\n````ts\n```\n  indented\n````\n");
  });

  it("allows unlabeled code and keeps multiline metadata out of the fence", () => {
    expect(appendArtifactQuote("", { ...quote, kind: "code", title: "计划\n续", language: "js\n```", text: "answer" }))
      .toBe("引用产物「计划 续」(v2 草稿)：\n```\nanswer\n```\n");
  });

  it("truncates code at character boundaries and reserves space for the closing fence", () => {
    const existing = "x".repeat(maxMessageLength - 33);
    expect(appendArtifactQuote(existing, { ...quote, kind: "code", text: "😀".repeat(30) }))
      .toBe(existing + "\n\n引用产物「计划」(v2 草稿)：\n```\n😀😀\n```\n");
  });

  it("counts each Markdown prefix in the length limit and leaves a full composer untouched", () => {
    const existing = "x".repeat(maxMessageLength - 28);
    expect(appendArtifactQuote(existing, { ...quote, text: "a\nb\nc\nd" }))
      .toBe(existing + "\n\n引用产物「计划」(v2 草稿)：\n> a\n> b\n");
    expect(appendArtifactQuote(existing, { ...quote, text: "  \n " })).toBe(existing);
    const full = "x".repeat(maxMessageLength);
    expect(appendArtifactQuote(full, quote)).toBe(full);
  });
});
