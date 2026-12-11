"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { getToolName, isToolUIPart, type ToolUIPart, type DynamicToolUIPart, type UIMessage } from "ai";
import { ChevronDown, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Approval, RunTraceSummary } from "@/lib/conversations/contracts";
import { inspectMcpOutput, parseMcpToolName } from "@/lib/mcp/presentation";
import { ApprovalActions, ApprovalStatusLine } from "./approval-actions";

const mcpStatuses = {
  running: "执行中", awaiting_approval: "待审批", rejected: "已拒绝", cancelled: "已取消",
  failed: "失败", completed: "成功", stopped: "已停止",
};

function McpToolCard({ part, label, approval, summary, runStatus }: {
  part: ToolUIPart | DynamicToolUIPart;
  label: string;
  approval?: Approval;
  summary: ReturnType<typeof inspectMcpOutput>;
  runStatus?: RunTraceSummary["status"];
}) {
  const error = part.state === "output-error" ? part.errorText : summary?.error;
  const status = summary?.status === "rejected" || approval?.status === "rejected" || part.state === "output-denied" ? "rejected"
    : approval?.status === "cancelled" ? "cancelled"
    : summary?.status === "error" || part.state === "output-error" ? "failed"
    : part.state === "output-available" ? "completed"
    : approval?.status === "pending" ? "awaiting_approval"
    : runStatus === "failed" || runStatus === "stopped" ? runStatus : "running";
  const args = part.input === undefined ? undefined : JSON.stringify(part.input, null, 2);
  let approvalArgs = args;
  if (approval?.toolInput != null) {
    try { approvalArgs = JSON.stringify(JSON.parse(approval.toolInput), null, 2); }
    catch { approvalArgs ??= approval.toolInput; }
  }
  const hasReadableOutput = Boolean(summary?.text || error);
  return <div className="tool-card">
    <Collapsible.Root>
      <Collapsible.Trigger className="tool-summary mcp-tool-summary">
        <ChevronDown size={14} aria-hidden="true" /> <code>{label}</code>
        <span className="status-badge">MCP</span>
        {summary?.truncated && <span className="status-badge">输出已截断</span>}
        <span className="status-badge mcp-tool-status" data-status={status}>{mcpStatuses[status]}</span>
      </Collapsible.Trigger>
      <Collapsible.Panel className="tool-details">
        {args !== undefined && <div><p>入参</p><pre>{args}</pre></div>}
        {error && <p className="mcp-tool-error" role="alert">{error}</p>}
        {summary?.text && <div><p>结果</p><pre className="mcp-tool-text">{summary.text}</pre></div>}
        {part.state === "output-available" && (hasReadableOutput
          ? <details><summary>结构化结果</summary><pre>{JSON.stringify(part.output, null, 2)}</pre></details>
          : <div><p>结果</p><pre>{JSON.stringify(part.output, null, 2)}</pre></div>)}
      </Collapsible.Panel>
    </Collapsible.Root>
    {approval && <section className="inline-approval mcp-approval" aria-label="MCP 工具审批">
      <h3>执行 MCP 工具：{label}</h3>
      {approvalArgs !== undefined && <pre aria-label="工具参数">{approvalArgs}</pre>}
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
  const status = error ? "失败"
    : versionConflict ? "版本冲突"
    : approval?.kind === "tool_action" && approval.status === "pending" ? "待审批"
    : approval?.status === "rejected" || part.state === "output-denied" || output?.status === "rejected" ? "已拒绝"
    : approval?.status === "cancelled" ? "已取消"
    : output ? "成功" : "执行中";
  return <div className="tool-card">
    <Collapsible.Root>
      <Collapsible.Trigger className="tool-summary">
        <ChevronDown size={14} /> <code>{tool}</code>
        <span>{status}</span>
      </Collapsible.Trigger>
      <Collapsible.Panel className="tool-details">
        {part.input !== undefined && <div><p>入参</p><pre>{JSON.stringify(part.input, null, 2)}</pre></div>}
        {output && <div><p>结果</p><pre>{JSON.stringify(output, null, 2)}</pre></div>}
        {error && <p role="alert">{error}</p>}
      </Collapsible.Panel>
    </Collapsible.Root>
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
