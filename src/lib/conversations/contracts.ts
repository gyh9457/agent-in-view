import { z } from "zod";
import type { UIMessage, UIMessageChunk } from "ai";
import { maxAttachmentsPerMessage } from "./attachment-rules";

export const maxMessageLength = 32_000;
export const messageText = z.string().trim().min(1).max(maxMessageLength);
export const attachmentIdsInput = z.array(z.uuid()).max(maxAttachmentsPerMessage).transform((ids) => [...new Set(ids)]);
const optionalMessageText = z.string().trim().max(maxMessageLength).default("");
export function hasMessageContent(text: string, attachmentCount = 0) {
  return text.trim().length > 0 || attachmentCount > 0;
}

function hasMessageContentWithAttachments({ text, attachmentIds }: { text: string; attachmentIds?: string[] }) {
  return hasMessageContent(text, attachmentIds?.length);
}

const modelId = z.string().trim().min(1).max(100);

export const createConversation = z.strictObject({
  modelId: modelId.optional(),
  firstMessage: optionalMessageText,
  attachmentIds: attachmentIdsInput.optional(),
}).refine(({ firstMessage, attachmentIds }) => hasMessageContent(firstMessage, attachmentIds?.length));
export const updateConversation = z.strictObject({
  title: z.string().trim().min(1).max(120).optional(),
  modelId: modelId.optional(),
}).refine((input) => input.title !== undefined || input.modelId !== undefined);
export const retryRunInput = z.strictObject({ modelId: modelId.optional() });
const messageId = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const sendMessage = z.strictObject({
  text: optionalMessageText,
  messageId: messageId.optional(),
  modelId: modelId.optional(),
  attachmentIds: attachmentIdsInput.optional(),
}).refine(hasMessageContentWithAttachments);
export const createBranch = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("edit"), modelId: modelId.optional(), sourceMessageId: messageId, text: optionalMessageText,
    attachmentIds: attachmentIdsInput.optional(),
  }).refine(hasMessageContentWithAttachments),
  z.strictObject({ kind: z.literal("regenerate"), modelId: modelId.optional(), sourceMessageId: messageId }),
]);
export type BranchInput = z.infer<typeof createBranch>;
export type BranchKind = BranchInput["kind"];
export const stopRunInput = z.strictObject({ runId: z.uuid() });
export const runCursor = z.strictObject({
  runId: z.uuid(),
  afterSeq: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative()),
});

const artifactTitle = z.string().trim().min(1).max(160);
const artifactContent = z.string().max(200_000);
export const createArtifactInput = z.strictObject({
  title: artifactTitle, kind: z.enum(["markdown", "code"]), content: artifactContent,
  language: z.string().trim().min(1).max(40).optional(),
});
export const saveArtifactInput = z.strictObject({
  title: artifactTitle, content: artifactContent, expectedVersion: z.number().int().positive(),
});
export const updateArtifactInput = saveArtifactInput.extend({ artifactId: z.uuid() });

export type AttachmentKind = "image" | "text";
export type AttachmentReference = {
  id: string;
  kind: AttachmentKind;
  filename: string;
  mediaType: string;
  sizeBytes: number;
  url: string;
};
export type Attachment = AttachmentReference & { createdAt: string };
export type AttachmentPart = { type: "data-attachment"; data: AttachmentReference };

export function isAttachmentPart(part: UIMessage["parts"][number]): part is AttachmentPart {
  return part.type === "data-attachment";
}

export type ArtifactKind = "markdown" | "code";
export type ArtifactSummary = {
  id: string; conversationId: string; kind: ArtifactKind; language: string | null;
  title: string; version: number; contentHash: string;
};
export type ArtifactVersion = {
  artifactId: string; version: number; title: string; content: string; contentHash: string; createdAt: string;
};
export type ArtifactDetail = {
  id: string; kind: ArtifactKind; language: string | null; currentVersion: number; versions: ArtifactVersion[];
};

export const deleteLibraryItemInput = z.strictObject({ libraryItemId: z.uuid() });
export const publishArtifactInput = z.strictObject({ artifactId: z.uuid() });
export const libraryQuery = z.strictObject({ query: z.string().trim().max(200).optional() });
export const conversationQuery = z.strictObject({ query: z.string().trim().max(200).optional() });
export const searchLibraryInput = z.strictObject({ query: z.string().trim().min(1).max(200) });
const approvalChoice = {
  decision: z.enum(["approve", "reject"]),
  idempotencyKey: z.string().min(1).max(128),
};
export const approvalDecision = z.union([
  z.strictObject({ ...approvalChoice, version: z.number().int().positive(), contentHash: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ ...approvalChoice, version: z.undefined().optional(), contentHash: z.undefined().optional() }),
]);
export type DecisionInput = z.infer<typeof approvalDecision>;
export function approvalFingerprint(decision: "approve" | "reject", version?: number, contentHash?: string) {
  return JSON.stringify([decision, version, contentHash]);
}

export type ApprovalStatus = "pending" | "approved" | "rejected" | "cancelled";
export type ApprovalKind = "publish_artifact" | "tool_action";
export type Approval = {
  id: string; conversationId: string; runId: string; kind: ApprovalKind; status: ApprovalStatus;
  artifactId: string | null; targetVersion: number | null; libraryItemId: string | null;
  libraryItemTitle: string | null; toolCallId: string | null; createdAt: string; decidedAt: string | null;
  toolName: string | null; toolServerId: string | null; toolServerName: string | null;
  toolDisplayName: string | null; toolInput: string | null;
};
export type ApprovalResult = { status: "approved" | "rejected" } & (
  | { libraryItemId: string | null }
  | { libraryItemId?: never; toolCallId: string; toolName: string; toolServerId: string }
);
export type LibraryItem = {
  id: string; approvalId: string; sourceConversationId: string | null; kind: ArtifactKind;
  language: string | null; version: number; contentHash: string; title: string; content: string; createdAt: string;
};

export type ModelProfileMetadata = {
  id: string;
  label: string;
  contextWindow: number;
  supportsVision: boolean;
};

export type ModelCatalog = { models: ModelProfileMetadata[]; defaultModelId: string | null };

export type Conversation = {
  modelId: string | null;
  id: string;
  title: string;
  activeRunId: string | null;
  parentConversationId: string | null;
  branchSourceMessageId: string | null;
  branchKind: BranchKind | null;
  createdAt: string;
  updatedAt: string;
};

export type ConversationListItem = Conversation & {
  matchSource?: "title" | "message";
  matchSnippet?: string | null;
};

export type RunStatus = "running" | "awaiting_approval" | "completed" | "stopped" | "failed";
export type Run = {
  id: string;
  conversationId: string;
  status: RunStatus;
  lastSeq: number;
  error: string | null;
  createdAt: string;
  retry: boolean;
  modelId: string | null;
  modelLabel: string | null;
  modelContextWindow: number | null;
  modelSupportsVision: boolean | null;
  retryOfRunId: string | null;
  completedAt: string | null;
  durationMs: number | null;
  outputTokens: number | null;
  inputTokens: number | null;
};

export type RunTraceSummary = {
  runId: string;
  modelId: string | null;
  modelLabel: string | null;
  status: RunStatus;
  error: string | null;
  stepCount: number;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  retryCount: number;
  retryOfRunId: string | null;
};

export type RunTraceSpanKind = "compaction" | "step" | "tool";
export type RunTraceSpanStatus = "running" | "awaiting_approval" | "completed" | "failed" | "stopped" | "approved" | "rejected";
export type RunTraceSpan = {
  id: number;
  kind: RunTraceSpanKind;
  status: RunTraceSpanStatus;
  startedAt: string;
  durationMs: number | null;
  stepIndex: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  finishReason: string | null;
  toolCallId: string | null;
  toolName: string | null;
  approvalWaitMs: number | null;
  error: string | null;
};

export type RunTraceAttempt = RunTraceSummary & { spans: RunTraceSpan[] };
export type RunTraceDetail = { summary: RunTraceSummary; spans: RunTraceSpan[]; priorAttempts: RunTraceAttempt[] };

export type RunEvent = { runId: string; seq: number; chunk: UIMessageChunk };

export type CompactionCheckpoint = {
  id: string;
  conversationId: string;
  runId: string;
  boundaryMessageId: string;
  boundaryPosition: number;
  coveredMessageCount: number;
  summary: string;
  summaryTokens: number;
  previousCheckpointId: string | null;
  createdAt: string;
};

export type ContextUsage = {
  inputTokens: number;
  contextWindow: number;
  threshold: number;
  calibrated: boolean;
};

export type CompactionEvent =
  | { status: "started" }
  | { status: "completed"; checkpoint: Omit<CompactionCheckpoint, "summary"> }
  | { status: "failed"; reason: string };

export type ConversationSnapshot = {
  conversation: Conversation;
  parentConversation: Pick<Conversation, "id" | "title"> | null;
  branches: Pick<Conversation, "id" | "title" | "branchSourceMessageId" | "branchKind" | "activeRunId" | "createdAt">[];
  messages: UIMessage[];
  inheritedAssistantMessageIds: string[];
  activeRun: Run | null;
  lastRun: Run | null;
  runTraces: RunTraceSummary[];
  lastSeq: number;
  prefix: RunEvent[];
  compactionCheckpoints: CompactionCheckpoint[];
  contextUsage: ContextUsage;
  lastCompaction: CompactionEvent | null;
  artifacts: ArtifactSummary[];
  approvals: Approval[];
};
