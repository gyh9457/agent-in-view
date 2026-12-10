import { convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse, readUIMessageStream, stepCountIs, streamText, type LanguageModel, type UIMessage, type UIMessageChunk } from "ai";
import { deleteLibraryItemInput, type ConversationSnapshot, type DecisionInput, type Run, type RunEvent } from "./contracts";
import { conversationTools } from "./tools";
import { RequestError } from "./http";
import type { ConversationStore } from "./store";

type ActiveRun = { abort: AbortController; listeners: Set<() => void> };

function assemble(events: RunEvent[]) {
  const stream = new ReadableStream<UIMessageChunk>({
    start(controller) {
      for (const event of events) controller.enqueue(event.chunk);
      controller.close();
    },
  });
  return readUIMessageStream({ stream });
}

async function assistantMessage(events: RunEvent[]) {
  let result: UIMessage | undefined;
  for await (const message of assemble(events)) result = message;
  return result;
}

function modelHistory(messages: UIMessage[]) {
  return messages.filter((message) => message.parts.length > 0).map((message) => ({
    ...message,
    parts: message.parts.filter((part) => !("state" in part) ||
      !part.type.startsWith("tool-") ||
      ["output-available", "output-error", "output-denied"].includes(part.state ?? "")),
  })).filter((message) => message.parts.length > 0);
}

export class RunService {
  private active = new Map<string, ActiveRun>();

  constructor(readonly store: ConversationStore) {}

  launch(run: Run, model: LanguageModel) {
    const state = { abort: new AbortController(), listeners: new Set<() => void>() };
    this.active.set(run.id, state);
    void this.execute(run, model, state);
  }

  private async execute(run: Run, model: LanguageModel, state: ActiveRun) {
    const { abort } = state;
    let status: "completed" | "stopped" | "failed" = "completed";
    let error: string | null = null;
    const publish = (chunk: UIMessageChunk) => {
      this.store.append(run.id, chunk);
      this.wake(state);
    };
    try {
      publish({ type: "start", messageId: run.id });
      const { branchKind } = this.store.getConversation(run.conversationId);
      const history = modelHistory(this.store.recentMessages(run.conversationId));
      let steps = 0;
      let resumedAfterApproval = false;
      let pendingHistory = history;
      while ((steps < 10 || resumedAfterApproval) && !abort.signal.aborted) {
        const budget = Math.max(1, 10 - steps);
        resumedAfterApproval = false;
        const resolved = new Set(this.store.getToolApprovals(run.id).map(({ id }) => id));
        const result = streamText({
          model,
          tools: conversationTools(this.store, run, (artifactId) => publish({ type: "data-artifact", data: { artifactId } })),
          system: "你是本地工作台中的协作助手。使用用户的语言回复。按需创建和更新产物。当前产物目录：" +
            JSON.stringify(this.store.listArtifacts(run.conversationId)) +
            (branchKind ? "\n这是分支会话。产物副本从 v1 起独立编号。更新时以当前产物目录中的 ID 和版本为准，历史工具调用的版本仅供参考。" : "") +
            (run.retry ? "\n这是用户发起的重试。沿用历史中已完成的结果与已有产物，从失败处继续，避免重复副作用。" : ""),
          messages: await convertToModelMessages(pendingHistory, { ignoreIncompleteToolCalls: true }),
          abortSignal: abort.signal,
          stopWhen: stepCountIs(budget),
          timeout: { stepMs: 90_000 },
          maxRetries: 0,
          onError: () => {},
        });
        for await (const chunk of result.toUIMessageStream({ sendStart: false, sendFinish: false })) {
          if (chunk.type === "abort") {
            if (abort.signal.aborted) break;
            throw new Error("Model step aborted");
          }
          if (chunk.type === "error") throw new Error(chunk.errorText);
          if (chunk.type === "start-step") steps++;
          publish(chunk);
          if (chunk.type === "tool-input-available" && chunk.toolName === "deleteLibraryItem") {
            try {
              const { libraryItemId } = deleteLibraryItemInput.parse(chunk.input);
              const approval = this.store.requestDelete(run, chunk.toolCallId, libraryItemId);
              publish({ type: "data-approval", data: { approvalId: approval.id } });
            } catch (error) {
              publish({ type: "tool-output-error", toolCallId: chunk.toolCallId, errorText: error instanceof Error ? error.message : "无法请求审批。" });
              throw error;
            }
          }
          if (chunk.type === "tool-output-error") throw new Error(chunk.errorText);
        }
        const requested = this.store.getToolApprovals(run.id).filter(({ id }) => !resolved.has(id));
        if (!requested.length || abort.signal.aborted) break;
        while (!abort.signal.aborted && this.store.getRun(run.id).status === "awaiting_approval") {
          await this.wait(state, abort.signal);
        }
        if (abort.signal.aborted) break;
        for (const approval of this.store.getToolApprovals(run.id)) {
          if (resolved.has(approval.id) || !approval.toolCallId) continue;
          publish({
            type: "tool-output-available", toolCallId: approval.toolCallId,
            output: { status: approval.status, libraryItemId: approval.libraryItemId },
          });
        }
        const assistant = await assistantMessage(this.store.events(run.id, 0));
        pendingHistory = assistant ? [...history, assistant].slice(-20) : history;
        resumedAfterApproval = steps <= 10;
      }
    } catch {
      if (!abort.signal.aborted) {
        status = "failed";
        error = "执行中断，已保留前序结果。可以重试。";
      }
    } finally {
      if (abort.signal.aborted) status = "stopped";
      else if (status === "failed") abort.abort();
      try {
        const message = await assistantMessage(this.store.events(run.id, 0));
        this.store.finish(run, status, error, message);
      } catch (finishError) {
        console.error("Could not save run", finishError);
        this.store.finish(run, "failed", "无法保存此次执行，可以重试。");
      } finally {
        this.active.delete(run.id);
        this.wake(state);
      }
    }
  }

  private wake(state: ActiveRun) {
    for (const listener of state.listeners) listener();
  }

  private wait(state: ActiveRun, signal: AbortSignal) {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const wake = () => {
        state.listeners.delete(wake);
        signal.removeEventListener("abort", wake);
        resolve();
      };
      state.listeners.add(wake);
      signal.addEventListener("abort", wake, { once: true });
    });
  }

  async decide(conversationId: string, approvalId: string, input: DecisionInput) {
    await this.reconcile(conversationId);
    const result = this.store.decide(conversationId, approvalId, input);
    const activeRunId = this.store.getConversation(conversationId).activeRunId;
    const state = activeRunId ? this.active.get(activeRunId) : undefined;
    if (state) this.wake(state);
    return result;
  }

  async reconcile(id: string) {
    const conversation = this.store.getConversation(id);
    const activeRunId = conversation.activeRunId;
    if (!activeRunId || this.active.has(activeRunId)) return;
    const orphan = this.store.getRun(activeRunId);
    const partial = await assistantMessage(this.store.events(orphan.id, 0));
    this.store.finish(orphan, "failed", "服务已重启。已保留此次执行的结果，可以重试。", partial);
  }

  async recover(id: string): Promise<ConversationSnapshot> {
    await this.reconcile(id);
    const base = this.store.recover(id);
    const message = base.prefix.length ? await assistantMessage(base.prefix) : undefined;
    return { ...base, messages: message ? [...base.messages, message] : base.messages };
  }

  async list() {
    const conversations = this.store.list();
    const orphaned = conversations.filter(({ activeRunId }) => activeRunId && !this.active.has(activeRunId));
    if (orphaned.length === 0) return conversations;
    await Promise.all(orphaned.map(({ id }) => this.reconcile(id)));
    return this.store.list();
  }

  async stop(id: string, runId: string) {
    await this.reconcile(id);
    const conversation = this.store.getConversation(id);
    if (!conversation.activeRunId) return;
    if (conversation.activeRunId !== runId) throw new RequestError(409, "会话已经进入另一个执行轮次。");
    this.active.get(runId)?.abort.abort();
  }

  stream(id: string, runId: string, afterSeq: number, signal: AbortSignal) {
    const run = this.store.getRun(runId);
    if (run.conversationId !== id) throw new RequestError(404, "找不到此执行轮次。");
    if (afterSeq > run.lastSeq) throw new RequestError(409, "执行轮次游标无效。");
    const subscription = new AbortController();
    const disconnect = () => subscription.abort();
    signal.addEventListener("abort", disconnect, { once: true });
    if (signal.aborted) disconnect();
    const messageStream = createUIMessageStream({
      execute: async ({ writer }) => {
        let cursor = afterSeq;
        try {
          while (!subscription.signal.aborted) {
            for (const event of this.store.events(runId, cursor)) {
              writer.write({ type: "data-run-event", data: event });
              cursor = event.seq;
            }
            const state = this.active.get(runId);
            if (!state) break;
            await this.wait(state, subscription.signal);
          }
        } finally {
          signal.removeEventListener("abort", disconnect);
        }
      },
    });
    const reader = messageStream.getReader();
    const cancellable = new ReadableStream<UIMessageChunk>({
      async pull(controller) {
        const { value, done } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      async cancel() {
        disconnect();
        await reader.cancel();
      },
    });
    return createUIMessageStreamResponse({ stream: cancellable, headers: { "X-Run-Id": runId } });
  }
}
