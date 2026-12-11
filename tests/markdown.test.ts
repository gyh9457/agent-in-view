import { describe, expect, it } from "vitest";
import { isExternalHref } from "@/components/conversations/markdown";

describe("markdown external link detection", () => {
  it("identifies http, https and protocol-relative URLs as external", () => {
    expect(isExternalHref("https://example.com/docs")).toBe(true);
    expect(isExternalHref("http://example.com")).toBe(true);
    expect(isExternalHref("HTTPS://EXAMPLE.COM")).toBe(true);
    expect(isExternalHref("//cdn.example.com/asset")).toBe(true);
  });

  it("treats internal paths, anchors and non-http schemes as non-external", () => {
    expect(isExternalHref("/c/123")).toBe(false);
    expect(isExternalHref("#section")).toBe(false);
    expect(isExternalHref("mailto:test@example.com")).toBe(false);
    expect(isExternalHref("")).toBe(false);
    expect(isExternalHref(undefined)).toBe(false);
  });
});
