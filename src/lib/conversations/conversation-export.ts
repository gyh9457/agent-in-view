import { getToolName, isToolUIPart, type ToolUIPart, type DynamicToolUIPart } from "ai";
import { downloadFilename } from "@/lib/download-filename";
import { parseMcpToolName } from "@/lib/mcp/presentation";
import { isAttachmentPart, type Approval, type ApprovalStatus, type ArtifactKind } from "./contracts";
import { readableModelProfile } from "./model-profiles";
import { getService } from "./runtime";

const approvalLabels: Record<ApprovalStatus, string> = {
  pending: "待审批", approved: "已批准", rejected: "已拒绝", cancelled: "已取消",
};

const publicationLabels: Record<ApprovalStatus, string> = {
  pending: "待发布审批", approved: "已发布至资料库", rejected: "已拒绝发布", cancelled: "已取消发布",
};

function oneLine(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

function escapeInline(text: string) {
  return oneLine(text).replace(/[\\`*_{}\[\]<>~&#!|]/g, "\\$&");
}

function summarize(content: string, kind: ArtifactKind) {
  const plain = kind === "code" ? content : content
    .replace(/^\s*```[^\n]*$|^\s*~~~[^\n]*$/gm, "")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?[a-z][^>]*>/gi, "")
    .replace(/(\*\*?|~~)([^\n]+?)\1/g, "$2")
    .replace(/(?<![\p{L}\p{N}_])(__?)(?!_)([^\n]+?)\1(?![\p{L}\p{N}_])/gu, "$2")
    .replace(/(`+)([^\n]+?)\1/g, "$2");
  const characters = Array.from(oneLine(plain));
  const text = characters.slice(0, 160).join("");
  return escapeInline(text) + (characters.length > 160 ? "..." : "");
}

function toolStatus(part: ToolUIPart | DynamicToolUIPart, decision?: ApprovalStatus) {
  if (decision && decision !== "approved") return approvalLabels[decision];
  switch (part.state) {
    case "output-available": {
      const output = part.output;
      if (output && typeof output === "object" && "status" in output) {
        if (output.status === "error") return "失败";
        if (output.status === "version_conflict") return "版本冲突";
        if (output.status === "rejected" || output.status === "cancelled") return approvalLabels[output.status];
      }
      return "成功";
    }
    case "output-error": return "失败";
    case "output-denied": return "已拒绝";
    case "approval-requested": return "待审批";
    default: return "执行中";
  }
}

export async function exportConversation(id: string) {
  const service = getService();
  const { conversation, parentConversation, messages, activeRun, lastRun, artifacts, approvals } = await service.recoverTranscript(id);
  const modelId = conversation.modelId;
  const model = (modelId ? readableModelProfile(modelId)?.label : undefined) ??
    (lastRun?.modelId === modelId ? lastRun?.modelLabel : null);
  const lines = [`# ${escapeInline(conversation.title)}`, "", `导出时间：${new Date().toISOString()}`];
  if (model) lines.push("", `模型：${escapeInline(model)}`);
  if (parentConversation) lines.push("", `分支自：${escapeInline(parentConversation.title)}`);
  if (activeRun) lines.push("", "执行轮次正在进行。导出内容为截至此刻已持久化的记录。");

  const inlineApprovals = approvals.filter(({ kind }) => kind === "tool_action").reverse();
  const renderedRuns = new Set<string>();
  for (const { id: messageId, role, parts } of messages) {
    if (role !== "user" && role !== "assistant") continue;
    lines.push("", role === "user" ? "## 用户" : "## 助手");
    for (const part of parts) {
      if (part.type === "text" && part.text.trim()) lines.push("", part.text);
    }
    if (role === "user") {
      const attachments = parts.filter(isAttachmentPart);
      if (attachments.length) lines.push("", ...attachments.map(({ data }) =>
        `- 附件：${escapeInline(data.filename)}（${data.kind === "image" ? "图片" : "文本"}）`));
      continue;
    }
    const decisions = inlineApprovals.filter(({ runId }) => runId === messageId);
    const tools = parts.filter(isToolUIPart);
    if (tools.length) lines.push("", ...tools.map((part) => {
      const decision = decisions.find(({ toolCallId }) => toolCallId === part.toolCallId);
      return `- 工具：${escapeInline(getToolName(part))}：${toolStatus(part, decision?.status)}`;
    }));
    if (decisions.length) lines.push("", ...decisions.map(approvalLine));
    renderedRuns.add(messageId);
  }
  const remainingDecisions = inlineApprovals.filter(({ runId }) => !renderedRuns.has(runId));
  if (remainingDecisions.length) lines.push("", "## 内联审批", "", ...remainingDecisions.map(approvalLine));

  if (artifacts.length) lines.push("", "## 关联产物");
  for (const { id: artifactId, title, kind, language, version } of artifacts) {
    const related = approvals.filter((approval) => approval.kind === "publish_artifact" && approval.artifactId === artifactId);
    const publication = related.find(({ targetVersion }) => targetVersion === version) ?? related[0];
    const details = [kind === "markdown" ? "Markdown" : "代码", ...(language ? [escapeInline(language)] : []), `v${version}`];
    if (publication) {
      const status = publicationLabels[publication.status];
      details.push(publication.targetVersion && publication.targetVersion !== version
        ? `v${publication.targetVersion} ${status}` : status);
    }
    const content = service.store.getArtifactVersionContent(artifactId, version);
    const summary = content ? summarize(content, kind) : "";
    lines.push("", `- ${escapeInline(title)}（${details.join(" · ")}）`);
    if (summary) lines.push(`  ${summary}`);
  }

  const title = conversation.title.toWellFormed();
  const filename = downloadFilename(title, ".md", "conversation");
  const fallback = downloadFilename(filename.slice(0, -3).replace(/[^ -~]+/g, " "), ".md", "conversation");
  const encoded = encodeURIComponent(filename).replace(/['()*]/g, (char) =>
    "%" + char.charCodeAt(0).toString(16).toUpperCase());
  return {
    markdown: lines.join("\n") + "\n",
    disposition: `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
  };
}

function approvalLine({ libraryItemTitle, status, toolName, toolServerId, toolServerName, toolDisplayName }: Approval) {
  const mcp = toolName ? parseMcpToolName(toolName, toolServerId ? [toolServerId] : []) : null;
  const serverLabel = toolServerName || toolServerId || mcp?.serverId;
  const toolLabel = toolDisplayName || mcp?.toolName || toolName;
  const target = serverLabel && toolLabel ? `MCP 工具 ${serverLabel} / ${toolLabel}` : libraryItemTitle ?? "资料库条目";
  return `- 审批：${escapeInline(target)}（${approvalLabels[status]}）`;
}
