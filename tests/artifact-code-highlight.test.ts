import { describe, expect, it } from "vitest";
import { highlightArtifactCode } from "@/components/conversations/artifact-code-highlight";

describe("artifact syntax highlighting", () => {
  it("highlights common aliases synchronously and escapes code as text", () => {
    const highlighted = highlightArtifactCode('const answer = "<img src=x>";', " JSX ");
    expect(highlighted).toContain('<span class="hljs-keyword">const</span>');
    expect(highlighted).toContain("&lt;img src=x&gt;");
    expect(highlighted).not.toContain("<img");
    expect(highlightArtifactCode("echo 'hello'", "zsh")).toContain('class="hljs-');
  });

  it("falls back to plain text for missing and unregistered languages", () => {
    expect(highlightArtifactCode("<script>", "unknown")).toBeNull();
    expect(highlightArtifactCode("<script>")).toBeNull();
  });
});
