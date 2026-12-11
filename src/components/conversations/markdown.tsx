"use client";

import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArtifactCodeBlock } from "./artifact-code-block";

const remarkPlugins = [remarkGfm];

export function isExternalHref(href?: string): boolean {
  return Boolean(href && (/^https?:\/\//i.test(href) || href.startsWith("//")));
}

export const markdownComponents: Components = {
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
  a({ href, title, children }) {
    if (isExternalHref(href)) {
      return <a href={href} title={title} target="_blank" rel="noopener noreferrer">{children}</a>;
    }
    return <a href={href} title={title}>{children}</a>;
  },
};

export const MarkdownContent = memo(function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown skipHtml remarkPlugins={remarkPlugins} components={markdownComponents}>
        {content}
      </ReactMarkdown>
    </div>
  );
});
