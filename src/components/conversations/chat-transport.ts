import { DefaultChatTransport, type ChatTransport, type UIMessage, type UIMessageChunk } from "ai";
import { isAttachmentPart, type ConversationSnapshot, type RunEvent } from "@/lib/conversations/contracts";
import { ApiError } from "./api";

type Transport = ChatTransport<UIMessage>;

function chatChunk(chunk: UIMessageChunk): UIMessageChunk {
  // The service replays trace events during recovery but keeps them out of saved assistant messages.
  return chunk.type === "data-trace" ? { ...chunk, id: "run-trace", transient: false } : chunk;
}

export class ConversationTransport implements Transport {
  readonly resumeStreamIsReplay = true;
  private subscription = new AbortController();
  private pendingAcceptance?: { messageId: string; accept: () => void };
  runId?: string;

  constructor(private id: string, private onRunStarted?: () => void) {}

  expectAcceptance(messageId: string, accept: () => void) {
    this.pendingAcceptance = { messageId, accept };
  }

  private acknowledge(messageId?: string) {
    const pending = this.pendingAcceptance;
    if (pending && pending.messageId === messageId) pending.accept();
    this.onRunStarted?.();
  }

  disconnect() {
    this.subscription.abort();
    this.subscription = new AbortController();
  }

  private transport(signal: AbortSignal) {
    return new DefaultChatTransport<UIMessage>({
      api: "/api/conversations/" + this.id + "/chat",
      fetch: async (input, init) => {
        const response = await fetch(input, { ...init, signal });
        if (response.ok) {
          this.runId = response.headers.get("X-Run-Id") ?? this.runId;
          return response;
        }
        const problem = await response.json().catch(() => null);
        throw new ApiError(response.status, problem?.error ?? "无法连接会话。");
      },
      prepareSendMessagesRequest: ({ messages, body }) => {
        const message = messages.at(-1);
        return {
          body: {
            modelId: body?.modelId,
            messageId: message?.id,
            text: message?.parts.filter((part) => part.type === "text").map((part) => part.text).join(""),
            attachmentIds: message?.parts.filter(isAttachmentPart).map(({ data }) => data.id),
          },
        };
      },
      prepareReconnectToStreamRequest: ({ body }) => ({
        api: "/api/conversations/" + this.id + "/stream?runId=" + body?.runId + "&afterSeq=" + body?.afterSeq,
      }),
    });
  }

  async sendMessages(options: Parameters<Transport["sendMessages"]>[0]) {
    const signal = this.subscription.signal;
    const transport = this.transport(signal);
    const messageId = options.messages.at(-1)?.id;
    this.runId = undefined;
    try {
      const stream = await transport.sendMessages(options);
      this.acknowledge(messageId);
      return this.follow(stream, signal, [], this.runId);
    } catch (error) {
      if (!(error instanceof TypeError) || signal.aborted) throw error;
      if (this.runId) {
        this.acknowledge(messageId);
        return this.follow(null, signal, [], this.runId);
      }
      const snapshot = await this.recoverWhenOnline(signal);
      if (snapshot.messages.findLast((message) => message.role === "user")?.id !== messageId || !snapshot.lastRun) throw error;
      this.runId = snapshot.lastRun.id;
      this.acknowledge(messageId);
      return this.follow(null, signal, [], this.runId);
    } finally {
      if (this.pendingAcceptance?.messageId === messageId) this.pendingAcceptance = undefined;
    }
  }

  async reconnectToStream(options: Parameters<Transport["reconnectToStream"]>[0]) {
    const signal = options.abortSignal
      ? AbortSignal.any([options.abortSignal, this.subscription.signal])
      : this.subscription.signal;
    const snapshot = await this.recoverWhenOnline(signal);
    this.runId = snapshot.lastRun?.id;
    if (snapshot.activeRun) return this.follow(null, signal, snapshot.prefix, snapshot.activeRun.id, snapshot.lastSeq);
    return snapshot.lastRun ? this.follow(null, signal, [], snapshot.lastRun.id, 0) : null;
  }

  private async recoverWhenOnline(signal: AbortSignal): Promise<ConversationSnapshot> {
    for (let retry = 0; ; retry++) {
      try {
        const response = await fetch("/api/conversations/" + this.id, { signal });
        if (!response.ok) {
          const problem = await response.json().catch(() => null);
          throw new ApiError(response.status, problem?.error ?? "无法恢复会话。");
        }
        return await response.json();
      } catch (error) {
        if (signal.aborted || !(error instanceof TypeError) || retry === 60) throw error;
        await new Promise((resolve) => setTimeout(resolve, 750));
      }
    }
  }

  private follow(
    initial: ReadableStream<UIMessageChunk> | null, signal: AbortSignal, prefix: RunEvent[],
    initialRunId?: string, initialCursor = 0,
  ) {
    const transport = this.transport(signal);
    const chatId = this.id;
    let reader: ReadableStreamDefaultReader<UIMessageChunk> | undefined;
    let cancelled = false;
    return new ReadableStream<UIMessageChunk>({
      async start(controller) {
        let runId = initialRunId;
        let cursor = initialCursor;
        let connection = initial;
        let retries = 0;
        try {
          for (const { chunk } of prefix) controller.enqueue(chatChunk(chunk));
          while (!signal.aborted && !cancelled) {
            try {
              connection ??= await transport.reconnectToStream({ chatId, body: { runId, afterSeq: cursor } });
              if (!connection) break;
              reader = connection.getReader();
              let finished = false;
              try {
                while (!signal.aborted && !cancelled) {
                  const { value, done } = await reader.read();
                  if (done) break;
                  if (value.type !== "data-run-event") continue;
                  const { runId: eventRunId, seq, chunk } = value.data as RunEvent;
                  if (seq <= cursor) continue;
                  runId = eventRunId;
                  cursor = seq;
                  retries = 0;
                  controller.enqueue(chatChunk(chunk));
                  if (chunk.type === "finish") { finished = true; break; }
                }
              } finally {
                await reader.cancel().catch(() => {});
                reader.releaseLock();
                reader = undefined;
                connection = null;
              }
              if (finished) break;
            } catch (error) {
              if (signal.aborted || cancelled) break;
              if (!runId || (error instanceof ApiError && error.status >= 400 && error.status < 500)) throw error;
            }
            if (!runId) throw new Error("连接中断，请重新打开会话。");
            if (++retries > 60) throw new Error("连接中断，请重新打开会话以续传。");
            await new Promise((resolve) => setTimeout(resolve, 750));
          }
          if (!cancelled) controller.close();
        } catch (error) {
          if (!cancelled) controller.error(error);
        }
      },
      async cancel() {
        cancelled = true;
        await reader?.cancel().catch(() => {});
      },
    });
  }
}
