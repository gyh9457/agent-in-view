"use client";

import { useQuery } from "@tanstack/react-query";
import { BookOpen, Search } from "lucide-react";
import Link from "next/link";
import { useDeferredValue, useState } from "react";
import type { LibraryItem } from "@/lib/conversations/contracts";
import { api, libraryQueryKey } from "./api";
import { ArtifactCodeBlock } from "./artifact-code-block";
import { ErrorBoundary } from "./error-boundary";
import { MarkdownContent } from "./markdown";
import { Shell } from "./shell";

export function Library({ itemId }: { itemId?: string }) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query.trim());
  const library = useQuery({
    queryKey: libraryQueryKey(deferred),
    queryFn: () => api<LibraryItem[]>("/api/library?query=" + encodeURIComponent(deferred)),
  });
  const items = library.data ?? [];
  const selectedItem = items.find((item) => item.id === itemId);
  return <Shell>
    <main className="library-page">
      <div className="library-inner">
        <h1><BookOpen size={22} />资料库</h1>
        <label className="library-search">
          <Search size={17} />
          <input aria-label="检索资料库" placeholder="搜索标题和内容" maxLength={200} value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        {library.isError && <p role="alert">{library.error.message}</p>}
        {library.isPending && <p role="status">正在检索…</p>}
        {library.isSuccess && items.length === 0 && <p>{deferred ? "没有匹配的条目。" : "资料库暂无已发布的产物。"}</p>}
        {itemId && !deferred && library.isSuccess && !selectedItem && <p role="status">找不到引用的资料库条目。</p>}
        <div className="library-list">
          {(selectedItem ? [selectedItem, ...items.filter((item) => item.id !== itemId)] : items).map((item) => (
            <article key={item.id} className="library-item" data-selected={item.id === itemId}>
              <header><h2>{item.title}</h2><span>v{item.version}</span></header>
              <ErrorBoundary fallbackTitle="资料库条目渲染异常" resetKey={item.id}>
                {item.kind === "markdown"
                  ? <MarkdownContent content={item.content} />
                  : <ArtifactCodeBlock content={item.content} language={item.language} />}
              </ErrorBoundary>
              {item.sourceConversationId
                ? <Link className="library-link" href={"/c/" + item.sourceConversationId}>返回来源会话</Link>
                : <p className="approval-status">来源会话已删除</p>}
            </article>
          ))}
        </div>
      </div>
    </main>
  </Shell>;
}
