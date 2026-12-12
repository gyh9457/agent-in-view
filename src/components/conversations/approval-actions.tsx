"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useContext, useRef } from "react";
import { Button } from "@/components/ui/button";
import { approvalFingerprint, type Approval, type ApprovalResult, type ArtifactVersion } from "@/lib/conversations/contracts";
import { api, ApiError, artifactKey, conversationKey, libraryKey } from "./api";
import { ConversationConflictContext } from "./sync-context";
import { broadcastTabSync } from "./tab-sync";

export function ApprovalActions({ approval, reviewed, disabled }: {
  approval: Approval; reviewed?: ArtifactVersion; disabled?: boolean;
}) {
  const client = useQueryClient();
  const alignAfterConflict = useContext(ConversationConflictContext);
  const keys = useRef(new Map<string, string>());
  const submitting = useRef(false);
  const mutation = useMutation({
    mutationFn: (decision: "approve" | "reject") => {
      const version = reviewed?.version;
      const contentHash = reviewed?.contentHash;
      const fingerprint = approvalFingerprint(decision, version, contentHash);
      const idempotencyKey = keys.current.get(fingerprint) ?? crypto.randomUUID();
      keys.current.set(fingerprint, idempotencyKey);
      return api<ApprovalResult>(
        "/api/conversations/" + approval.conversationId + "/approvals/" + approval.id,
        "POST", { decision, version, contentHash, idempotencyKey },
      );
    },
    onSuccess: () => broadcastTabSync({
      type: "approval_decided", conversationId: approval.conversationId, runId: approval.runId ?? undefined,
    }),
    onSettled: async (_, error) => {
      const tasks = [
        client.invalidateQueries({ queryKey: libraryKey }),
      ];
      if (error instanceof ApiError && error.status === 409 && alignAfterConflict) alignAfterConflict();
      else tasks.push(client.invalidateQueries({ queryKey: conversationKey(approval.conversationId) }));
      if (approval.artifactId) tasks.push(client.invalidateQueries({
        queryKey: artifactKey(approval.conversationId, approval.artifactId),
      }));
      try { await Promise.all(tasks); } finally { submitting.current = false; }
    },
  });
  const publish = approval.kind === "publish_artifact";
  const mcp = approval.kind === "tool_action" && Boolean(approval.toolServerId);
  function decide(decision: "approve" | "reject") {
    if (mcp) {
      if (submitting.current) return;
      submitting.current = true;
    }
    mutation.mutate(decision);
  }
  if (approval.status !== "pending") return <ApprovalStatusLine approval={approval} />;
  return <div className="approval-actions">
    <div className="approval-buttons">
      <Button disabled={disabled || mutation.isPending} onClick={() => decide("reject")}>拒绝</Button>
      <Button variant="primary" disabled={disabled || mutation.isPending} onClick={() => decide("approve")}>
        {publish ? "确认发布" : mcp ? "批准执行" : "允许"}
      </Button>
    </div>
    {mutation.isError && <p role="alert">{mutation.error.message}</p>}
  </div>;
}

export function ApprovalStatusLine({ approval }: { approval: Approval }) {
  const status = approval.status === "pending" ? "待审批" : approval.status === "rejected" ? "已拒绝" : approval.status === "cancelled" ? "已取消" : "已批准";
  return <p className="approval-status" data-status={approval.status}>
    {status}
    {approval.targetVersion !== null && " · v" + approval.targetVersion}
    {approval.decidedAt && <time dateTime={approval.decidedAt}> · {new Date(approval.decidedAt).toLocaleString("zh-CN")}</time>}
  </p>;
}
