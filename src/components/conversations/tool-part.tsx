"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { getToolName, isToolUIPart, type ToolUIPart, type DynamicToolUIPart, type UIMessage } from "ai";
import { ChevronDown, FileText } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { Approval, RunTraceSummary } from "@/lib/conversations/contracts";
import { getMcpToolStatus, inspectMcpOutput, parseMcpToolName } from "@/lib/mcp/presentation";
import { ApprovalActions, ApprovalStatusLine } from "./approval-actions";
import { formatApprovalInput, formatPreviewJson, slicePreviewText, TOOL_PREVIEW_CHARS } from "./payload-preview";

function ToolDisclosure({ summary, children, mcp = false }: {
  summary: ReactNode;
  children: ReactNode;
  mcp?: boolean;
}) {
  const [open, setOpen] = useState(false);

  return <Collapsible.Root open={open} onOpenChange={setOpen}>
    <Collapsible.Trigger className={mcp ? "tool-summary mcp-tool-summary" : "tool-summary"}>
      <ChevronDown size={14} aria-hidden="true" /> {summary}
    </Collapsible.Trigger>
    <Collapsible.Panel className="tool-details">{open && children}</Collapsible.Panel>
  </Collapsible.Root>;
}

function ToolTextPreview({ text, label, className, error = false }: {
  text: string;
  label?: string;
  className?: string;
  error?: boolean;
}) {
  const [limit, setLimit] = useState(TOOL_PREVIEW_CHARS);
  const [copyStatus, setCopyStatus] = useState<"copied" | "failed">();
  const preview = slicePreviewText(text, limit);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return <div role={label ? "group" : undefined} aria-label={label}>
    {label && <p>{label}</p>}
    {error
      ? <p className={className} role="alert">{preview.visibleText}</p>
      : <pre className={className}>{preview.visibleText}</pre>}
    {preview.totalChars > TOOL_PREVIEW_CHARS && <div className="actions payload-preview-actions">
      <span>已显示 {preview.visibleChars} / {preview.totalChars} 字符</span>
      {preview.truncated && <Button variant="ghost" onClick={() => setLimit((current) => current + TOOL_PREVIEW_CHARS)}>展开更多</Button>}
      <Button variant="ghost" onClick={() => void copy()}>复制完整内容</Button>
      {copyStatus === "copied" && <span role="status">已复制</span>}
      {copyStatus === "failed" && <span role="alert">复制失败。</span>}
    </div>}
  </div>;
}

function ToolJsonPreview({ label, value, streaming }: { label?: string; value: unknown; streaming?: boolean }) {
  const text = useMemo(() => formatPreviewJson(value), [value]);
  if (text === undefined) {
    if (value === undefined && !streaming) return null;
    return <div role={label ? "group" : undefined} aria-label={label}>
      {label && <p>{label}</p>}
      <p>{value === undefined ? "等待参数流…" : "无法预览 JSON 内容。"}</p>
    </div>;
  }
  return <ToolTextPreview label={label} text={text} />;
}

function McpStructuredResult({ value }: { value: unknown }) {
  const [open, setOpen] = useState(false);
  return <details aria-label="结构化结果" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>结构化结果</summary>
    {open && <ToolJsonPreview value={value} />}
  </details>;
}

function McpApprovalInputPreview({ storedInput, fallbackInput }: { storedInput: string | null; fallbackInput: unknown }) {
  const text = useMemo(() => formatApprovalInput(storedInput, fallbackInput), [storedInput, fallbackInput]);
  return text === undefined ? null : <ToolTextPreview label="工具参数" text={text} />;
}

const mcpStatuses = {
  running: "执行中", awaiting_approval: "待审批", rejected: "已拒绝", cancelled: "已取消",
  failed: "失败", completed: "成功", stopped: "已停止", streaming: "生成参数中",
};

function McpToolCard({ part, label, approval, summary, runStatus }: {
  part: ToolUIPart | DynamicToolUIPart;
  label: string;
  approval?: Approval;
  summary: ReturnType<typeof inspectMcpOutput>;
  runStatus?: RunTraceSummary["status"];
}) {
  const error = part.state === "output-error" ? part.errorText : summary?.error;
  const status = getMcpToolStatus({
    state: part.state, outputStatus: summary?.status, approvalStatus: approval?.status, runStatus,
  });
  const hasReadableOutput = Boolean(summary?.text || error);
  return <div className="tool-card">
    <ToolDisclosure mcp summary={<>
      <code>{label}</code>
      <span className="status-badge">MCP</span>
      {summary?.truncated && <span className="status-badge">输出已截断</span>}
      <span className="status-badge mcp-tool-status" data-status={status}>{mcpStatuses[status]}</span>
    </>}>
      <ToolJsonPreview value={part.input} label="入参" streaming={part.state === "input-streaming"} />
      {error && <ToolTextPreview text={error} className="mcp-tool-error" error />}
      {summary?.text && <ToolTextPreview text={summary.text} label="结果" className="mcp-tool-text" />}
      {part.state === "output-available" && (hasReadableOutput
        ? <McpStructuredResult value={part.output} />
        : <ToolJsonPreview value={part.output} label="结果" />)}
    </ToolDisclosure>
    {approval && <section className="inline-approval mcp-approval" aria-label="MCP 工具审批">
      <h3>执行 MCP 工具：{label}</h3>
      <McpApprovalInputPreview storedInput={approval.toolInput} fallbackInput={part.input} />
      <ApprovalActions key={approval.id} approval={approval} />
    </section>}
  </div>;
}

export function ToolPart({ part, approvals, inherited, openArtifact, mcpServerNames, runStatus }: {
  part: UIMessage["parts"][number];
  approvals: Approval[];
  inherited: boolean;
  openArtifact: (id: string) => void;
  mcpServerNames: ReadonlyMap<string, string>;
  runStatus?: RunTraceSummary["status"];
}) {
  if (!isToolUIPart(part)) return null;
  const tool = getToolName(part);
  const output = part.state === "output-available" ? part.output as Record<string, unknown> | null : null;
  const versionConflict = tool === "updateArtifact" && output?.status === "version_conflict";
  const artifactId = !versionConflict && output && typeof output.artifactId === "string" ? output.artifactId : null;
  const approval = approvals.find(({ id, toolCallId }) => id === output?.approvalId || toolCallId === part.toolCallId);
  const mcpApproval = approval?.kind === "tool_action" && approval.toolServerId ? approval : undefined;
  const namespaced = parseMcpToolName(tool, mcpServerNames.keys());
  if (namespaced || mcpApproval) {
    const summary = inspectMcpOutput(output);
    const serverId = mcpApproval?.toolServerId ?? summary?.serverId ?? namespaced?.serverId ?? "";
    const serverName = mcpApproval?.toolServerName || summary?.serverName || mcpServerNames.get(serverId) || serverId;
    const toolName = mcpApproval?.toolDisplayName || summary?.toolName || namespaced?.toolName || tool;
    return <McpToolCard part={part} label={`${serverName} / ${toolName}`} approval={mcpApproval} summary={summary} runStatus={runStatus} />;
  }
  const title = tool === "publishArtifact" && approval ? "查看发布审批" : typeof output?.title === "string" ? output.title : "查看产物";
  const error = part.state === "output-error" ? part.errorText : null;
  const version = approval?.targetVersion ?? output?.version;
  const status = part.state === "input-streaming" ? "生成参数中"
    : error ? "失败"
    : versionConflict ? "版本冲突"
    : approval?.kind === "tool_action" && approval.status === "pending" ? "待审批"
    : approval?.status === "rejected" || part.state === "output-denied" || output?.status === "rejected" ? "已拒绝"
    : approval?.status === "cancelled" ? "已取消"
    : part.state === "output-available" ? "成功" : "执行中";
  return <div className="tool-card">
    <ToolDisclosure summary={<><code>{tool}</code><span>{status}</span></>}>
      <ToolJsonPreview value={part.input} label="入参" streaming={part.state === "input-streaming"} />
      {part.state === "output-available" && <ToolJsonPreview value={part.output} label="结果" />}
      {error && <ToolTextPreview text={error} error />}
    </ToolDisclosure>
    {approval?.kind === "publish_artifact" && <div className="tool-details"><ApprovalStatusLine approval={approval} /></div>}
    {approval?.kind === "tool_action" && <section className="inline-approval" aria-label="删除资料库条目审批">
      <h3>删除资料库条目</h3>
      <p>{approval.libraryItemTitle}</p>
      <code>{approval.libraryItemId}</code>
      <ApprovalActions approval={approval} />
    </section>}
    {artifactId && <Button className="artifact-card-button" onClick={() => openArtifact(artifactId)}>
      <FileText size={15} />{title}{typeof version === "number" ? ` · ${inherited ? "分支 " : ""}v${version}` : ""}
    </Button>}
  </div>;
}
