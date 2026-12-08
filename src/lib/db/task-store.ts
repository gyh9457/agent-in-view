import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { TaskProblem } from "@/lib/problem";
import { stepIds, stepLabels } from "@/lib/task";
import type {
  ApprovalDecision, DecisionResult, DraftContent, DraftVersion, Progress, Scenario,
  StepId, StepOutputs, TaskMessage, TaskRecovery, TaskSnapshot, TaskStep,
} from "@/lib/task";
import { openDatabase } from "./connection";
import { approvals, documents, drafts, receipts, tasks } from "./schema";

type TaskRow = typeof tasks.$inferSelect;
type RunStart = { runId: string; started: boolean };

export class TaskStore {
  private readonly database;
  private readonly db;

  constructor(filename: string) {
    this.database = openDatabase(filename);
    this.db = drizzle(this.database);
  }

  close() {
    this.database.close();
  }

  createTask(scenario: Scenario): TaskSnapshot {
    const id = randomUUID();
    this.db.insert(tasks).values({
      id, scenario, status: "idle", lastSeq: 0,
      steps: stepIds.map((id) => ({ id, status: "pending" })),
      messages: [],
    }).run();
    return this.get(id).snapshot;
  }

  get(id: string): TaskRecovery {
    return this.database.transaction(() => this.recover(this.task(id)))();
  }

  listLibrary() {
    return this.db.select().from(documents).orderBy(desc(documents.createdAt), desc(documents.id)).all();
  }

  start(id: string, prompt: { id: string; text: string }): RunStart {
    return this.database.transaction(() => {
      const task = this.task(id);
      if (task.activeRunId) return { runId: task.activeRunId, started: false };
      if (task.status !== "idle") {
        if (task.lastRunId && task.messages.some((message) => message.role === "user" && message.id === prompt.id)) {
          return { runId: task.lastRunId, started: false };
        }
        throw new TaskProblem(409, "此任务已经开始。请在工作台继续操作，或创建新任务。");
      }
      const runId = randomUUID();
      const messages: TaskMessage[] = [...task.messages, {
        id: prompt.id, role: "user", parts: [{ type: "text", text: prompt.text }],
      }];
      this.update(id, { status: "running", activeRunId: runId, lastRunId: runId, messages });
      return { runId, started: true };
    }).immediate();
  }

  retry(id: string, previousRunId: string): RunStart {
    return this.database.transaction(() => {
      const task = this.task(id);
      if (task.retryOf === previousRunId && task.lastRunId) {
        return { runId: task.lastRunId, started: false };
      }
      if (task.lastRunId !== previousRunId || (task.status !== "failed" && task.status !== "interrupted")) {
        throw new TaskProblem(409, "任务状态已改变，请先刷新任务。");
      }
      const runId = randomUUID();
      const steps = task.steps.map((step): TaskStep => step.status === "completed" ? step : { id: step.id, status: "pending" });
      this.update(id, { status: "running", activeRunId: runId, lastRunId: runId, retryOf: previousRunId, error: null, steps });
      return { runId, started: true };
    }).immediate();
  }

  beginStep(id: string, runId: string, stepId: StepId) {
    return this.record(id, runId, { label: stepLabels[stepId], detail: "正在执行", kind: "tool" }, (task) => ({
      steps: this.withStep(task, { id: stepId, status: "running" }),
    }));
  }

  completeStep<Id extends Exclude<StepId, "draft">>(
    id: string, runId: string, stepId: Id, output: StepOutputs[Id], detail: string,
  ) {
    return this.record(id, runId, { label: stepLabels[stepId], detail, kind: "tool" }, (task) => ({
      steps: this.withStep(task, { id: stepId, status: "completed", outputJson: output } as TaskStep),
    }));
  }

  finishDraft(id: string, runId: string, content: DraftContent): TaskSnapshot {
    return this.record(id, runId, {
      label: "周报已生成", kind: "draft",
      detail: ["请审阅草稿并决定是否保存到资料库。", ...new Set(content.markdown.match(/\[FB-\d{3}\]/g) ?? [])].join(" "),
    }, (task) => {
      const draft = this.insertDraft(id, 1, content);
      this.db.insert(approvals).values({
        id: randomUUID(), taskId: id, status: "pending", draftVersion: draft.version,
      }).run();
      return {
        status: "awaiting_approval", activeRunId: null,
        steps: this.withStep(task, { id: "draft", status: "completed", outputJson: content }),
      };
    });
  }

  fail(id: string, runId: string, detail: string) {
    return this.endRun(id, runId, "failed", detail);
  }

  interrupt(id: string, runId: string) {
    return this.endRun(id, runId, "interrupted", "执行已中断。可从已保存的步骤继续。");
  }

  edit(id: string, expectedVersion: number, content: DraftContent): TaskRecovery {
    return this.database.transaction(() => {
      const task = this.task(id);
      const approval = this.db.select().from(approvals).where(eq(approvals.taskId, id)).get();
      if (approval?.status !== "pending") throw new TaskProblem(409, "审批已结束，草稿无法继续编辑。");
      if (approval.draftVersion !== expectedVersion) throw new TaskProblem(409, "草稿已更新，请刷新后再保存。");

      const draft = this.insertDraft(id, expectedVersion + 1, content);
      this.db.update(approvals).set({ draftVersion: draft.version }).where(eq(approvals.id, approval.id)).run();
      return this.recover(task);
    }).immediate();
  }

  decide(id: string, approvalId: string, input: ApprovalDecision): DecisionResult {
    return this.database.transaction(() => {
      const task = this.task(id);
      const approval = this.db.select().from(approvals)
        .where(and(eq(approvals.id, approvalId), eq(approvals.taskId, id))).get();
      if (!approval) throw new TaskProblem(404, "找不到审批单。");

      const fingerprint = JSON.stringify([input.decision, input.draftVersion, input.contentHash]);
      const receipt = this.db.select().from(receipts)
        .where(and(eq(receipts.approvalId, approvalId), eq(receipts.key, input.idempotencyKey))).get();
      if (receipt) {
        if (receipt.fingerprint !== fingerprint) throw new TaskProblem(409, "该幂等键已用于不同的审批参数。");
        return receipt.result;
      }

      const draft = this.db.select().from(drafts)
        .where(and(eq(drafts.taskId, id), eq(drafts.version, input.draftVersion))).get();
      if (!draft || draft.version !== approval.draftVersion || draft.contentHash !== input.contentHash) {
        throw new TaskProblem(409, "草稿版本或内容已改变，请刷新后重新确认。");
      }

      const status = input.decision === "approve" ? "approved" : "rejected";
      if (approval.status !== "pending" && approval.status !== status) {
        throw new TaskProblem(409, "此审批单已经作出其他决定。");
      }

      let document = this.db.select().from(documents).where(eq(documents.approvalId, approvalId)).get() ?? null;
      if (approval.status === "pending") {
        this.db.update(approvals).set({ status }).where(eq(approvals.id, approvalId)).run();
        this.update(task.id, { status });
        if (status === "approved") {
          document = {
            id: randomUUID(), taskId: id, approvalId, draftVersion: draft.version,
            title: draft.title, markdown: draft.markdown, contentHash: draft.contentHash,
            createdAt: new Date().toISOString(),
          };
          this.db.insert(documents).values(document).run();
        }
      }

      const result: DecisionResult = { approval: { ...approval, status }, document };
      this.db.insert(receipts).values({ approvalId, key: input.idempotencyKey, fingerprint, result }).run();
      return result;
    }).immediate();
  }

  private endRun(id: string, runId: string, status: "failed" | "interrupted", detail: string) {
    return this.record(id, runId, {
      label: status === "failed" ? "步骤执行失败" : "执行中断", detail, kind: "failure",
    }, (task) => ({
      status, activeRunId: null, error: detail,
      steps: task.steps.map((step): TaskStep => step.status === "running" ? { ...step, status: "failed" } : step),
    }));
  }

  private record(
    id: string, runId: string, input: Omit<Progress, "seq" | "runId">,
    update: (task: TaskRow) => Partial<TaskRow>,
  ): TaskSnapshot {
    return this.database.transaction(() => {
      const task = this.task(id);
      if (task.activeRunId !== runId) throw new TaskProblem(409, "执行轮次已改变。");
      const seq = task.lastSeq + 1;
      const part = { type: "data-progress" as const, id: String(seq), data: { ...input, seq, runId } };
      const previous = task.messages.at(-1);
      const messages: TaskMessage[] = previous?.id === runId
        ? [...task.messages.slice(0, -1), { ...previous, parts: [...previous.parts, part] }]
        : [...task.messages, { id: runId, role: "assistant", parts: [part] }];
      const next = { ...task, ...update(task), messages, lastSeq: seq };
      this.update(id, next);
      return this.recover(next).snapshot;
    }).immediate();
  }

  private update(id: string, patch: Partial<TaskRow>) {
    this.db.update(tasks).set(patch).where(eq(tasks.id, id)).run();
  }

  private withStep(task: TaskRow, value: TaskStep) {
    return task.steps.map((step) => step.id === value.id ? value : step);
  }

  private task(id: string): TaskRow {
    const task = this.db.select().from(tasks).where(eq(tasks.id, id)).get();
    if (!task) throw new TaskProblem(404, "找不到反馈整理任务。");
    return task;
  }

  private recover(task: TaskRow): TaskRecovery {
    const snapshot: TaskSnapshot = {
      id: task.id, scenario: task.scenario, status: task.status, activeRunId: task.activeRunId,
      lastRunId: task.lastRunId, lastSeq: task.lastSeq, steps: task.steps, error: task.error,
      drafts: this.db.select().from(drafts).where(eq(drafts.taskId, task.id)).orderBy(asc(drafts.version)).all(),
      approval: this.db.select().from(approvals).where(eq(approvals.taskId, task.id)).get() ?? null,
      document: this.db.select().from(documents).where(eq(documents.taskId, task.id)).get() ?? null,
    };
    return { snapshot, messages: task.messages, lastSeq: task.lastSeq };
  }

  private insertDraft(taskId: string, version: number, content: DraftContent): DraftVersion {
    const draft = {
      ...content, taskId, version,
      contentHash: createHash("sha256").update(JSON.stringify([content.title, content.markdown])).digest("hex"),
      createdAt: new Date().toISOString(),
    };
    this.db.insert(drafts).values(draft).run();
    return draft;
  }
}
