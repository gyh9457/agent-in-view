import { DefaultChatTransport, type ChatTransport, type UIMessage, type UIMessageChunk } from "ai";
import { isAttachmentPart, type ConversationSnapshot, type RunEvent } from "@/lib/conversations/contracts";
import { ApiError } from "./api";
import { browserConnectionEnvironment, readWithSilenceTimeout, retryConnection, type ConnectionEnvironment, type ConnectionState } from "./connection-recovery";

type Transport = ChatTransport<UIMessage>;
export class ChatSendConflict extends ApiError {
  constructor(message: string) { super(409, message); }
}

type TransportOptions = {
  silenceTimeoutMs?: number;
  environment?: ConnectionEnvironment;
  random?: () => number;
  onConnectionState?: (state: ConnectionState) => void;
  onRunFinished?: (runId: string) => void;
};

type Connection = {
  signal: AbortSignal;
  environment?: ConnectionEnvironment;
  random: () => number;
  report: (state: ConnectionState) => void;
};

function chatChunk(chunk: UIMessageChunk): UIMessageChunk {
  // The service replays trace events during recovery but keeps them out of saved assistant messages.
  return chunk.type === "data-trace" ? { ...chunk, id: "run-trace", transient: false } : chunk;
}

export class ConversationTransport implements Transport {
  readonly resumeStreamIsReplay = true;
  private subscription = new AbortController();
  private connectionGeneration = 0;
  private connectionState: ConnectionState = "connected";
  private pendingAcceptance?: { messageId: string; accept: () => void };
  private following?: { runId?: string };
  runId?: string;

  constructor(private id: string, private onRunStarted?: (runId: string) => void, private options: TransportOptions = {}) {}

  get activeRunId() { return this.following?.runId; }

  private report(state: ConnectionState) {
    if (state === this.connectionState) return;
    this.connectionState = state;
    this.options.onConnectionState?.(state);
  }

  private connection(abortSignal?: AbortSignal): Connection {
    const generation = ++this.connectionGeneration;
    const subscription = this.subscription.signal;
    return {
      signal: abortSignal ? AbortSignal.any([abortSignal, subscription]) : subscription,
      environment: this.options.environment ?? browserConnectionEnvironment(),
      random: this.options.random ?? Math.random,
      report: (state: ConnectionState) => {
        if (generation === this.connectionGeneration) this.report(state);
      },
    };
  }

  expectAcceptance(messageId: string, accept: () => void) {
    this.pendingAcceptance = { messageId, accept };
  }

  private acknowledge(messageId?: string) {
    const pending = this.pendingAcceptance;
    if (pending && pending.messageId === messageId) pending.accept();
    if (this.runId) this.onRunStarted?.(this.runId);
  }

  disconnect() {
    this.connectionGeneration++;
    this.subscription.abort();
    this.subscription = new AbortController();
    this.following = undefined;
    this.report("connected");
  }

  private transport(signal: AbortSignal) {
    return new DefaultChatTransport<UIMessage>({
      api: "/api/conversations/" + this.id + "/chat",
      fetch: async (input, init) => {
        const response = await fetch(input, { ...init, signal });
        signal.throwIfAborted();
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
    const connection = this.connection(options.abortSignal);
    const { signal } = connection;
    const transport = this.transport(signal);
    const messageId = options.messages.at(-1)?.id;
    this.runId = undefined;
    try {
      const stream = await transport.sendMessages(options);
      this.acknowledge(messageId);
      return this.follow(stream, connection, [], this.runId);
    } catch (error) {
      try {
        if (error instanceof ApiError && error.status === 409) throw new ChatSendConflict(error.message);
        if (!(error instanceof TypeError) || signal.aborted) throw error;
        if (!this.runId) {
          const snapshot = await this.recoverWhenOnline(connection);
          if (snapshot.messages.findLast((message) => message.role === "user")?.id !== messageId || !snapshot.lastRun) throw error;
          this.runId = snapshot.lastRun.id;
        }
        this.acknowledge(messageId);
        return this.follow(null, connection, [], this.runId);
      } catch (recoveryError) {
        connection.report("connected");
        throw recoveryError;
      }
    } finally {
      if (this.pendingAcceptance?.messageId === messageId) this.pendingAcceptance = undefined;
    }
  }

  async reconnectToStream(options: Parameters<Transport["reconnectToStream"]>[0]) {
    const connection = this.connection(options.abortSignal);
    try {
      const body = options.body as { snapshot?: ConversationSnapshot } | undefined;
      const snapshot = body?.snapshot ?? await this.recoverWhenOnline(connection);
      connection.signal.throwIfAborted();
      this.runId = snapshot.activeRun?.id ?? snapshot.lastRun?.id;
      if (snapshot.activeRun) return this.follow(null, connection, snapshot.prefix, snapshot.activeRun.id, snapshot.lastSeq);
      if (snapshot.lastRun) return this.follow(null, connection, [], snapshot.lastRun.id);
      connection.report("connected");
      return null;
    } catch (error) {
      connection.report("connected");
      throw error;
    }
  }

  private recoverWhenOnline({ signal, environment, report, random }: Connection): Promise<ConversationSnapshot> {
    return retryConnection(signal, environment, report, random, async (attemptSignal) => {
      const response = await fetch("/api/conversations/" + this.id, { signal: attemptSignal });
      if (!response.ok) {
        const problem = await response.json().catch(() => null);
        throw new ApiError(response.status, problem?.error ?? "无法恢复会话。");
      }
      return response.json();
    });
  }

  private follow(
    initial: ReadableStream<UIMessageChunk> | null, { signal, environment, report, random }: Connection, prefix: RunEvent[],
    initialRunId?: string, initialCursor = 0,
  ) {
    const openTransport = (attemptSignal: AbortSignal) => this.transport(attemptSignal);
    const chatId = this.id;
    const silenceTimeoutMs = this.options.silenceTimeoutMs ?? 35_000;
    const cancellation = new AbortController();
    const streamSignal = AbortSignal.any([signal, cancellation.signal]);
    const following = { runId: initialRunId };
    this.following = following;
    return new ReadableStream<UIMessageChunk>({
      start: async (controller) => {
        let runId = initialRunId;
        let cursor = initialCursor;
        try {
          for (const { chunk } of prefix) controller.enqueue(chatChunk(chunk));
          if (initial && environment?.isOnline() === false) {
            void initial.cancel().catch(() => {});
            initial = null;
          }
          await retryConnection(streamSignal, environment, report, random, async (attemptSignal, received) => {
            const connection = initial ?? await openTransport(attemptSignal).reconnectToStream({ chatId, body: { runId, afterSeq: cursor } });
            initial = null;
            if (!connection) return;
            const reader = connection.getReader();
            try {
              for (;;) {
                const { value, done } = await readWithSilenceTimeout(reader, attemptSignal, silenceTimeoutMs);
                attemptSignal.throwIfAborted();
                if (done) throw new Error("连接中断，请重新打开会话。");
                if (value.type === "data-heartbeat") {
                  received();
                  continue;
                }
                if (value.type !== "data-run-event") continue;
                const { runId: eventRunId, seq, chunk } = value.data as RunEvent;
                if (seq <= cursor) {
                  report("connected");
                  continue;
                }
                received();
                runId = eventRunId;
                cursor = seq;
                controller.enqueue(chatChunk(chunk));
                if (chunk.type === "finish") {
                  this.options.onRunFinished?.(eventRunId);
                  return;
                }
              }
            } finally {
              void reader.cancel().catch(() => {});
              reader.releaseLock();
            }
          }, () => Boolean(runId));
          if (!cancellation.signal.aborted) controller.close();
        } catch (error) {
          if (cancellation.signal.aborted) return;
          if (signal.aborted) controller.close();
          else controller.error(error);
        } finally {
          if (this.following === following) this.following = undefined;
          void initial?.cancel().catch(() => {});
          report("connected");
        }
      },
      cancel() {
        cancellation.abort();
      },
    });
  }
}
