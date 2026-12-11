"use client";

import { useMemo } from "react";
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
