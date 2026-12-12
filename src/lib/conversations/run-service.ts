import { convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse, readUIMessageStream, stepCountIs, streamText, type UIMessage, type UIMessageChunk } from "ai";
import { deleteLibraryItemInput, isAttachmentPart, type ConversationSnapshot, type DecisionInput, type Run, type RunEvent } from "./contracts";
import { conversationSystem, modelStepTimeout, prepareContext, readContext } from "./compaction";
import { estimatedInput, type InputTokenCalibration } from "./context-budget";
import { expandAttachments } from "./attachment-context";
import { type getModel, isVisionRequestError, visionUnsupported } from "./model";
import { conversationTools } from "./tools";
import { defaultModelSupportsVision, type ModelProfile } from "./model-profiles";
import { RequestError } from "./http";
import { observeModelSteps } from "./trace-model";
import type { TraceResult, TraceStart } from "./trace-store";
import type { ConversationStore } from "./store";

type RunModel = Awaited<ReturnType<typeof getModel>>;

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

export class RunService {
  private active = new Map<string, ActiveRun>();

  constructor(readonly store: ConversationStore) {}

  launch(run: Run, model: RunModel | Promise<RunModel>, profile?: ModelProfile) {
    const state = { abort: new AbortController(), listeners: new Set<() => void>() };
    this.active.set(run.id, state);
    void this.execute(run, model, state, profile);
  }

  private async execute(run: Run, model: RunModel | Promise<RunModel>, state: ActiveRun, profile?: ModelProfile) {
    const { abort } = state;
    let status: "completed" | "stopped" | "failed" = "completed";
    let error: string | null = null;
    let usage: InputTokenCalibration | undefined;
    let hasImageInput = false;
    const publish = (chunk: UIMessageChunk) => {
      this.store.append(run.id, chunk);
      this.wake(state);
    };
    const startTrace = (input: TraceStart) => {
      abort.signal.throwIfAborted();
      const span = this.store.startTrace(run.id, input);
      this.wake(state);
      return span;
    };
    const updateTrace = (spanId: number, result: TraceResult) => {
      this.store.updateTrace(run.id, spanId, result);
      this.wake(state);
    };
    try {
      publish({ type: "start", messageId: run.id });
      const [{ history, system, checkpoint, text }, languageModel] = await Promise.all([
        prepareContext(this.store, run, abort.signal,
          (data) => publish({ type: "data-compaction", data, transient: true }), () => this.wake(state), profile),
        model,
      ]);
      const attachments = await expandAttachments(this.store.attachments, history, text, abort.signal);
      hasImageInput = [...attachments.values()].some(({ type }) => type === "file");
      if (hasImageInput && !(run.modelSupportsVision ?? defaultModelSupportsVision())) {
        status = "failed";
        error = visionUnsupported;
        return;
      }
      const tracedModel = observeModelSteps(languageModel, (input) => startTrace(input).id, updateTrace);
      const builtIns = conversationTools(this.store, run, (artifactId) => publish({ type: "data-artifact", data: { artifactId } }));
      const mcp = process.env.MCP_SERVERS?.trim()
        ? await (await import("@/lib/mcp/run-tools")).discoverMcpRunTools(builtIns, abort.signal)
        : undefined;
      const toolDefinitions = mcp ? { ...builtIns, ...mcp.definitions } : builtIns;
      let steps = 0;
      let resumedAfterApproval = false;
      let pendingHistory = history;
      const resolved = new Set<string>();
      while ((steps < 10 || resumedAfterApproval) && !abort.signal.aborted) {
        const budget = Math.max(1, 10 - steps);
        const prompt = resumedAfterApproval ? conversationSystem(this.store, run.conversationId, checkpoint, run.retry, run.modelContextWindow ?? undefined) : system;
        const firstRequest = steps === 0;
        resumedAfterApproval = false;
        const tools = new Map<string, number>();
        const result = streamText({
          model: tracedModel,
          tools: toolDefinitions,
          system: prompt,
          messages: await convertToModelMessages(pendingHistory, {
            ignoreIncompleteToolCalls: true,
            convertDataPart: (part) => isAttachmentPart(part) ? attachments.get(part) : undefined,
          }),
          abortSignal: abort.signal,
          stopWhen: stepCountIs(budget),
          timeout: { stepMs: modelStepTimeout },
          maxRetries: 0,
          onError: () => {},
          experimental_onToolCallStart: ({ toolCall: { toolCallId, toolName } }) => {
            tools.set(toolCallId, startTrace({ kind: "tool", toolCallId, toolName }).id);
          },
          experimental_onToolCallFinish: ({ toolCall: { toolCallId, toolName }, success, durationMs, output }) => {
            const span = tools.get(toolCallId);
            if (span === undefined) return;
            const isMcp = mcp?.metadata.has(toolName);
            const result = success && typeof output === "object" && output !== null && "status" in output ? output : null;
            const toolError = result?.status === "version_conflict" ? "产物版本已变更。"
              : isMcp && result?.status === "error" && "error" in result && typeof result.error === "string" ? result.error
              : success ? null : "工具调用失败。";
            const stopped = isMcp && !success && abort.signal.aborted;
            updateTrace(span, {
              status: stopped ? "stopped" : toolError === null ? "completed" : "failed",
              durationMs: Math.round(durationMs), error: stopped ? null : toolError,
            });
            tools.delete(toolCallId);
          },
          onStepFinish: firstRequest ? ({ stepNumber, usage: stepUsage }) => {
            if (stepNumber === 0 && stepUsage.inputTokens !== undefined) {
              usage = { inputTokens: stepUsage.inputTokens, estimatedInputTokens: estimatedInput(prompt, history, attachments) };
            }
          } : undefined,
        });
        let streamError: unknown;
        const chunks = result.toUIMessageStream({
          sendStart: false, sendFinish: false, redactToolErrors: false,
          onError: (cause) => {
            streamError = cause;
            return "An error occurred.";
          },
        });
        for await (const chunk of chunks) {
          if (chunk.type === "abort") {
            if (abort.signal.aborted) break;
            throw new Error("Model step aborted");
          }
          if (chunk.type === "error") throw streamError ?? new Error(chunk.errorText);
          if (chunk.type === "start-step") steps++;
          publish(chunk);
          if (chunk.type === "tool-input-error") {
            const span = startTrace({ kind: "tool", toolCallId: chunk.toolCallId, toolName: chunk.toolName });
            updateTrace(span.id, { status: "failed", error: "工具参数无效。" });
          }
          const target = chunk.type === "tool-input-available" ? mcp?.metadata.get(chunk.toolName) : undefined;
          if (chunk.type === "tool-input-available" && (chunk.toolName === "deleteLibraryItem" || target?.requiresApproval)) {
            const { toolCallId, toolName, input } = chunk;
            const span = startTrace({ kind: "tool", toolCallId, toolName });
            try {
              const approval = target ? this.store.requestToolApproval(run, {
                toolCallId, toolName, serverId: target.serverId, serverName: target.serverName, displayName: target.toolName, input,
              }, span.id) : this.store.requestDelete(run, toolCallId, deleteLibraryItemInput.parse(input).libraryItemId, span.id);
              publish({ type: "data-approval", data: { approvalId: approval.id } });
            } catch (error) {
              updateTrace(span.id, { status: "failed", error: "无法请求审批。" });
              publish({ type: "tool-output-error", toolCallId, errorText: error instanceof Error ? error.message : "无法请求审批。" });
              throw error;
            }
          }
          if (chunk.type === "tool-output-error") throw new Error(chunk.errorText);
        }
        if (abort.signal.aborted || !this.store.getToolApprovals(run.id).some(({ id }) => !resolved.has(id))) break;
        while (!abort.signal.aborted && this.store.getRun(run.id).status === "awaiting_approval") {
          await this.wait(state, abort.signal);
        }
        if (abort.signal.aborted) break;
        for (const approval of this.store.getToolApprovals(run.id)) {
          const { id, status, libraryItemId, toolCallId, toolName, toolServerId, toolServerName, toolDisplayName, toolInput } = approval;
          if (resolved.has(id) || !toolCallId || (status !== "approved" && status !== "rejected")) continue;
          resolved.add(id);
          if (libraryItemId) {
            publish({ type: "tool-output-available", toolCallId, output: { status, libraryItemId } });
            continue;
          }
          const target = { serverId: toolServerId, serverName: toolServerName, toolName: toolDisplayName };
          if (status === "rejected") {
            publish({ type: "tool-output-available", toolCallId, output: { ...target, status, message: "用户拒绝执行此工具。" } });
            continue;
          }
          const span = startTrace({ kind: "tool", toolCallId, toolName });
          const execute = toolName ? mcp?.approvalExecutors.get(toolName) : undefined;
          let output;
          try {
            output = execute && toolInput !== null
              ? await execute(JSON.parse(toolInput), abort.signal)
              : { ...target, status: "error" as const, code: "unavailable", error: "MCP 服务不可用。" };
            abort.signal.throwIfAborted();
          } catch (error) {
            updateTrace(span.id, abort.signal.aborted ? { status: "stopped" } : { status: "failed", error: "工具调用失败。" });
            throw error;
          }
          updateTrace(span.id, output.status === "error" ? { status: "failed", error: output.error } : { status: "completed" });
          publish({ type: "tool-output-available", toolCallId, output });
        }
        const assistant = await assistantMessage(this.store.events(run.id, 0));
        pendingHistory = assistant ? [...history, assistant] : history;
        resumedAfterApproval = steps <= 10;
      }
    } catch (cause) {
      if (!abort.signal.aborted) {
        status = "failed";
        error = hasImageInput && isVisionRequestError(cause) ? visionUnsupported : "执行中断，已保留前序结果。可以重试。";
      }
    } finally {
      if (abort.signal.aborted) status = "stopped";
      else if (status === "failed") abort.abort();
      try {
        const message = await assistantMessage(this.store.events(run.id, 0));
        this.store.finish(run, status, error, message, usage);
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

  private wait(state: ActiveRun, signal: AbortSignal, heartbeat?: { interval: number; send: () => void }) {
    if (signal.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = heartbeat && setInterval(heartbeat.send, heartbeat.interval);
      const wake = () => {
        if (timer !== undefined) clearInterval(timer);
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

  async recoverTranscript(id: string) {
    await this.reconcile(id);
    const base = this.store.recover(id);
    const message = base.prefix.length ? await assistantMessage(base.prefix) : undefined;
    return { ...base, messages: message ? [...base.messages, message] : base.messages };
  }

  async recover(id: string): Promise<ConversationSnapshot> {
    const transcript = await this.recoverTranscript(id);
    const { usage } = await readContext(this.store, id, transcript.compactionCheckpoints.at(-1), transcript.activeRun ?? undefined);
    return { ...transcript, contextUsage: usage };
  }

  async list(query?: string) {
    const conversations = this.store.list();
    const orphaned = conversations.filter(({ activeRunId }) => activeRunId && !this.active.has(activeRunId));
    if (orphaned.length) await Promise.all(orphaned.map(({ id }) => this.reconcile(id)));
    if (query) return this.store.search(query);
    return orphaned.length ? this.store.list() : conversations;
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
    const configuredInterval = Number(process.env.AGENT_IN_VIEW_SSE_HEARTBEAT_MS);
    const interval = Number.isInteger(configuredInterval) && configuredInterval > 0 && configuredInterval <= 2_147_483_647
      ? configuredInterval : 15_000;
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
            await this.wait(state, subscription.signal, {
              interval,
              send: () => {
                try {
                  writer.write({ type: "data-heartbeat", data: { ts: Date.now() } });
                } catch {
                  disconnect();
                }
              },
            });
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
