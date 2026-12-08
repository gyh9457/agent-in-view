"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type MarkdownNode = { type: string; value?: string; url?: string; children?: MarkdownNode[] };
const sourceUrl = /^\/api\/feedback\/(FB-\d{3})$/;

function remarkFeedbackReferences() {
  return (tree: MarkdownNode) => {
    function visit(node: MarkdownNode) {
      if (!node.children || node.type === "link" || node.type === "linkReference") return;
      node.children = node.children.flatMap((child) => {
        if (child.type !== "text" || !child.value) {
          visit(child);
          return [child];
        }
        const text = child.value;
        const result: MarkdownNode[] = [];
        let offset = 0;
        for (const match of text.matchAll(/\[(FB-\d{3})\]/g)) {
          const index = match.index;
          if (offset < index) result.push({ type: "text", value: text.slice(offset, index) });
          result.push({
            type: "link", url: `/api/feedback/${match[1]}`,
            children: [{ type: "text", value: match[1] }],
          });
          offset = index + match[0].length;
        }
        if (!offset) return [child];
        if (offset < text.length) result.push({ type: "text", value: text.slice(offset) });
        return result;
      });
    }

    visit(tree);
  };
}

export function Markdown({ children, onSource }: { children: string; onSource: (id: string) => void }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkFeedbackReferences]} components={{
        a: ({ href, children }) => {
          const source = href?.match(sourceUrl)?.[1];
          return source
            ? <button type="button" className="citation" onClick={() => onSource(source)} aria-label={`查看原始反馈 ${source}`}>{children}</button>
            : <a href={href} rel="noreferrer">{children}</a>;
        },
      }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
