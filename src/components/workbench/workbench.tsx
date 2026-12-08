"use client";

import { useChat } from "@ai-sdk/react";
import { Tabs } from "@base-ui/react/tabs";
import { ArrowLeft, GripVertical, MessageSquare, WifiOff } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { Message } from "@/components/ai-elements/message";
import { defaultPrompt, PromptInput } from "@/components/ai-elements/prompt-input";
import { scenarios, type ApprovalDecision, type DecisionResult, type DraftContent, type TaskMessage, type TaskRecovery, type TaskSnapshot, type TaskStatus } from "@/lib/task";
import { postJson, RequestError, requestJson } from "./client-api";
import { SourceSheet } from "./source-sheet";
import { TaskPanel } from "./task-panel";
import { TaskChatTransport } from "./task-chat-transport";

const statusText: Record<TaskStatus, string> = {
  idle: "待启动", running: "执行中", awaiting_approval: "待审批", approved: "已保存",
  rejected: "已拒绝", failed: "工具失败", interrupted: "执行中断",
};

const narrowQuery = "(max-width: 760px)";
function subscribeSize(callback: () => void) {
  const media = window.matchMedia(narrowQuery);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}
function subscribeOnline(callback: () => void) {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

function shouldApply(current: TaskSnapshot, next: TaskSnapshot) {
  if (next.lastSeq !== current.lastSeq) return next.lastSeq > current.lastSeq;
  if (current.approval && current.approval.status !== "pending" && next.approval?.status === "pending") return false;
  return (next.drafts.at(-1)?.version ?? 0) >= (current.drafts.at(-1)?.version ?? 0);
}

export function Workbench({ initial, autoStart }: { initial: TaskRecovery; autoStart: boolean }) {
  const { id, scenario } = initial.snapshot;
  const base = `/api/tasks/${id}`;
  const [snapshot, setSnapshot] = useState(initial.snapshot);
  const [notice, setNotice] = useState("");
  const [connectionNotice, setConnectionNotice] = useState("");
  const [source, setSource] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [finished, setFinished] = useState(0);
  const [mobileTab, setMobileTab] = useState("chat");
  const narrow = useSyncExternalStore(subscribeSize, () => window.matchMedia(narrowQuery).matches, () => false);
  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true);
  const started = useRef(false);
  const synchronizing = useRef(false);
  const lifecycle = useRef<AbortController | null>(null);
  const actionLock = useRef(false);
  const attempts = useRef(new Map<string, string>());
  const conversationEnd = useRef<HTMLDivElement>(null);
  const taskPanelElement = useRef<HTMLDivElement>(null);
  const transport = useMemo(() => new TaskChatTransport({
    api: `${base}/chat`,
    prepareSendMessagesRequest: ({ messages }) => {
      const message = messages.at(-1);
      return {
        body: {
          messageId: message?.id,
          text: message?.parts.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n"),
        },
      };
    },
    prepareReconnectToStreamRequest: ({ body }) => {
      const query = new URLSearchParams({ afterSeq: String(body?.afterSeq ?? 0) });
      if (typeof body?.runId === "string") query.set("runId", body.runId);
      return { api: `${base}/stream?${query}` };
    },
  }), [base]);

  const { messages, setMessages, sendMessage, resumeStream, stop, status, error } = useChat<TaskMessage>({
    id,
    messages: initial.messages,
    transport,
    onData(part) {
      const next = part.type === "data-progress" ? part.data.snapshot : undefined;
      if (next) setSnapshot((current) => shouldApply(current, next) ? next : current);
    },
    onFinish() { setFinished((value) => value + 1); },
  });

  const reload = useCallback(async (signal?: AbortSignal) => {
    const recovery = await requestJson<TaskRecovery>(base, { signal });
    setSnapshot((current) => shouldApply(current, recovery.snapshot) ? recovery.snapshot : current);
    setMessages(recovery.messages);
    return recovery;
  }, [base, setMessages]);

  const synchronize = useCallback(async () => {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || !navigator.onLine || synchronizing.current) return;
    synchronizing.current = true;
    let delay = 180;
    try {
      while (!signal.aborted && navigator.onLine) {
        try {
          const recovery = await reload(signal);
          setConnectionNotice("");
          const runId = recovery.snapshot.activeRunId;
          if (signal.aborted || !runId) return;
          const parts = recovery.messages.find((message) => message.id === runId)?.parts ?? [];
          await resumeStream({
            body: { runId, afterSeq: recovery.lastSeq, recoveredParts: parts.filter((part) => part.type === "data-progress") },
          });
        } catch (cause) {
          if (signal.aborted || !navigator.onLine) return;
          if (cause instanceof RequestError && cause.status === 404) {
            setConnectionNotice(cause.message);
            return;
          }
          setConnectionNotice("暂时无法恢复任务连接，正在重试。");
        }
        if (!signal.aborted && navigator.onLine) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, delay));
          delay = Math.min(delay * 2, 2000);
        }
      }
    } finally {
      synchronizing.current = false;
    }
  }, [reload, resumeStream]);

  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!autoStart || initial.snapshot.status !== "idle" || started.current) return;
    started.current = true;
    void sendMessage({ text: defaultPrompt });
  }, [autoStart, initial.snapshot.status, sendMessage]);

  useEffect(() => {
    if (!online) {
      if (status === "submitted" || status === "streaming") void stop();
      return;
    }
    if (status === "submitted" || status === "streaming" || (!finished && !initial.snapshot.activeRunId)) return;
    // Wait for the SDK to release its previous transport before attaching again.
    const timer = window.setTimeout(() => {
      void synchronize();
    }, 160);
    return () => window.clearTimeout(timer);
  }, [finished, initial.snapshot.activeRunId, online, status, stop, synchronize]);

  useEffect(() => {
    conversationEnd.current?.scrollIntoView({ block: "nearest" });
  }, [messages, mobileTab]);

  async function taskAction(action: () => Promise<void>) {
    if (actionLock.current) return false;
    actionLock.current = true;
    setBusy(true);
    setNotice("");
    try {
      await action();
      return true;
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "操作失败，请重试。");
      if (cause instanceof RequestError && cause.status === 409) await reload().catch(() => undefined);
      return false;
    } finally {
      actionLock.current = false;
      setBusy(false);
    }
  }

  function edit(draftVersion: number, content: DraftContent) {
    return taskAction(async () => {
      const recovery = await postJson<TaskRecovery>(`${base}/draft`, { ...content, draftVersion });
      setSnapshot(recovery.snapshot);
    });
  }

  function decide(decision: ApprovalDecision["decision"]) {
    const draft = snapshot.drafts.at(-1);
    if (!draft || !snapshot.approval) return;
    const approvalId = snapshot.approval.id;
    const action = `${approvalId}:${decision}:${draft.version}:${draft.contentHash}`;
    const key = attempts.current.get(action) ?? crypto.randomUUID();
    attempts.current.set(action, key);
    void taskAction(async () => {
      await postJson<DecisionResult>(`${base}/approvals/${approvalId}`, {
        decision, draftVersion: draft.version, contentHash: draft.contentHash, idempotencyKey: key,
      });
      await reload();
    });
  }

  function retry() {
    if (!snapshot.lastRunId) return;
    const runId = snapshot.lastRunId;
    void taskAction(async () => {
      await postJson(`${base}/retry`, { runId });
      await synchronize();
    });
  }

  const phase = status === "submitted" && snapshot.status === "idle" ? "running" : snapshot.status;
  const title = scenarios.find((option) => option.id === scenario)?.title ?? "Live 反馈整理";
  const conversation = (
    <section className="panel conversation" aria-label="会话">
      <div className="panel-heading"><MessageSquare size={17} /><h2>会话</h2></div>
      <div className="conversation-scroll">
        {!messages.length && <div className="empty-box conversation-empty">发送整理请求后，任务进度会显示在这里。</div>}
        {messages.filter((message) => message.parts.length > 0).map((message) => <Message key={message.id} message={message} onSource={setSource}
          onReview={snapshot.status === "awaiting_approval" ? () => {
            if (narrow) setMobileTab("task");
            else taskPanelElement.current?.querySelector<HTMLElement>("[role=tab]")?.focus();
          } : undefined} />)}

        <div ref={conversationEnd} />
      </div>
      <PromptInput enabled={phase === "idle" && status !== "streaming" && online} submit={(text) => void sendMessage({ text })} />
    </section>
  );
  const taskPanel = <div className="task-panel-container" ref={taskPanelElement}>
    <TaskPanel snapshot={snapshot} busy={busy || !online} onSource={setSource} onEdit={edit} onDecision={decide} onRetry={retry} />
  </div>;

  return (
    <main className="workbench">
      <header className="task-heading">
        <div><Link className="back-link" href="/"><ArrowLeft size={15} />全部场景</Link><h1>{title}</h1></div>
        <span className={`status-pill status-${phase}`}><span />{statusText[phase]}</span>
      </header>
      {!online && <div className="notice" role="status"><WifiOff size={17} />网络连接中断。联网后会恢复任务进度。</div>}
      {connectionNotice && online && <div className="notice" role="status">{connectionNotice}</div>}
      {notice && <div className="notice error" role="alert">{notice}</div>}
      {error && online && phase === "idle" && <div className="notice error" role="alert">未能启动任务，请重试。</div>}
      {narrow ? (
        <Tabs.Root className="workbench-panes mobile-panes" value={mobileTab} onValueChange={setMobileTab}>
          <Tabs.List className="tab-list" aria-label="工作台视图"><Tabs.Tab value="chat">会话</Tabs.Tab><Tabs.Tab value="task">任务</Tabs.Tab></Tabs.List>
          <Tabs.Panel value="chat" keepMounted>{conversation}</Tabs.Panel>
          <Tabs.Panel value="task" keepMounted>{taskPanel}</Tabs.Panel>
        </Tabs.Root>
      ) : (
        <Group orientation="horizontal" className="workbench-panes">
          <Panel id="conversation" defaultSize="48%" minSize="27%">{conversation}</Panel>
          <Separator className="resize-handle" aria-label="调整面板宽度"><GripVertical size={16} /></Separator>
          <Panel id="task" defaultSize="52%" minSize="30%">{taskPanel}</Panel>
        </Group>
      )}
      <SourceSheet id={source} close={() => setSource(null)} />
    </main>
  );
}
