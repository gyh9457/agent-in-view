"use client";

import { useChat } from "@ai-sdk/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { generateId, type UIMessage } from "ai";
import { ArrowDown, Download, GitBranch, PanelRightOpen } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Group, Panel, Separator } from "react-resizable-panels";
import { ArtifactDrawer, ArtifactPanel } from "./artifact-panel";
import { useCompactLayout } from "./media";
import { ToolPart } from "./tool-part";
import {
  attachmentSubmission, conversationDraftKey, editMessageDraftKey, emptyAttachmentDraft,
  newConversationDraftKey, useAttachmentDraft, useWorkbench,
} from "./ui-state";
import { Button } from "@/components/ui/button";
import { isAttachmentPart, maxMessageLength, type BranchInput, type CompactionEvent, type ContextUsage, type Conversation, type ConversationSnapshot, type RunTraceSummary } from "@/lib/conversations/contracts";
import { Shell } from "./shell";
import { api, artifactKey, conversationKey, conversationListKey, runTraceKey } from "./api";
import { Composer, type ComposerSubmission } from "./composer";
import { ConversationTransport } from "./chat-transport";
import { AttachmentCard } from "./attachment-preview";
import { AttachmentInput } from "./attachment-input";
import { useModelCatalog } from "./model-picker";
import { RunTrace } from "./run-trace";
import { McpStatusPanel, useMcpServers } from "./mcp-status-panel";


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
    onSuccess: ({ id }, { onAccepted }) => {
      onAccepted();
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
  const query = useQuery({
    queryKey: conversationKey(id),
    queryFn: () => api<ConversationSnapshot>("/api/conversations/" + id),
    refetchOnMount: "always",
    retry: false,
  });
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
  const catalog = useModelCatalog();
  const mcpServers = useMcpServers();
  const mcpServerNames = new Map(mcpServers.data?.servers.map(({ id, name }) => [id, name]));
  const switchModel = useMutation({
    mutationFn: (modelId: string) => api<Conversation>("/api/conversations/" + id, "PATCH", { modelId }),
    onSuccess: async (conversation) => {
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
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const editDraftKey = editing ? editMessageDraftKey(id, editing.id) : undefined;
  const { attachments: editAttachments } = useAttachmentDraft(editDraftKey);
  const { readyAttachments: readyEditAttachments, canSubmit: canSubmitEdit } = attachmentSubmission(editing?.text ?? "", editAttachments);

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

  function editMessage(message: UIMessage) {
    const attachments = message.parts.filter(isAttachmentPart).map(({ data }) => ({
      key: data.id, filename: data.filename, status: "ready" as const, attachment: data,
    }));
    useWorkbench.getState().updateAttachmentDraft(editMessageDraftKey(id, message.id), () => ({ attachments }));
    setEditing({ id: message.id, text: message.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n") });
  }
  const refresh = () => {
    void client.invalidateQueries({ queryKey: conversationKey(id) });
    void client.invalidateQueries({ queryKey: conversationListKey });
  };
  const [transport] = useState(() => new ConversationTransport(id, refresh));
  const [liveCompaction, setLiveCompaction] = useState<{ runId?: string; event: CompactionEvent }>();
  const initialRun = useRef(snapshot.activeRun);
  const compact = useCompactLayout();
  const panel = useWorkbench((state) => state.panels[id]);
  const pendingPublish = snapshot.approvals.find(({ kind, status }) => kind === "publish_artifact" && status === "pending");
  const setPanel = useWorkbench((state) => state.setPanel);
  function openArtifact(artifactId: string) {
    setPanel(id, { open: true, artifactId, version: undefined, diff: false });
  }
  const branchesByMessage = new Map<string, ConversationSnapshot["branches"]>();
  for (const child of snapshot.branches) {
    if (!child.branchSourceMessageId) continue;
    const siblings = branchesByMessage.get(child.branchSourceMessageId) ?? [];
    siblings.push(child);
    branchesByMessage.set(child.branchSourceMessageId, siblings);
  }
  const branch = useMutation({
    mutationFn: (input: BranchInput) => api<Conversation>("/api/conversations/" + id + "/branch", "POST", input),
    onSuccess: (conversation) => {
      setEditing(null);
      refresh();
      router.push("/c/" + conversation.id);
    },
  });
  const branchBusy = branch.isPending || branch.isSuccess;
  const history = savedHistory(snapshot);
  const savedMessageIds = new Set(history.map(({ id }) => id));
  const inheritedAssistantMessageIds = new Set(snapshot.inheritedAssistantMessageIds);
  const { messages, error, status, sendMessage, resumeStream, setMessages, clearError } = useChat({
    id,
    messages: history,
    transport,
    onFinish: refresh,
    onData: (part) => {
      if (part.type === "data-compaction") {
        const event = part.data as CompactionEvent;
        setLiveCompaction({ runId: transport.runId, event });
        if (event.status !== "started") void client.invalidateQueries({ queryKey: conversationKey(id) });
      }
      if (part.type === "data-trace") {
        const { runId } = part.data as RunTraceSummary;
        const filter = { queryKey: runTraceKey(id, runId), type: "active" as const };
        void client.cancelQueries(filter).then(() => client.invalidateQueries(filter));
      }
      if (part.type === "data-approval") void client.invalidateQueries({ queryKey: conversationKey(id) });
      if (part.type === "data-artifact") {
        const { artifactId } = part.data as { artifactId: string };
        openArtifact(artifactId);
        void client.invalidateQueries({ queryKey: artifactKey(id, artifactId) });
        void client.invalidateQueries({ queryKey: conversationKey(id) });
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
  const [opening, setOpening] = useState(Boolean(snapshot.activeRun));
  const viewport = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showScroll, setShowScroll] = useState(false);
  const checkpoint = snapshot.compactionCheckpoints.at(-1);

  useEffect(() => {
    if (preferredArtifactId && !useWorkbench.getState().panels[id]) {
      setPanel(id, { open: true, artifactId: preferredArtifactId });
    }
  }, [id, preferredArtifactId, setPanel]);

  useEffect(() => {
    let mounted = true;
    if (initialRun.current) void resumeStream().finally(() => { if (mounted) setOpening(false); });
    return () => { mounted = false; transport.disconnect(); };
  }, [resumeStream, transport]);

  useLayoutEffect(() => {
    const element = viewport.current;
    if (element && atBottom.current) element.scrollTop = element.scrollHeight;
  }, [messages, checkpoint?.id]);

  const stop = useMutation({ mutationFn: async () => {
    const runId = transport.runId ?? snapshot.activeRun?.id;
    if (runId) await api("/api/conversations/" + id + "/stop", "POST", { runId });
  } });
  const retry = useMutation({
    mutationFn: () => api("/api/conversations/" + id + "/retry", "POST", { modelId: model?.id }),
    onSuccess: async () => {
      clearError();
      await resumeStream();
      refresh();
    },
  });
  const busy = opening || status === "submitted" || status === "streaming" || retry.isPending;
  const traceByRun = new Map((snapshot.runTraces ?? []).map((trace) => [trace.runId, trace]));
  const messageIds = new Set(messages.map(({ id }) => id));
  for (const message of messages) {
    const part = message.parts.find((part) => part.type === "data-trace");
    if (part && "data" in part) {
      const trace = part.data as RunTraceSummary;
      traceByRun.set(trace.runId, trace);
    }
  }
  const contextUsage = switchModel.isPending && model
    ? { ...snapshot.contextUsage, contextWindow: model.contextWindow, calibrated: false }
    : snapshot.contextUsage;
  const compaction = liveCompaction && liveCompaction.runId === transport.runId
    ? liveCompaction.event
    : (!busy || snapshot.activeRun) && (!transport.runId || transport.runId === snapshot.lastRun?.id) ? snapshot.lastCompaction : null;
  const compactionNotice = compaction?.status === "started" && busy ? "正在压缩上下文"
    : compaction?.status === "failed" ? compaction.reason : null;

  function scrollToBottom() {
    atBottom.current = true;
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
    setShowScroll(false);
  }

  function send({ text, attachments, onAccepted }: ComposerSubmission) {
    const messageId = generateId();
    const parts: UIMessage["parts"] = text ? [{ type: "text", text }] : [];
    for (const attachment of attachments) parts.push({ type: "data-attachment", data: attachment });
    let accepted = false;
    transport.expectAcceptance(messageId, () => {
      accepted = true;
      onAccepted();
    });
    setLiveCompaction(undefined);
    scrollToBottom();
    void sendMessage({ id: messageId, parts }, { body: { modelId: model?.id } }).finally(() => {
      if (!accepted) setMessages((messages) => messages.filter(({ id }) => id !== messageId));
    });
  }

  const canExport = snapshot.messages.length > 0;
  return <Group className="chat-layout" orientation="horizontal">
    <Panel id="conversation" minSize={compact ? 0 : "20rem"}><main className="conversation-chat">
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
    <div className="chat-viewport" role="region" aria-label="会话消息" ref={viewport} onScroll={(event) => {
      const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
      atBottom.current = scrollHeight - scrollTop - clientHeight < 32;
      setShowScroll(!atBottom.current);
    }}>
      <div className="chat-messages">
        {messages.map((message, index) => {
          const children = branchesByMessage.get(message.id);
          const inherited = inheritedAssistantMessageIds.has(message.id);
          const approvals = snapshot.approvals.filter(({ runId }) => runId === message.id);
          const trace = traceByRun.get(message.id);
          return <Fragment key={message.id}><article data-role={message.role} className="chat-message">
            {inherited && message.parts.some(({ type }) => type === "data-artifact") &&
              <p className="message-provenance">历史回复沿用来源会话的版本描述</p>}
            {editDraftKey && editing?.id === message.id ? <form className="message-edit" onSubmit={(event) => {
              event.preventDefault();
              if (!branchBusy && canSubmitEdit && !modelBlocked) {
                branch.mutate({
                  kind: "edit",
                  sourceMessageId: message.id,
                  text: editing.text.trim(),
                  attachmentIds: readyEditAttachments.map(({ attachment }) => attachment.id),
                });
              }
            }}>
              <AttachmentInput draftKey={editDraftKey} disabled={branchBusy} actions={<>
                <Button type="button" disabled={branchBusy} onClick={() => { setEditing(null); branch.reset(); }}>取消</Button>
                <Button type="submit" variant="primary" disabled={branchBusy || !canSubmitEdit || modelBlocked}>发送为新分支</Button>
              </>}>
                <textarea aria-label="编辑消息" value={editing.text} disabled={branchBusy}
                  onChange={(event) => setEditing({ id: message.id, text: event.target.value })} maxLength={maxMessageLength} />
              </AttachmentInput>
            </form> : <>{message.parts.map((part, index) => {
              if (part.type === "text") return <div className="markdown" key={index}>
                <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{part.text}</ReactMarkdown>
              </div>;
              if (isAttachmentPart(part)) return <AttachmentCard key={part.data.id} attachment={part.data} />;
              return <ToolPart key={index} part={part} approvals={approvals} inherited={inherited} openArtifact={openArtifact}
                mcpServerNames={mcpServerNames} runStatus={trace?.status} />;
            })}
              {message.role === "user" && savedMessageIds.has(message.id) && <Button className="message-action" variant="ghost" disabled={branchBusy}
                onClick={() => {
                  branch.reset();
                  editMessage(message);
                }}>编辑</Button>}
              {message.role === "assistant" && savedMessageIds.has(message.id) && firstUser >= 0 && firstUser < index &&
                <Button className="message-action" variant="ghost" disabled={branchBusy || modelBlocked} onClick={() => {
                  branch.mutate({ kind: "regenerate", sourceMessageId: message.id });
                }}>重新生成</Button>}
            </>}
            {branch.isError && branch.variables?.sourceMessageId === message.id && <p role="alert">{branch.error.message}</p>}
            {children && <details className="message-branches">
              <summary>{children.length} 个分支</summary>
              <ul>{children.map((child) => <li key={child.id}><Link href={"/c/" + child.id}>{child.title}</Link></li>)}</ul>
            </details>}
            {trace && <RunTrace conversationId={id} summary={trace} />}
          </article>
          {checkpoint?.boundaryMessageId === message.id && <details key={checkpoint.id} className="compaction-boundary">
            <summary>已压缩前 {checkpoint.coveredMessageCount} 条消息</summary>
            <div className="markdown"><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{checkpoint.summary}</ReactMarkdown></div>
          </details>}
          </Fragment>;
        })}
        {(() => {
          const superseded = new Set([...traceByRun.values()].map(({ retryOfRunId }) => retryOfRunId).filter((runId): runId is string => Boolean(runId)));
          const tailRunId = snapshot.activeRun?.id ?? snapshot.lastRun?.id;
          const orphan = tailRunId && !messageIds.has(tailRunId) && !superseded.has(tailRunId) ? traceByRun.get(tailRunId) : undefined;
          return orphan ? <RunTrace key={orphan.runId} conversationId={id} summary={orphan} /> : null;
        })()}
        {!busy && (error || snapshot.lastRun?.error || retry.error || stop.error) &&
          <p role="alert">{error?.message ?? snapshot.lastRun?.error ?? retry.error?.message ?? stop.error?.message}</p>}
        {!busy && (snapshot.lastRun?.status === "failed" || snapshot.lastRun?.status === "stopped") &&
          <Button disabled={modelBlocked || Boolean(snapshot.activeRun)} onClick={() => retry.mutate()}>重试</Button>}
        {!busy && error && <Button onClick={async () => {
          clearError();
          const latest = await client.fetchQuery({
            queryKey: conversationKey(id), queryFn: () => api<ConversationSnapshot>("/api/conversations/" + id),
          }).catch(() => null);
          if (latest) {
            setMessages(savedHistory(latest));
            if (latest.activeRun) await resumeStream();
          }
        }}>恢复连接</Button>}
      </div>
    </div>
    <div className="chat-footer">
      {showScroll && <Button onClick={scrollToBottom}><ArrowDown size={15} />回到底部</Button>}
      <div className="context-toolbar">
        <ContextIndicator usage={contextUsage} />
        {compactionNotice && <span className="compaction-notice" role="status">{compactionNotice}</span>}
      </div>
      <Composer inputRef={composerInput} draftKey={conversationDraftKey(id)} busy={busy} blocked={modelBlocked || Boolean(snapshot.activeRun)} send={send} stop={() => stop.mutate()}
        modelPicker={{
          models: catalog.data?.models ?? [], modelId, model, unavailable: modelUnavailable, onChange: switchModel.mutate,
          disabled: busy || Boolean(snapshot.activeRun) || switchModel.isPending,
        }} />
      {modelUnavailable && <p className="composer-model-warning" role="alert">此会话的模型已不可用，请切换到可用模型后发送或重试。</p>}
      {(switchModel.error || catalog.error) && <p role="alert">{(switchModel.error ?? catalog.error)?.message}</p>}
      {!busy && configurationHint && <p role="status">{configurationHint}</p>}
    </div>
    </main></Panel>
    {artifactOpen && !compact && <Separator className="panel-separator" aria-label="调整产物面板宽度" />}
    {artifactOpen && !compact && <Panel id="artifact" minSize="18rem" defaultSize="38%"><ArtifactPanel conversationId={id}
      artifacts={snapshot.artifacts} approvals={snapshot.approvals} preferredArtifactId={preferredArtifactId}
      onQuoted={() => requestAnimationFrame(() => composerAtEnd()?.focus())} /></Panel>}
    {compact && <ArtifactDrawer open={artifactOpen} conversationId={id} artifacts={snapshot.artifacts}
      approvals={snapshot.approvals} preferredArtifactId={preferredArtifactId} composerAtEnd={composerAtEnd} />}
  </Group>;
}
