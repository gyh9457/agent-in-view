"use client";

import { useChat } from "@ai-sdk/react";
import { isCancelledError, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { generateId, type UIMessage } from "ai";
import { ArrowDown, Download, GitBranch, LoaderCircle, PanelRightOpen, Send, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { ArtifactDrawer, ArtifactPanel } from "./artifact-panel";
import { ConversationMessage } from "./conversation-message";
import { ErrorBoundary } from "./error-boundary";
import { useCompactLayout } from "./media";
import {
  conversationDraftKey, editMessageDraftKey, emptyAttachmentDraft,
  newConversationDraftKey, useWorkbench,
} from "./ui-state";
import { Button } from "@/components/ui/button";
import { isAttachmentPart, type Approval, type BranchInput, type CompactionEvent, type ContextUsage, type Conversation, type ConversationSnapshot, type Run, type RunTraceSummary } from "@/lib/conversations/contracts";
import { Shell } from "./shell";
import { api, ApiError, artifactKey, conversationKey, conversationListKey, runTraceKey } from "./api";
import { Composer, type ComposerSubmission } from "./composer";
import { ChatSendConflict, ConversationTransport } from "./chat-transport";
import { browserConnectionEnvironment, ConnectionRetriesExhausted, type ConnectionState } from "./connection-recovery";
import { useModelCatalog } from "./model-picker";
import { RunTrace } from "./run-trace";
import { McpStatusPanel, useMcpServers } from "./mcp-status-panel";
import { shouldShowAssistantWaiting } from "./ttft-state";
import { ConversationConflictContext, ConversationDeletedContext } from "./sync-context";
import { broadcastTabSync, subscribeTabSync } from "./tab-sync";
import {
  pauseReasonForRunStatus, queuedMessagePreview, shouldAutoSendQueued,
  type QueuedMessage, type QueuePauseReason,
} from "./message-queue";
import {
  collectPendingApprovals, collectToolStatuses, detectLiveAnnouncement,
  type ConversationLiveState,
} from "./live-announcements";
import {
  classifyKeyboardTarget, hasOpenDialogOrPopup, isEscapeStopShortcut,
} from "./keyboard-shortcuts";

const emptyApprovals: Approval[] = [];
const emptyQueuedMessages: QueuedMessage[] = [];
const localRuns = new Map<string, string>();

function runStarted(conversationId: string, runId?: string | null) {
  if (!runId) return;
  localRuns.set(conversationId, runId);
  broadcastTabSync({ conversationId, type: "run_started", runId });
}

function runFinished(conversationId: string, runId: string) {
  if (localRuns.get(conversationId) === runId) localRuns.delete(conversationId);
  broadcastTabSync({ conversationId, type: "run_finished", runId });
}

export function Workbench({ id, configurationHint }: { id?: string; configurationHint?: string }) {
  return <Shell conversationId={id}>{id ? <SavedConversation key={id} id={id} configurationHint={configurationHint} /> : <NewConversation configurationHint={configurationHint} />}</Shell>;
}

function NewConversation({ configurationHint }: { configurationHint?: string }) {
  const router = useRouter();
  const client = useQueryClient();
  const catalog = useModelCatalog();
  const mcpServers = useMcpServers();
  const [selection, setSelection] = useState<string | null>(null);
  const modelId = selection ?? catalog.data?.defaultModelId ?? null;
  const model = catalog.data?.models.find(({ id }) => id === modelId);
  const create = useMutation({
    mutationFn: ({ text, attachments }: ComposerSubmission) => api<Conversation>("/api/conversations", "POST", {
      firstMessage: text,
      modelId: modelId ?? undefined,
      attachmentIds: attachments.map(({ id }) => id),
    }),
    onSuccess: ({ id, activeRunId }, { onAccepted }) => {
      onAccepted();
      runStarted(id, activeRunId);
      void client.invalidateQueries({ queryKey: conversationListKey });
      router.push("/c/" + id);
    },
  });
  return <main className="new-conversation">
    <McpStatusPanel query={mcpServers} />
    <h1>新会话</h1>
    <Composer draftKey={newConversationDraftKey} send={create.mutate} busy={create.isPending || create.isSuccess}
      modelPicker={{ models: catalog.data?.models ?? [], modelId, model, onChange: setSelection, disabled: create.isPending || create.isSuccess }} />
    {(create.error || catalog.error) ? <p role="alert">{(create.error ?? catalog.error)?.message}</p>
      : configurationHint && <p role="status">{configurationHint}</p>}
  </main>;
}

function SavedConversation({ id, configurationHint }: { id: string; configurationHint?: string }) {
  const onDeleted = useContext(ConversationDeletedContext);
  const query = useQuery({
    queryKey: conversationKey(id),
    queryFn: ({ signal }) => api<ConversationSnapshot>("/api/conversations/" + id, "GET", undefined, signal),
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    retry: false,
  });
  const missing = query.error instanceof ApiError && query.error.status === 404;
  useEffect(() => {
    if (missing) onDeleted?.(id);
  }, [id, missing, onDeleted]);
  if (missing) return null;
  if (query.isError && !query.data) return <p role="alert">{query.error.message}</p>;
  if (!query.data || !query.isFetchedAfterMount) return <p role="status">正在加载会话…</p>;
  return <ConversationChat id={id} snapshot={query.data} configurationHint={configurationHint} />;
}

function savedHistory(snapshot: ConversationSnapshot) {
  // The resume transport replays the active reply from its first event.
  const activeMessageId = snapshot.activeRun?.id;
  return activeMessageId ? snapshot.messages.filter(({ id }) => id !== activeMessageId) : snapshot.messages;
}

function ContextIndicator({ usage }: { usage: ContextUsage }) {
  const { inputTokens, contextWindow, threshold, calibrated } = usage;
  const ratio = inputTokens / contextWindow;
  const format = new Intl.NumberFormat("zh-CN");
  const percent = new Intl.NumberFormat("zh-CN", { style: "percent" });
  return <div className="context-usage" role="group" aria-label="上下文占用">
    <meter aria-label="上下文窗口占用比例" max={contextWindow} high={contextWindow * threshold}
      optimum={0} value={Math.min(inputTokens, contextWindow)} />
    <span>{calibrated ? "校准" : "估算"} {format.format(inputTokens)} / {format.format(contextWindow)} Token（{percent.format(ratio)}）</span>
  </div>;
}

function ConversationChat({ id, snapshot, configurationHint }: { id: string; snapshot: ConversationSnapshot; configurationHint?: string }) {
  const client = useQueryClient();
  const router = useRouter();
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const sendingRef = useRef(false);
  const sendConflict = useRef(false);
  const catalog = useModelCatalog();
  const mcpServers = useMcpServers();
  const mcpServerNames = useMemo(
    () => new Map(mcpServers.data?.servers.map(({ id, name }) => [id, name])),
    [mcpServers.data?.servers],
  );
  const switchModel = useMutation({
    mutationFn: (modelId: string) => api<Conversation>("/api/conversations/" + id, "PATCH", { modelId }),
    onSuccess: async (conversation) => {
      broadcastTabSync({ conversationId: id, type: "conversation_updated" });
      await client.cancelQueries({ queryKey: conversationKey(id) });
      client.setQueryData<ConversationSnapshot>(conversationKey(id), (current) => {
        if (!current || current.conversation.modelId === conversation.modelId) return current;
        const profile = catalog.data?.models.find(({ id }) => id === conversation.modelId);
        return {
          ...current,
          conversation: { ...current.conversation, modelId: conversation.modelId },
          contextUsage: { ...current.contextUsage, contextWindow: profile?.contextWindow ?? current.contextUsage.contextWindow, calibrated: false },
        };
      });
      void client.invalidateQueries({ queryKey: conversationListKey });
      await client.invalidateQueries({ queryKey: conversationKey(id) });
    },
  });
  const modelId = (switchModel.isPending ? switchModel.variables : snapshot.conversation.modelId) ?? catalog.data?.defaultModelId ?? null;
  const model = catalog.data?.models.find(({ id }) => id === modelId);
  const modelUnavailable = Boolean(snapshot.conversation.modelId && catalog.data && !model);
  const modelBlocked = switchModel.isPending || Boolean(snapshot.conversation.modelId && !model);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const editDraftKey = editingMessageId ? editMessageDraftKey(id, editingMessageId) : undefined;

  function composerAtEnd() {
    const input = composerInput.current;
    input?.setSelectionRange(input.value.length, input.value.length);
    return input;
  }

  useEffect(() => {
    if (editDraftKey) return () => {
      useWorkbench.getState().updateAttachmentDraft(editDraftKey, () => emptyAttachmentDraft);
    };
  }, [editDraftKey]);

  const refreshSnapshot = useCallback(() => {
    void client.invalidateQueries({ queryKey: conversationKey(id) });
  }, [client, id]);
  const refresh = useCallback(() => {
    refreshSnapshot();
    void client.invalidateQueries({ queryKey: conversationListKey });
  }, [client, refreshSnapshot]);
  const [connectionState, setConnectionState] = useState<ConnectionState>("connected");
  const [transport] = useState(() => new ConversationTransport(id, (runId) => {
    runStarted(id, runId);
    refresh();
  }, {
    onConnectionState: setConnectionState,
    onRunFinished: (runId) => {
      if (localRuns.get(id) === runId) runFinished(id, runId);
    },
  }));
  const sync = useRef({ controller: new AbortController(), pending: false, running: false, submitting: false });
  const [recovering, setRecovering] = useState(false);
  const [liveCompaction, setLiveCompaction] = useState<{ runId?: string; event: CompactionEvent }>();
  const [explicitQueuePause, setExplicitQueuePause] = useState<QueuePauseReason>(null);
  const [queueBaselineRunId, setQueueBaselineRunId] = useState<string | undefined>(() => snapshot.lastRun?.id);
  const liveRegionRef = useRef<HTMLDivElement>(null);
  const announce = useCallback((message: string) => {
    if (liveRegionRef.current) liveRegionRef.current.textContent = message;
  }, []);
  const queuedMessages = useWorkbench((state) => state.queuedMessages[id]) ?? emptyQueuedMessages;
  const enqueueMessage = useWorkbench((state) => state.enqueueMessage);
  const removeQueuedMessage = useWorkbench((state) => state.removeQueuedMessage);
  const initialSnapshot = useRef(snapshot);
  const compact = useCompactLayout();
  const panel = useWorkbench((state) => state.panels[id]);
  const pendingPublish = snapshot.approvals.find(({ kind, status }) => kind === "publish_artifact" && status === "pending");
  const setPanel = useWorkbench((state) => state.setPanel);
  const openArtifact = useCallback((artifactId: string) => {
    setPanel(id, { open: true, artifactId, version: undefined, diff: false });
  }, [id, setPanel]);
  const branchesByMessage = useMemo(() => {
    const map = new Map<string, ConversationSnapshot["branches"]>();
    for (const child of snapshot.branches) {
      if (!child.branchSourceMessageId) continue;
      const siblings = map.get(child.branchSourceMessageId) ?? [];
      siblings.push(child);
      map.set(child.branchSourceMessageId, siblings);
    }
    return map;
  }, [snapshot.branches]);
  const approvalsByRun = useMemo(() => {
    const map = new Map<string, Approval[]>();
    for (const approval of snapshot.approvals) {
      if (!approval.runId) continue;
      const list = map.get(approval.runId) ?? [];
      list.push(approval);
      map.set(approval.runId, list);
    }
    return map;
  }, [snapshot.approvals]);
  const branch = useMutation({
    mutationFn: (input: BranchInput) => api<Conversation>("/api/conversations/" + id + "/branch", "POST", input),
    onSuccess: (conversation) => {
      setEditingMessageId(null);
      broadcastTabSync({ conversationId: id, type: "conversation_updated" });
      runStarted(conversation.id, conversation.activeRunId);
      refresh();
      router.push("/c/" + conversation.id);
    },
  });
  const branchBusy = branch.isPending || branch.isSuccess;
  const branchMutate = branch.mutate;
  const branchReset = branch.reset;
  const handleStartEdit = useCallback((message: UIMessage) => {
    branchReset();
    const attachments = message.parts.filter(isAttachmentPart).map(({ data }) => ({
      key: data.id, filename: data.filename, status: "ready" as const, attachment: data,
    }));
    useWorkbench.getState().updateAttachmentDraft(editMessageDraftKey(id, message.id), () => ({ attachments }));
    setEditingMessageId(message.id);
  }, [branchReset, id]);
  const handleCancelEdit = useCallback(() => {
    setEditingMessageId(null);
    branchReset();
  }, [branchReset]);
  const handleSubmitEdit = useCallback((sourceMessageId: string, text: string, attachmentIds: string[]) => {
    branchMutate({ kind: "edit", sourceMessageId, text, attachmentIds });
  }, [branchMutate]);
  const handleRegenerate = useCallback((sourceMessageId: string) => {
    branchMutate({ kind: "regenerate", sourceMessageId });
  }, [branchMutate]);
  const history = useMemo(() => savedHistory(snapshot), [snapshot]);
  const savedMessageIds = useMemo(() => new Set(history.map(({ id }) => id)), [history]);
  const inheritedAssistantMessageIds = useMemo(() => new Set(snapshot.inheritedAssistantMessageIds), [snapshot.inheritedAssistantMessageIds]);
  const { messages, error, status, sendMessage, resumeStream, setMessages, clearError, stop: stopChat } = useChat({
    id,
    messages: history,
    transport,
    onError: (error) => {
      if (error instanceof ChatSendConflict) sendConflict.current = true;
      else if (useWorkbench.getState().queuedMessages[id]?.length) setExplicitQueuePause("failed");
    },
    onFinish: ({ isAbort, isError }) => {
      if (useWorkbench.getState().queuedMessages[id]?.length) {
        if (isAbort) setExplicitQueuePause("stopped");
        else if (isError && !sendConflict.current) setExplicitQueuePause("failed");
      }
      if (!isAbort && !(isError && sendConflict.current)) refresh();
    },
    onData: (part) => {
      if (part.type === "data-compaction") {
        const event = part.data as CompactionEvent;
        setLiveCompaction({ runId: transport.runId, event });
        if (event.status !== "started") refreshSnapshot();
      }
      if (part.type === "data-trace") {
        const { runId } = part.data as RunTraceSummary;
        const filter = { queryKey: runTraceKey(id, runId), type: "active" as const };
        void client.cancelQueries(filter).then(() => client.invalidateQueries(filter));
      }
      if (part.type === "data-approval") refreshSnapshot();
      if (part.type === "data-artifact") {
        const { artifactId } = part.data as { artifactId: string };
        openArtifact(artifactId);
        void client.invalidateQueries({ queryKey: artifactKey(id, artifactId) });
        refreshSnapshot();
      }
    },
    experimental_throttle: 32,
  });
  const firstUser = messages.findIndex(({ role }) => role === "user");
  const lastArtifactMessage = snapshot.conversation.branchKind
    ? messages.findLast(({ parts }) => parts.some((part) => part.type === "data-artifact"))
    : messages.at(-1);
  const lastArtifactPart = lastArtifactMessage?.parts.findLast((part) => part.type === "data-artifact");
  const newestArtifact = lastArtifactPart && "data" in lastArtifactPart
    ? (lastArtifactPart.data as { artifactId: string }).artifactId : undefined;
  const preferredArtifactId = pendingPublish?.artifactId ?? newestArtifact;
  const artifactOpen = panel?.open ?? Boolean(preferredArtifactId);
  const viewport = useRef<HTMLDivElement>(null);
  const messagesContent = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showScroll, setShowScroll] = useState(false);
  const checkpoint = snapshot.compactionCheckpoints.at(-1);

  useEffect(() => {
    const runId = snapshot.lastRun?.id;
    if (!snapshot.activeRun && runId && localRuns.get(id) === runId) runFinished(id, runId);
  }, [id, snapshot.activeRun, snapshot.lastRun?.id]);

  useEffect(() => {
    if (preferredArtifactId && !useWorkbench.getState().panels[id]) {
      setPanel(id, { open: true, artifactId: preferredArtifactId });
    }
  }, [id, preferredArtifactId, setPanel]);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (element && atBottom.current) element.scrollTop = element.scrollHeight;
  }, [messages, checkpoint?.id]);

  useEffect(() => {
    const content = messagesContent.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const element = viewport.current;
      if (element && atBottom.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const stop = useMutation({
    onMutate: () => {
      if (useWorkbench.getState().queuedMessages[id]?.length) setExplicitQueuePause("stopped");
    },
    mutationFn: async () => {
      const runId = transport.activeRunId ?? snapshot.activeRun?.id;
      if (runId) await api("/api/conversations/" + id + "/stop", "POST", { runId });
      return runId;
    },
    onSuccess: (runId) => {
      if (runId) {
        runFinished(id, runId);
        refresh();
      }
    },
  });
  const drainSync = useCallback(async () => {
    const state = sync.current;
    const { signal } = state.controller;
    const canSync = () => !signal.aborted && !state.submitting &&
      document.visibilityState === "visible" && navigator.onLine;
    if (!state.pending || state.running || !canSync()) return;
    state.running = true;
    try {
      setRecovering(true);
      while (state.pending && canSync()) {
        state.pending = false;
        const queryKey = conversationKey(id);
        // An earlier request may have started before the mutation that triggered this sync.
        await client.cancelQueries({ queryKey, exact: true });
        if (!canSync()) {
          state.pending = true;
          break;
        }
        const latest = await client.fetchQuery({
          queryKey,
          queryFn: ({ signal }) => api<ConversationSnapshot>("/api/conversations/" + id, "GET", undefined, signal),
          networkMode: "always",
          retry: false,
        }).catch((error: unknown) => {
          // A newer local stream event may replace this snapshot request.
          if (isCancelledError(error)) state.pending = true;
          return null;
        });
        if (!canSync()) {
          state.pending = true;
          break;
        }
        if (!latest || (latest.activeRun && latest.activeRun.id === transport.activeRunId)) continue;
        transport.disconnect();
        await stopChat();
        if (!canSync()) {
          state.pending = true;
          break;
        }
        clearError();
        setMessages(savedHistory(latest));
        if (latest.activeRun) void resumeStream({ body: { snapshot: latest } });
      }
    } finally {
      state.running = false;
      if (!signal.aborted) setRecovering(false);
    }
  }, [clearError, client, id, resumeStream, setMessages, stopChat, transport]);
  const requestSync = useCallback(() => {
    sync.current.pending = true;
    void drainSync();
  }, [drainSync]);
  const alignAfterConflict = useCallback(() => {
    if (sync.current.controller.signal.aborted) return;
    useWorkbench.getState().setNotice("该会话已在其他标签页更新");
    requestSync();
  }, [requestSync]);

  useEffect(() => {
    const state = { controller: new AbortController(), pending: false, running: false, submitting: false };
    sync.current = state;
    const snapshot = initialSnapshot.current;
    if (snapshot.activeRun) {
      if (document.visibilityState === "visible") void resumeStream({ body: { snapshot } });
      else state.pending = true;
    }
    const unsubscribe = subscribeTabSync(({ conversationId, type }) => {
      if (conversationId === id && type !== "conversation_deleted") requestSync();
    });
    const onAvailable = () => { void drainSync(); };
    document.addEventListener("visibilitychange", onAvailable);
    window.addEventListener("focus", onAvailable);
    window.addEventListener("online", onAvailable);
    return () => {
      state.controller.abort();
      transport.disconnect();
      unsubscribe();
      document.removeEventListener("visibilitychange", onAvailable);
      window.removeEventListener("focus", onAvailable);
      window.removeEventListener("online", onAvailable);
    };
  }, [drainSync, id, requestSync, resumeStream, transport]);

  const retry = useMutation({
    mutationFn: ({ modelId }: { modelId?: string; previousMessageId?: string }) =>
      api<Run>("/api/conversations/" + id + "/retry", "POST", { modelId }),
    onMutate: () => { sync.current.submitting = true; },
    onSuccess: async (run) => {
      runStarted(id, run.id);
      void client.invalidateQueries({ queryKey: conversationListKey });
      if (sync.current.controller.signal.aborted) return;
      clearError();
      await resumeStream();
      refresh();
    },
    onSettled: () => {
      sync.current.submitting = false;
      void drainSync();
    },
  });
  const busy = status === "submitted" || status === "streaming" || retry.isPending;
  useEffect(() => {
    if (busy || !(error instanceof ConnectionRetriesExhausted)) return;
    const environment = browserConnectionEnvironment();
    if (!environment) return;
    const recover = () => {
      if (!sync.current.running && environment.isOnline()) requestSync();
    };
    environment.networkEvents.addEventListener("online", recover);
    environment.visibilityEvents.addEventListener("visibilitychange", recover);
    return () => {
      environment.networkEvents.removeEventListener("online", recover);
      environment.visibilityEvents.removeEventListener("visibilitychange", recover);
    };
  }, [busy, error, requestSync]);

  const lastMessage = messages.at(-1);
  // The previous reply remains in the transcript while the retry connects.
  const currentMessage = retry.isPending && lastMessage?.id === retry.variables?.previousMessageId
    ? undefined : lastMessage;
  const waitingForVisiblePart = shouldShowAssistantWaiting(status, retry.isPending, currentMessage);
  const [visibleReplyId, setVisibleReplyId] = useState<string | null>(null);
  if (status === "streaming" && currentMessage?.role === "assistant" && !waitingForVisiblePart && currentMessage.id !== visibleReplyId) {
    setVisibleReplyId(currentMessage.id);
  }
  // An empty reasoning part can end before the first text delta arrives.
  const showAssistantWaiting = waitingForVisiblePart && (status === "submitted" || currentMessage?.id !== visibleReplyId);
  const pendingMessageId = showAssistantWaiting && currentMessage?.role === "assistant" && !savedMessageIds.has(currentMessage.id)
    ? currentMessage.id : undefined;
  const traceByRun = useMemo(() => {
    const map = new Map((snapshot.runTraces ?? []).map((trace) => [trace.runId, trace]));
    for (const message of messages) {
      const part = message.parts.find((part) => part.type === "data-trace");
      if (part && "data" in part) {
        const trace = part.data as RunTraceSummary;
        map.set(trace.runId, trace);
      }
    }
    return map;
  }, [snapshot.runTraces, messages]);
  const messageIds = useMemo(() => new Set(messages.map(({ id }) => id)), [messages]);
  const contextUsage = switchModel.isPending && model
    ? { ...snapshot.contextUsage, contextWindow: model.contextWindow, calibrated: false }
    : snapshot.contextUsage;
  const compaction = liveCompaction && liveCompaction.runId === transport.runId
    ? liveCompaction.event
    : (!busy || snapshot.activeRun) && (!transport.runId || transport.runId === snapshot.lastRun?.id) ? snapshot.lastCompaction : null;
  const compactionNotice = compaction?.status === "started" && busy ? "正在压缩上下文"
    : compaction?.status === "failed" ? compaction.reason : null;

  const scrollToBottom = useCallback(() => {
    atBottom.current = true;
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
    setShowScroll(false);
  }, []);

  const send = useCallback(async (
    { text, attachments, onAccepted }: ComposerSubmission,
    options?: { fromQueue?: boolean },
  ) => {
    if (sendingRef.current || sync.current.running) return;
    sendingRef.current = true;
    sendConflict.current = false;
    const state = sync.current;
    state.submitting = true;
    let messageId: string | undefined;
    let accepted = false;
    try {
      messageId = generateId();
      const parts: UIMessage["parts"] = text ? [{ type: "text", text }] : [];
      for (const attachment of attachments) parts.push({ type: "data-attachment", data: attachment });
      transport.expectAcceptance(messageId, () => {
        accepted = true;
        state.submitting = false;
        onAccepted();
        void drainSync();
      });
      setLiveCompaction(undefined);
      scrollToBottom();
      await sendMessage({ id: messageId, parts }, { body: { modelId: model?.id } });
    } finally {
      sendingRef.current = false;
      state.submitting = false;
      if (messageId && !accepted) setMessages((messages) => messages.filter(({ id }) => id !== messageId));
      if (!state.controller.signal.aborted) {
        if (sendConflict.current) {
          sendConflict.current = false;
          if (!options?.fromQueue) useWorkbench.getState().persistComposerDraft(conversationDraftKey(id));
          alignAfterConflict();
        } else {
          if (!accepted && options?.fromQueue) setExplicitQueuePause("failed");
          void drainSync();
        }
      }
    }
  }, [alignAfterConflict, drainSync, id, model?.id, scrollToBottom, sendMessage, setMessages, transport]);

  const queueSubmission = useCallback(({ text, attachments, onAccepted }: ComposerSubmission) => {
    enqueueMessage(id, { id: generateId(), text, attachments });
    setExplicitQueuePause(null);
    setQueueBaselineRunId(snapshot.lastRun?.id);
    onAccepted();
    announce("消息已加入发送队列");
  }, [announce, enqueueMessage, id, snapshot.lastRun?.id]);

  const sendQueuedItem = useCallback((item: QueuedMessage) => {
    setExplicitQueuePause(null);
    setQueueBaselineRunId(snapshot.lastRun?.id);
    void send({
      text: item.text,
      attachments: item.attachments,
      onAccepted: () => removeQueuedMessage(id, item.id),
    }, { fromQueue: true });
  }, [id, removeQueuedMessage, send, snapshot.lastRun?.id]);

  const cancelQueuedItem = useCallback((itemId: string) => {
    removeQueuedMessage(id, itemId);
    if ((useWorkbench.getState().queuedMessages[id]?.length ?? 0) === 0) setExplicitQueuePause(null);
    announce("已取消排队消息");
  }, [announce, id, removeQueuedMessage]);

  const canExport = snapshot.messages.length > 0;
  const chatError = error instanceof ChatSendConflict ? undefined : error;
  const runActive = busy || Boolean(snapshot.activeRun);
  const hasPendingToolApproval = snapshot.approvals.some(({ kind, status }) => kind === "tool_action" && status === "pending");
  const derivedQueuePause = !snapshot.activeRun && queuedMessages.length > 0 && snapshot.lastRun?.id !== queueBaselineRunId
    ? pauseReasonForRunStatus(snapshot.lastRun?.status)
    : null;
  const queuePauseReason = explicitQueuePause ?? derivedQueuePause;

  useEffect(() => {
    const next = queuedMessages[0];
    if (!next) return;
    if (!shouldAutoSendQueued({
      queueLength: queuedMessages.length,
      pauseReason: queuePauseReason,
      status,
      isRetrying: retry.isPending,
      isStopping: stop.isPending,
      recovering,
      modelBlocked,
      hasActiveRun: Boolean(snapshot.activeRun),
      hasPendingToolApproval,
      hasError: Boolean(chatError),
      isSending: sendingRef.current,
      isSyncing: sync.current.running,
    })) return;
    sendQueuedItem(next);
  }, [
    chatError, hasPendingToolApproval, modelBlocked, queuePauseReason, queuedMessages,
    recovering, retry.isPending, sendQueuedItem, snapshot.activeRun, status, stop.isPending,
  ]);

  const stopMutate = stop.mutate;
  const canStopWithEscape = runActive && !stop.isPending;
  useEffect(() => {
    if (!canStopWithEscape) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isEscapeStopShortcut(event, {
        canStop: canStopWithEscape,
        hasOpenOverlay: hasOpenDialogOrPopup(),
        isEditingMessage: Boolean(editingMessageId),
        targetRole: classifyKeyboardTarget(event.target, composerInput.current),
      })) return;
      event.preventDefault();
      stopMutate();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canStopWithEscape, editingMessageId, stopMutate]);

  const liveErrorMessage = !busy
    ? (chatError?.message ?? snapshot.lastRun?.error ?? retry.error?.message ?? stop.error?.message)
    : undefined;
  const liveStateRef = useRef<ConversationLiveState | null>(null);
  useEffect(() => {
    const current: ConversationLiveState = {
      busy,
      lastRunId: snapshot.lastRun?.id,
      lastRunStatus: snapshot.lastRun?.status,
      errorMessage: liveErrorMessage,
      tools: collectToolStatuses(messages, mcpServerNames),
      pendingApprovalIds: collectPendingApprovals(snapshot.approvals),
    };
    const previous = liveStateRef.current;
    liveStateRef.current = current;
    if (!previous) return;
    const announcement = detectLiveAnnouncement(previous, current);
    if (announcement) announce(announcement);
  }, [announce, busy, liveErrorMessage, mcpServerNames, messages, snapshot.approvals, snapshot.lastRun?.id, snapshot.lastRun?.status]);

  return <ConversationConflictContext.Provider value={alignAfterConflict}><Group className="chat-layout" orientation="horizontal">
    <Panel id="conversation" minSize={compact ? 0 : "20rem"}><main className="conversation-chat">
    <div ref={liveRegionRef} className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-live-region="conversation" />
    <header className="chat-heading">
      <div className="chat-heading-title">
        <h1>{snapshot.conversation.title}</h1>
        {snapshot.parentConversation && <Link className="branch-source" href={"/c/" + snapshot.parentConversation.id}>
          <GitBranch size={14} aria-hidden="true" />分支自 {snapshot.parentConversation.title}
        </Link>}
      </div>
      <div className="chat-heading-actions">
        <McpStatusPanel query={mcpServers} />
        <Button className="conversation-export-button" variant="ghost" aria-label="导出 Markdown" disabled={!canExport} nativeButton={!canExport}
          render={canExport ? <a href={`/api/conversations/${encodeURIComponent(id)}/export`} download /> : undefined}>
          <Download size={16} aria-hidden="true" /><span>导出 Markdown</span>
        </Button>
        {snapshot.artifacts.length > 0 && !artifactOpen && <Button variant="ghost" aria-label="展开产物面板"
          onClick={() => setPanel(id, { open: true, artifactId: panel?.artifactId ?? preferredArtifactId })}><PanelRightOpen size={17} />产物</Button>}
      </div>
    </header>
    {connectionState !== "connected" && <p className="connection-status" aria-live="polite">
      {connectionState === "offline" ? "网络已断开，恢复后自动续传" : "连接中断，正在重连…"}
    </p>}
    <div className="chat-viewport" role="region" aria-label="会话消息" ref={viewport} onScroll={(event) => {
      const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
      atBottom.current = scrollHeight - scrollTop - clientHeight < 32;
      setShowScroll(!atBottom.current);
    }}>
      <div className="chat-messages" ref={messagesContent}>
        {messages.map((message, index) => message.id === pendingMessageId ? null : (
          <ConversationMessage
            key={message.id}
            conversationId={id}
            message={message}
            isSaved={savedMessageIds.has(message.id)}
            canRegenerate={firstUser >= 0 && firstUser < index}
            inherited={inheritedAssistantMessageIds.has(message.id)}
            approvals={approvalsByRun.get(message.id) ?? emptyApprovals}
            trace={traceByRun.get(message.id)}
            childrenBranches={branchesByMessage.get(message.id)}
            checkpoint={checkpoint?.boundaryMessageId === message.id ? checkpoint : undefined}
            mcpServerNames={mcpServerNames}
            branchBusy={branchBusy}
            modelBlocked={modelBlocked}
            branchError={branch.isError && branch.variables?.sourceMessageId === message.id ? branch.error.message : undefined}
            isEditing={editingMessageId === message.id}
            onStartEdit={handleStartEdit}
            onCancelEdit={handleCancelEdit}
            onSubmitEdit={handleSubmitEdit}
            onRegenerate={handleRegenerate}
            onOpenArtifact={openArtifact}
          />
        ))}
        {(() => {
          const superseded = new Set([...traceByRun.values()].map(({ retryOfRunId }) => retryOfRunId).filter((runId): runId is string => Boolean(runId)));
          const tailRunId = pendingMessageId ?? snapshot.activeRun?.id ?? snapshot.lastRun?.id;
          const orphan = tailRunId && (tailRunId === pendingMessageId || !messageIds.has(tailRunId)) && !superseded.has(tailRunId)
            ? traceByRun.get(tailRunId) : undefined;
          return orphan ? <RunTrace key={orphan.runId} conversationId={id} summary={orphan} /> : null;
        })()}
        {showAssistantWaiting && <div className="assistant-waiting" role="status">
          <LoaderCircle className="motion-safe:animate-spin" size={16} aria-hidden="true" />
          <span>正在思考…</span>
        </div>}
        {!busy && (chatError || snapshot.lastRun?.error || retry.error || stop.error) &&
          <p role="alert">{chatError?.message ?? snapshot.lastRun?.error ?? retry.error?.message ?? stop.error?.message}</p>}
        {!busy && (snapshot.lastRun?.status === "failed" || snapshot.lastRun?.status === "stopped") &&
          <Button disabled={recovering || modelBlocked || Boolean(snapshot.activeRun)}
            onClick={() => retry.mutate({ modelId: model?.id, previousMessageId: lastMessage?.id })}>重试</Button>}
        {!busy && chatError && <Button disabled={recovering} onClick={requestSync}>恢复连接</Button>}
      </div>
    </div>
    <div className="chat-footer">
      {showScroll && <Button onClick={scrollToBottom}><ArrowDown size={15} />回到底部</Button>}
      <div className="context-toolbar">
        <ContextIndicator usage={contextUsage} />
        {compactionNotice && <span className="compaction-notice" role="status">{compactionNotice}</span>}
      </div>
      {queuedMessages.length > 0 && (
        <section className="queued-messages" aria-label="待发送队列">
          <div className="queued-messages-header">
            <span>待发送队列（{queuedMessages.length}）</span>
            <span className="queued-messages-status">
              {queuePauseReason === "stopped"
                ? "当前回复已停止，排队消息已暂停"
                : queuePauseReason === "failed"
                  ? "上一轮出错，排队消息已暂停"
                  : "当前回复结束后自动发送"}
            </span>
          </div>
          <ul className="queued-messages-list">
            {queuedMessages.map((item, index) => (
              <li key={item.id} className="queued-message-item">
                <span className="queued-message-text">
                  {queuedMessagePreview(item)}
                  {item.attachments.length > 0 && item.text.trim() && (
                    <span className="queued-message-meta"> · {item.attachments.length} 个附件</span>
                  )}
                </span>
                <div className="queued-message-actions">
                  {!runActive && queuePauseReason && index === 0 && (
                    <Button
                      variant="ghost"
                      disabled={recovering || modelBlocked}
                      onClick={() => sendQueuedItem(item)}
                      aria-label="立即发送排队消息"
                    >
                      <Send size={14} aria-hidden="true" />立即发送
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    onClick={() => cancelQueuedItem(item.id)}
                    aria-label="取消排队消息"
                  >
                    <X size={14} aria-hidden="true" />取消
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Composer
        inputRef={composerInput}
        draftKey={conversationDraftKey(id)}
        busy={busy}
        blocked={recovering || modelBlocked || Boolean(snapshot.activeRun)}
        send={send}
        queue={queueSubmission}
        queueActive={runActive}
        queueDisabled={recovering || modelBlocked}
        stop={() => stop.mutate()}
        modelPicker={{
          models: catalog.data?.models ?? [], modelId, model, unavailable: modelUnavailable, onChange: switchModel.mutate,
          disabled: busy || recovering || Boolean(snapshot.activeRun) || switchModel.isPending,
        }}
      />
      {modelUnavailable && <p className="composer-model-warning" role="alert">此会话的模型已不可用，请切换到可用模型后发送或重试。</p>}
      {(switchModel.error || catalog.error) && <p role="alert">{(switchModel.error ?? catalog.error)?.message}</p>}
      {!busy && configurationHint && <p role="status">{configurationHint}</p>}
    </div>
    </main></Panel>
    {artifactOpen && !compact && <Separator className="panel-separator" aria-label="调整产物面板宽度" />}
    {artifactOpen && !compact && <Panel id="artifact" minSize="18rem" defaultSize="38%"><ErrorBoundary fallbackTitle="产物面板渲染异常" resetKey={panel?.artifactId ?? preferredArtifactId}><ArtifactPanel conversationId={id}
      artifacts={snapshot.artifacts} approvals={snapshot.approvals} preferredArtifactId={preferredArtifactId}
      onQuoted={() => requestAnimationFrame(() => composerAtEnd()?.focus())} /></ErrorBoundary></Panel>}
    {compact && <ErrorBoundary fallbackTitle="产物面板渲染异常" resetKey={panel?.artifactId ?? preferredArtifactId}><ArtifactDrawer open={artifactOpen} conversationId={id} artifacts={snapshot.artifacts}
      approvals={snapshot.approvals} preferredArtifactId={preferredArtifactId} composerAtEnd={composerAtEnd} /></ErrorBoundary>}
  </Group></ConversationConflictContext.Provider>;
}
