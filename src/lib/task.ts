import type { UIMessage } from "ai";

export const scenarios = [
  { id: "happy-path", title: "审批入库", description: "生成带来源的反馈周报，确认后保存到项目资料库。" },
  { id: "user-reject", title: "拒绝审批", description: "结束审批并保留草稿和反馈引用。" },
  { id: "tool-failure", title: "工具失败", description: "保留检索和归类结果，从失败步骤继续。" },
  { id: "disconnect-resume", title: "断网续接", description: "断开一次流连接，再从原 Run 的游标继续。" },
] as const;

export type Scenario = (typeof scenarios)[number]["id"] | "live";
export type TaskStatus = "idle" | "running" | "awaiting_approval" | "approved" | "rejected" | "failed" | "interrupted";
export const stepIds = ["retrieve", "group", "draft"] as const;
export type StepId = (typeof stepIds)[number];
export const stepLabels: Record<StepId, string> = {
  retrieve: "检索反馈",
  group: "归类反馈",
  draft: "撰写周报",
};

export type Feedback = { id: string; title: string; body: string; date: string; category: string; channel: string };
export type FeedbackGroup = { category: string; ids: string[] };
export type DraftContent = { title: string; markdown: string };
export type StepOutputs = { retrieve: Feedback[]; group: FeedbackGroup[]; draft: DraftContent };
export type TaskStep = {
  [Id in StepId]: { id: Id; status: "pending" | "running" | "completed" | "failed"; outputJson?: StepOutputs[Id] }
}[StepId];

export type DraftVersion = DraftContent & { taskId: string; version: number; contentHash: string; createdAt: string };
export type ApprovalRequest = { id: string; taskId: string; status: "pending" | "approved" | "rejected"; draftVersion: number };
export type ApprovalDecision = { decision: "approve" | "reject"; draftVersion: number; contentHash: string; idempotencyKey: string };
export type LibraryDocument = DraftContent & { id: string; taskId: string; approvalId: string; draftVersion: number; contentHash: string; createdAt: string };
export type DecisionResult = { approval: ApprovalRequest; document: LibraryDocument | null };

export type TaskSnapshot = {
  id: string;
  scenario: Scenario;
  status: TaskStatus;
  activeRunId: string | null;
  lastRunId: string | null;
  lastSeq: number;
  steps: TaskStep[];
  drafts: DraftVersion[];
  approval: ApprovalRequest | null;
  document: LibraryDocument | null;
  error: string | null;
};

export type Progress = {
  seq: number;
  runId: string;
  label: string;
  detail?: string;
  kind: "tool" | "draft" | "failure";
  snapshot?: TaskSnapshot;
};
export type TaskMessage = UIMessage<unknown, { progress: Progress }>;
export type TaskRecovery = { snapshot: TaskSnapshot; messages: TaskMessage[]; lastSeq: number };
