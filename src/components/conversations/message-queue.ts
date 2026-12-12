import type { AttachmentReference, Run } from "@/lib/conversations/contracts";

export type QueuedMessage = {
  id: string;
  text: string;
  attachments: AttachmentReference[];
};

export type QueuePauseReason = "stopped" | "failed" | null;

export type QueueDrainState = {
  queueLength: number;
  pauseReason: QueuePauseReason;
  status: "ready" | "submitted" | "streaming" | "error";
  isRetrying: boolean;
  isStopping: boolean;
  recovering: boolean;
  modelBlocked: boolean;
  hasActiveRun: boolean;
  hasPendingToolApproval: boolean;
  hasError: boolean;
  isSending: boolean;
  isSyncing: boolean;
};

export function canQueueMessage({
  runActive,
  recovering,
  modelBlocked,
  canSubmit,
}: {
  runActive: boolean;
  recovering: boolean;
  modelBlocked: boolean;
  canSubmit: boolean;
}) {
  return runActive && !recovering && !modelBlocked && canSubmit;
}

export function shouldAutoSendQueued(state: QueueDrainState): boolean {
  return (
    state.queueLength > 0 &&
    state.pauseReason === null &&
    state.status === "ready" &&
    !state.isRetrying &&
    !state.isStopping &&
    !state.recovering &&
    !state.modelBlocked &&
    !state.hasActiveRun &&
    !state.hasPendingToolApproval &&
    !state.hasError &&
    !state.isSending &&
    !state.isSyncing
  );
}

export function pauseReasonForRunStatus(status?: Run["status"]): QueuePauseReason {
  if (status === "stopped") return "stopped";
  if (status === "failed") return "failed";
  return null;
}

export function queuedMessagePreview(item: QueuedMessage): string {
  const collapsed = item.text.replace(/\s+/g, " ").trim();
  if (collapsed) return collapsed;
  if (item.attachments.length === 1) return `附件：${item.attachments[0].filename}`;
  if (item.attachments.length > 1) return `${item.attachments.length} 个附件`;
  return "空消息";
}
