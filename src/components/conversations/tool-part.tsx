"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import { ChevronDown, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Approval } from "@/lib/conversations/contracts";
import { ApprovalActions, ApprovalStatusLine } from "./approval-actions";

export function ToolPart({ part, approvals, inherited, openArtifact }: {
  part: UIMessage["parts"][number];
  approvals: Approval[];
  inherited: boolean;
  openArtifact: (id: string) => void;
}) {
  if (!isToolUIPart(part)) return null;
  const tool = getToolName(part);
  const output = part.state === "output-available" ? part.output as Record<string, unknown> | null : null;
  const versionConflict = tool === "updateArtifact" && output?.status === "version_conflict";
  const artifactId = !versionConflict && output && typeof output.artifactId === "string" ? output.artifactId : null;
  const approval = approvals.find(({ id, toolCallId }) => id === output?.approvalId || toolCallId === part.toolCallId);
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
