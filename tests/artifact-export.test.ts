import { describe, expect, it } from "vitest";
import { artifactFilename } from "@/components/conversations/artifact-export";

describe("artifact downloads", () => {
  it("uses Markdown extensions and sanitizes titles without duplicating an existing extension", () => {
    expect(artifactFilename("markdown", "  原始/计划 : 2026.MD ", "ts")).toBe("原始 计划 2026.MD");
    expect(artifactFilename("markdown", '/:*?"<>|')).toBe("artifact.md");
    expect(artifactFilename("markdown", "NUL.md")).toBe("_NUL.md");
    expect(artifactFilename("markdown", "   文档...   ")).toBe("文档.md");
    expect(artifactFilename("markdown", ".md")).toBe("md.md");
    expect(artifactFilename("markdown", "...")).toBe("artifact.md");
    expect(artifactFilename("code", ".ts", "typescript")).toBe("ts.ts");
  });

  it.each([
    [" TypeScript ", "ts"], ["TSX", "tsx"], ["python", "py"], ["Bash", "sh"],
    ["yml", "yaml"], ["c++", "cpp"], ["dockerfile", "dockerfile"],
    ["unknown", "txt"], [undefined, "txt"], ["constructor", "txt"],
  ])("uses a file extension for code language %s", (language, extension) => {
    expect(artifactFilename("code", "示例代码", language)).toBe("示例代码." + extension);
  });
});
