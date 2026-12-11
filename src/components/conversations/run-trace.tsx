"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { RunTraceDetail, RunTraceSpan, RunTraceSummary } from "@/lib/conversations/contracts";
import { parseMcpToolName } from "@/lib/mcp/presentation";
import { api, runTraceKey } from "./api";

const statusLabels = {
  running: "进行中",
  awaiting_approval: "等待审批",
  completed: "已完成",
  failed: "失败",
  stopped: "已停止",
  approved: "已批准",
  rejected: "已拒绝",
};

const finishReasons: Record<string, string> = {
  stop: "正常结束",
  length: "达到输出上限",
  "content-filter": "内容过滤",
  "tool-calls": "调用工具",
  error: "请求错误",
  other: "其他",
};

function duration(ms: number | null) {
  if (ms === null) return "—";
  if (ms < 1000) return `${ms} 毫秒`;
  return `${(ms / 1000).toFixed(1)} 秒`;
}

function tokens(input: number | null, output: number | null) {
  return `输入 ${input?.toLocaleString("zh-CN") ?? "—"} · 输出 ${output?.toLocaleString("zh-CN") ?? "—"} Token`;
}

function SpanList({ spans }: { spans: RunTraceSpan[] }) {
  if (!spans.length) return <p className="trace-note">暂无阶段记录。</p>;
  return <ol className="trace-spans">{spans.map((span) => {
    const name = span.kind === "step" ? `模型第 ${span.stepIndex} 步`
      : span.kind === "compaction" ? "上下文压缩" : span.toolName;
    const mcp = span.kind === "tool" && span.toolName && parseMcpToolName(span.toolName);
    return <li key={span.id}>
      <span className="trace-span-name">{name}</span>
      {mcp ? <>
        <span className="status-badge" data-status={span.status}>{statusLabels[span.status]}</span>
        {span.status !== "awaiting_approval" && span.approvalWaitMs === null &&
          <span>执行耗时 {duration(span.durationMs)}</span>}
      </> : <span>{statusLabels[span.status]} · {duration(span.durationMs)}</span>}
      {span.kind !== "tool" && <span>{tokens(span.inputTokens, span.outputTokens)}</span>}
      {span.finishReason && <span>结束原因 {finishReasons[span.finishReason] ?? span.finishReason}</span>}
      {span.approvalWaitMs !== null && <span>审批等待 {duration(span.approvalWaitMs)}</span>}
      {span.error && <p>{span.error}</p>}
    </li>;
  })}</ol>;
}

export function RunTrace({ conversationId, summary }: { conversationId: string; summary: RunTraceSummary }) {
  const [open, setOpen] = useState(false);
  const { runId } = summary;
  const query = useQuery({
    queryKey: runTraceKey(conversationId, runId),
    queryFn: ({ signal }) => api<RunTraceDetail>(`/api/conversations/${conversationId}/runs/${runId}/trace`, "GET", undefined, signal),
    enabled: open,
    retry: false,
  });
  return <Collapsible.Root className="run-trace" open={open} onOpenChange={setOpen}>
    <Collapsible.Trigger className="trace-trigger" render={<Button variant="ghost" />}>
      <ChevronRight size={14} aria-hidden />
      <span className="trace-span-name">执行轨迹</span>
      <span>{summary.modelLabel ?? "历史模型"}</span>
      <span>{statusLabels[summary.status]}</span>
      <span>{summary.stepCount} 步</span>
      <span>{duration(summary.durationMs)}</span>
      <span>{tokens(summary.inputTokens, summary.outputTokens)}</span>
      <span>重试 {summary.retryCount} 次</span>
    </Collapsible.Trigger>
    <Collapsible.Panel className="trace-panel" role="region" aria-label="执行轨迹明细">
      {open && query.isPending && <p className="trace-note" role="status">正在加载执行轨迹…</p>}
      {query.error && <p className="trace-note" role="alert">{query.error.message}</p>}
      {query.data && <>
        <SpanList spans={query.data.spans} />
        {query.data.priorAttempts.length > 0 && <section className="trace-attempts" aria-label="前序尝试">
          <h3>前序尝试</h3>
          {query.data.priorAttempts.map((attempt, index) => <details key={attempt.runId}>
            <summary>{`前序 ${index + 1} · ${attempt.modelLabel ?? "历史模型"} · ${statusLabels[attempt.status]} · ${duration(attempt.durationMs)}`}</summary>
            {attempt.error && <p className="trace-note">{attempt.error}</p>}
            <SpanList spans={attempt.spans} />
          </details>)}
        </section>}
      </>}
    </Collapsible.Panel>
  </Collapsible.Root>;
}
