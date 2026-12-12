import { getToolName, isToolUIPart, type UIMessage } from "ai";
import type { Approval, Run } from "@/lib/conversations/contracts";
import { parseMcpToolName } from "@/lib/mcp/presentation";

export type ToolStatusSnapshot = {
  toolCallId: string;
  label: string;
  phase: "running" | "completed" | "failed";
};

export type ConversationLiveState = {
  busy: boolean;
  lastRunId?: string;
  lastRunStatus?: Run["status"];
  errorMessage?: string;
  tools: Map<string, ToolStatusSnapshot>;
  pendingApprovalIds: Map<string, Approval>;
};

export function collectToolStatuses(
  messages: UIMessage[],
  mcpServerNames: ReadonlyMap<string, string>,
): Map<string, ToolStatusSnapshot> {
  const result = new Map<string, ToolStatusSnapshot>();
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const part of message.parts) {
      if (!isToolUIPart(part)) continue;
      const tool = getToolName(part);
      const namespaced = parseMcpToolName(tool, mcpServerNames.keys());
      const label = namespaced
        ? `${mcpServerNames.get(namespaced.serverId) || namespaced.serverId} / ${namespaced.toolName}`
        : tool;
      const phase: ToolStatusSnapshot["phase"] = part.state === "output-error"
        ? "failed"
        : part.state === "output-available" || part.state === "output-denied"
          ? "completed"
          : "running";
      result.set(part.toolCallId, { toolCallId: part.toolCallId, label, phase });
    }
  }
  return result;
}

export function collectPendingApprovals(approvals: Approval[]): Map<string, Approval> {
  const result = new Map<string, Approval>();
  for (const approval of approvals) {
    if (approval.status === "pending") result.set(approval.id, approval);
  }
  return result;
}

export function describePendingApproval(approval: Approval): string {
  if (approval.kind === "publish_artifact") {
    return "需要审批：发布产物到资料库，请在右侧产物面板确认";
  }
  if (approval.toolServerId) {
    const server = approval.toolServerName || approval.toolServerId;
    const tool = approval.toolDisplayName || approval.toolName || "MCP 工具";
    return `需要审批：执行 MCP 工具 ${server} / ${tool}，请在对话中确认`;
  }
  const title = approval.libraryItemTitle ? `「${approval.libraryItemTitle}」` : "";
  return `需要审批：删除资料库条目${title}，请在对话中确认`;
}

export function detectLiveAnnouncement(
  previous: ConversationLiveState,
  current: ConversationLiveState,
): string | null {
  const messages: string[] = [];

  for (const [id, approval] of current.pendingApprovalIds) {
    if (!previous.pendingApprovalIds.has(id)) {
      messages.push(describePendingApproval(approval));
    }
  }

  for (const [toolCallId, tool] of current.tools) {
    const prevTool = previous.tools.get(toolCallId);
    if (!prevTool) {
      if (tool.phase === "running") messages.push(`正在执行工具：${tool.label}`);
      else if (tool.phase === "completed") messages.push(`工具执行完成：${tool.label}`);
      else messages.push(`工具执行失败：${tool.label}`);
    } else if (prevTool.phase !== tool.phase) {
      if (tool.phase === "completed") messages.push(`工具执行完成：${tool.label}`);
      else if (tool.phase === "failed") messages.push(`工具执行失败：${tool.label}`);
    }
  }

  if (current.errorMessage && current.errorMessage !== previous.errorMessage) {
    messages.push(`生成失败：${current.errorMessage}`);
  } else if (
    current.lastRunStatus === "stopped" &&
    (current.lastRunId !== previous.lastRunId || previous.lastRunStatus !== "stopped")
  ) {
    messages.push("已停止生成");
  } else if (!previous.busy && current.busy) {
    messages.push("正在生成回复");
  } else if (previous.busy && !current.busy && current.lastRunStatus !== "failed" && current.lastRunStatus !== "stopped") {
    messages.push("回复已生成");
  }

  return messages.length ? messages.join("；") : null;
}
