"use client";

import { useChat } from "@ai-sdk/react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, PanelRightOpen } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Group, Panel, Separator } from "react-resizable-panels";
import { ArtifactDrawer, ArtifactPanel } from "./artifact-panel";
import { useCompactLayout } from "./media";
import { ToolPart } from "./tool-part";
import { useWorkbench } from "./ui-state";
import { Button } from "@/components/ui/button";
import type { Conversation, ConversationSnapshot } from "@/lib/conversations/contracts";
import { Shell } from "./shell";
import { api, artifactKey, conversationKey, conversationListKey } from "./api";
import { Composer } from "./composer";
import { ConversationTransport } from "./chat-transport";

export function Workbench({ id, configurationHint }: { id?: string; configurationHint?: string }) {
  return <Shell conversationId={id}>{id ? <SavedConversation key={id} id={id} configurationHint={configurationHint} /> : <NewConversation configurationHint={configurationHint} />}</Shell>;
}

function NewConversation({ configurationHint }: { configurationHint?: string }) {
  const router = useRouter();
  const client = useQueryClient();
  const create = useMutation({
    mutationFn: (text: string) => api<Conversation>("/api/conversations", "POST", { firstMessage: text }),
    onSuccess: ({ id }) => {
      void client.invalidateQueries({ queryKey: conversationListKey });
      router.push("/c/" + id);
    },
  });
  return <main className="new-conversation">
    <h1>新会话</h1>
    <Composer send={create.mutate} busy={create.isPending || create.isSuccess} />
    {create.isError ? <p role="alert">{create.error.message}</p> : configurationHint && <p role="status">{configurationHint}</p>}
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

function ConversationChat({ id, snapshot, configurationHint }: { id: string; snapshot: ConversationSnapshot; configurationHint?: string }) {
  const client = useQueryClient();
  const [transport] = useState(() => new ConversationTransport(id));
  const initialRun = useRef(snapshot.activeRun);
  const compact = useCompactLayout();
  const panel = useWorkbench((state) => state.panels[id]);
  const pendingPublish = snapshot.approvals.find(({ kind, status }) => kind === "publish_artifact" && status === "pending");
  const setPanel = useWorkbench((state) => state.setPanel);
  function openArtifact(artifactId: string) {
    setPanel(id, { open: true, artifactId, version: undefined, diff: false });
  }
  const refresh = () => {
    void client.invalidateQueries({ queryKey: conversationKey(id) });
    void client.invalidateQueries({ queryKey: conversationListKey });
  };
  const { messages, error, status, sendMessage, resumeStream, setMessages, clearError } = useChat({
    id,
    messages: snapshot.messages,
    transport,
    onFinish: refresh,
    onData: (part) => {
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
  const lastArtifactPart = messages.at(-1)?.parts.findLast((part) => part.type === "data-artifact");
  const newestArtifact = lastArtifactPart && "data" in lastArtifactPart
    ? (lastArtifactPart.data as { artifactId: string }).artifactId : undefined;
  const preferredArtifactId = pendingPublish?.artifactId ?? newestArtifact;
  const artifactOpen = panel?.open ?? Boolean(preferredArtifactId);
  const [opening, setOpening] = useState(Boolean(snapshot.activeRun));
  const viewport = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [showScroll, setShowScroll] = useState(false);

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
  }, [messages]);

  const stop = useMutation({ mutationFn: async () => {
    const runId = transport.runId ?? snapshot.activeRun?.id;
    if (runId) await api("/api/conversations/" + id + "/stop", "POST", { runId });
  } });
  const retry = useMutation({
    mutationFn: () => api("/api/conversations/" + id + "/retry", "POST"),
    onSuccess: async () => {
      clearError();
      await resumeStream();
      refresh();
    },
  });
  const busy = opening || status === "submitted" || status === "streaming" || retry.isPending;

  function scrollToBottom() {
    atBottom.current = true;
    if (viewport.current) viewport.current.scrollTop = viewport.current.scrollHeight;
    setShowScroll(false);
  }

  return <Group className="chat-layout" orientation="horizontal">
    <Panel id="conversation" minSize={compact ? 0 : "20rem"}><main className="conversation-chat">
    <header className="chat-heading">
      <h1>{snapshot.conversation.title}</h1>
      {snapshot.artifacts.length > 0 && !artifactOpen && <Button variant="ghost" aria-label="展开产物面板"
        onClick={() => setPanel(id, { open: true, artifactId: panel?.artifactId ?? preferredArtifactId })}><PanelRightOpen size={17} />产物</Button>}
    </header>
    <div className="chat-viewport" role="region" aria-label="会话消息" ref={viewport} onScroll={(event) => {
      const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
      atBottom.current = scrollHeight - scrollTop - clientHeight < 32;
      setShowScroll(!atBottom.current);
    }}>
      <div className="chat-messages">
        {messages.map((message) => <article key={message.id} data-role={message.role} className="chat-message">
          {message.parts.map((part, index) => part.type === "text" ? <div className="markdown" key={index}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{part.text}</ReactMarkdown>
          </div> : <ToolPart key={index} part={part} approvals={snapshot.approvals} openArtifact={openArtifact} />)}
        </article>)}
        {!busy && (error || snapshot.lastRun?.error || retry.error || stop.error) &&
          <p role="alert">{error?.message ?? snapshot.lastRun?.error ?? retry.error?.message ?? stop.error?.message}</p>}
        {!busy && (snapshot.lastRun?.status === "failed" || snapshot.lastRun?.status === "stopped") &&
          <Button onClick={() => retry.mutate()}>重试</Button>}
        {!busy && error && <Button onClick={async () => {
          clearError();
          const latest = await client.fetchQuery({
            queryKey: conversationKey(id), queryFn: () => api<ConversationSnapshot>("/api/conversations/" + id),
          }).catch(() => null);
          if (latest) {
            setMessages(latest.messages);
            if (latest.activeRun) await resumeStream();
          }
        }}>恢复连接</Button>}
      </div>
    </div>
    <div className="chat-footer">
      {showScroll && <Button onClick={scrollToBottom}><ArrowDown size={15} />回到底部</Button>}
      <Composer busy={busy} send={(text) => { scrollToBottom(); void sendMessage({ text }); }} stop={() => stop.mutate()} />
      {!busy && configurationHint && <p role="status">{configurationHint}</p>}
    </div>
    </main></Panel>
    {artifactOpen && !compact && <Separator className="panel-separator" aria-label="调整产物面板宽度" />}
    {artifactOpen && !compact && <Panel id="artifact" minSize="18rem" defaultSize="38%"><ArtifactPanel conversationId={id} artifacts={snapshot.artifacts} approvals={snapshot.approvals} preferredArtifactId={preferredArtifactId} /></Panel>}
    {compact && <ArtifactDrawer open={artifactOpen} conversationId={id} artifacts={snapshot.artifacts} approvals={snapshot.approvals} preferredArtifactId={preferredArtifactId} />}
  </Group>;
}
