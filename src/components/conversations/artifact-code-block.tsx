"use client";

import { useMemo } from "react";
import type { Components } from "react-markdown";
import { highlightArtifactCode } from "./artifact-code-highlight";
import { ArtifactCopyButton } from "./artifact-copy-button";

export function ArtifactCodeBlock({ content, language }: { content: string; language?: string | null }) {
  const normalizedLanguage = language?.trim() || undefined;
  const highlighted = useMemo(() => highlightArtifactCode(content, normalizedLanguage), [content, normalizedLanguage]);
  return <div className="artifact-code-block">
    <div className="artifact-code-header" data-selection-chrome>
      {normalizedLanguage && <span>{normalizedLanguage}</span>}
      <ArtifactCopyButton label="复制代码" content={content} />
    </div>
    <pre>{highlighted === null
      ? <code data-language={normalizedLanguage}>{content}</code>
      // Highlight.js escapes the input and supplies only syntax token markup.
      : <code data-language={normalizedLanguage} dangerouslySetInnerHTML={{ __html: highlighted }} />}
    </pre>
  </div>;
}

export const artifactMarkdownComponents: Components = {
  pre({ node, children }) {
    const code = node?.children[0];
    if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
    if (!code.children.every((child) => child.type === "text")) return <pre>{children}</pre>;
    const source = code.children.map((child) => child.value).join("");
    const classNames = code.properties.className;
    const language = Array.isArray(classNames)
      ? classNames.find((name): name is string => typeof name === "string" && name.startsWith("language-"))?.slice(9)
      : undefined;
    // The Markdown renderer adds one newline to the original snippet.
    return <ArtifactCodeBlock language={language} content={source.replace(/\n$/, "")} />;
  },
};
