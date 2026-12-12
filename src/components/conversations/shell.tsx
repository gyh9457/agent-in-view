"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, GitBranch, MessageSquare, PanelLeftClose, PanelLeftOpen, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useDeferredValue, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CommandPalette } from "./command-palette";
import { isCommandPaletteShortcut } from "./keyboard-shortcuts";
import { useCompactLayout } from "./media";
import type { Conversation, ConversationListItem, ConversationSnapshot } from "@/lib/conversations/contracts";
import { api, conversationArtifactsKey, conversationKey, conversationListKey, conversationSearchKey, conversationSnapshotsKey, libraryKey } from "./api";
import { ConversationDeletedContext } from "./sync-context";
import { broadcastTabSync, subscribeTabSync } from "./tab-sync";
import { useWorkbench } from "./ui-state";

function conversationRows(conversations: ConversationListItem[]) {
  const ids = new Set(conversations.map(({ id }) => id));
  const children = new Map<string | null, ConversationListItem[]>();
  for (const conversation of conversations) {
    const parent = conversation.parentConversationId;
    const key = parent && ids.has(parent) ? parent : null;
    const siblings = children.get(key) ?? [];
    siblings.push(conversation);
    children.set(key, siblings);
  }

  const rows: { item: ConversationListItem; depth: number }[] = [];
  function visit(parent: string | null, depth: number) {
    for (const item of children.get(parent) ?? []) {
      rows.push({ item, depth });
      visit(item.id, depth + 1);
    }
  }
  visit(null, 0);
  return rows;
}

export function Shell({ conversationId, children }: { conversationId?: string; children: ReactNode }) {
  useEffect(() => { useWorkbench.getState().hydrateDrafts(); }, []);
  const router = useRouter();
  const client = useQueryClient();
  const [action, setAction] = useState<{ kind: "rename" | "delete"; conversation: Conversation } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const trimmedQuery = query.trim();
  const searching = Boolean(trimmedQuery);
  const deferredQuery = useDeferredValue(trimmedQuery);
  const compact = useCompactLayout();
  const sidebarOpen = useWorkbench((state) => state.sidebarOpen) ?? !compact;
  const setSidebar = useWorkbench((state) => state.setSidebar);
  const forget = useWorkbench((state) => state.forget);
  const notice = useWorkbench((state) => state.notice);
  useEffect(() => {
    if (!notice) return;
    let timer: number | undefined;
    const updateTimer = () => {
      window.clearTimeout(timer);
      timer = document.visibilityState === "visible"
        ? window.setTimeout(() => useWorkbench.getState().setNotice(null), 4_000)
        : undefined;
    };
    document.addEventListener("visibilitychange", updateTimer);
    updateTimer();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", updateTimer);
    };
  }, [notice]);
  const removeConversation = useCallback((id: string, remote = false) => {
    const artifactIds = client.getQueryData<ConversationSnapshot>(conversationKey(id))?.artifacts.map(({ id }) => id) ?? [];
    forget(id, artifactIds);
    client.removeQueries({ queryKey: conversationKey(id) });
    client.removeQueries({ queryKey: conversationArtifactsKey(id) });
    if (conversationId === id) {
      if (remote) useWorkbench.getState().setNotice("会话已在其他标签页删除");
      router.replace("/");
    }
  }, [client, conversationId, forget, router]);
  const onConversationDeleted = useCallback((id: string) => {
    removeConversation(id, true);
    void client.invalidateQueries({ queryKey: conversationListKey });
  }, [client, removeConversation]);
  useEffect(() => subscribeTabSync(({ conversationId: id, type }) => {
    if (type === "conversation_deleted") {
      onConversationDeleted(id);
      return;
    }
    void client.invalidateQueries({ queryKey: conversationListKey });
    if (type === "approval_decided") void client.invalidateQueries({ queryKey: libraryKey });
    if (type === "approval_decided" || type === "artifact_updated") {
      void client.invalidateQueries({ queryKey: conversationArtifactsKey(id) });
    }
    if (conversationId !== id) void client.invalidateQueries({ queryKey: conversationKey(id), refetchType: "none" });
  }), [client, conversationId, onConversationDeleted]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isCommandPaletteShortcut(event)) return;
      event.preventDefault();
      setPaletteOpen((current) => !current);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function closeCompactSidebar() { if (compact) setSidebar(false); }
  const list = useQuery({
    queryKey: conversationListKey,
    queryFn: ({ signal }) => api<ConversationListItem[]>("/api/conversations", "GET", undefined, signal),
    enabled: !searching || paletteOpen,
    refetchInterval: 1500,
  });
  const search = useQuery({
    queryKey: conversationSearchKey(deferredQuery),
    queryFn: ({ signal }) => api<ConversationListItem[]>(
      "/api/conversations?query=" + encodeURIComponent(deferredQuery), "GET", undefined, signal),
    enabled: searching && Boolean(deferredQuery),
    refetchInterval: 1500,
  });
  const rows = searching ? (search.data ?? []).map((item) => ({ item, depth: 0 })) : conversationRows(list.data ?? []);
  const error = searching ? search.error : list.error;
  const mutate = useMutation({
    mutationFn: ({ id, title }: { id: string; title?: string }) =>
      api("/api/conversations/" + id, title ? "PATCH" : "DELETE", title ? { title } : undefined),
    onSuccess: (_, { id, title }) => {
      if (!title) removeConversation(id);
      void client.invalidateQueries({ queryKey: conversationListKey });
      broadcastTabSync({ conversationId: id, type: title ? "conversation_updated" : "conversation_deleted" });
      void client.invalidateQueries({ queryKey: conversationSnapshotsKey });
      setAction(null);
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action) return;
    const title = new FormData(event.currentTarget).get("title");
    if (action.kind === "rename" && (typeof title !== "string" || !title.trim())) return;
    mutate.mutate({ id: action.conversation.id, title: typeof title === "string" ? title.trim() : undefined });
  }

  return <div className="workspace-shell" data-sidebar-open={sidebarOpen}>
    <aside className="conversation-sidebar" aria-label="会话侧边栏">
      <div className="sidebar-heading">
        <Link className="brand" href="/"><span className="brand-icon"><MessageSquare size={17} /></span>Agent in View</Link>
        <Button variant="ghost" onClick={() => setSidebar(false)} aria-label="收起会话侧边栏"><PanelLeftClose size={17} /></Button>
      </div>
      <Link className="button" href="/" onClick={closeCompactSidebar}><Plus size={16} />新会话</Link>
      <Link className="button button-ghost" href="/library" onClick={closeCompactSidebar}><BookOpen size={16} />资料库</Link>
      <Button variant="ghost" className="palette-trigger" aria-label="快捷切换或新建会话" onClick={() => setPaletteOpen(true)}>
        <span>快捷切换</span>
        <kbd className="shortcut-hint" aria-hidden="true">⌘K</kbd>
      </Button>
      <div className="conversation-search">
        <Search size={15} aria-hidden="true" />
        <input ref={searchInput} type="search" aria-label="搜索会话" placeholder="搜索会话" maxLength={200}
          value={query} onChange={(event) => setQuery(event.target.value)} />
        {query && <Button variant="ghost" aria-label="清除会话搜索" onClick={() => {
          setQuery("");
          searchInput.current?.focus();
        }}><X size={15} /></Button>}
      </div>
      <div className="conversation-list">
        <h2>会话</h2>
        {error && <p role="alert">{error.message}</p>}
        {searching && (search.isPending || trimmedQuery !== deferredQuery) && <p role="status">正在检索…</p>}
        {searching && trimmedQuery === deferredQuery && search.isSuccess && rows.length === 0 &&
          <p role="status">没有匹配的会话</p>}
        {rows.map(({ item, depth }) => {
          const showBranch = searching && item.parentConversationId;
          const description = [
            item.activeRunId && "running-" + item.id,
            showBranch && "branch-" + item.id,
            item.matchSnippet && "match-" + item.id,
          ].filter(Boolean).join(" ");
          return <div className="conversation-row" key={item.id}
            style={{ marginInlineStart: Math.min(depth, 3) * 12 }} data-current={conversationId === item.id}>
            <Link href={"/c/" + item.id} onClick={closeCompactSidebar} aria-current={conversationId === item.id ? "page" : undefined}
              aria-labelledby={"title-" + item.id} aria-describedby={description || undefined}>
              {item.activeRunId && <span id={"running-" + item.id} className="run-dot" role="img" aria-label="执行中" />}
              {showBranch && <GitBranch id={"branch-" + item.id} className="search-branch-icon" size={14} role="img" aria-label="分支会话" />}
              <span className="conversation-row-text">
                <span id={"title-" + item.id}>{item.title}</span>
                {item.matchSnippet && <span id={"match-" + item.id} className="conversation-match-snippet">{item.matchSnippet}</span>}
              </span>
            </Link>
            <Button variant="ghost" aria-label={"重命名 " + item.title} onClick={() => { mutate.reset(); setAction({ kind: "rename", conversation: item }); }}><Pencil size={14} /></Button>
            <Button variant="ghost" aria-label={"删除 " + item.title} onClick={() => { mutate.reset(); setAction({ kind: "delete", conversation: item }); }}><Trash2 size={14} /></Button>
          </div>;
        })}
      </div>
    </aside>
    <div className="workspace-main">
      {!sidebarOpen && <Button className="sidebar-toggle" variant="ghost" onClick={() => setSidebar(true)} aria-label="展开会话侧边栏"><PanelLeftOpen size={18} /></Button>}
      {notice && <p className="workspace-notice" aria-live="polite">{notice}</p>}
      <ConversationDeletedContext.Provider value={onConversationDeleted}>{children}</ConversationDeletedContext.Provider>
    </div>
    <CommandPalette
      open={paletteOpen}
      onOpenChange={setPaletteOpen}
      conversations={list.data ?? []}
      currentConversationId={conversationId}
      onNavigate={closeCompactSidebar}
    />
    <Dialog.Root open={Boolean(action)} onOpenChange={(open) => { if (!open) setAction(null); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Popup className="modal">
          <Dialog.Title>{action?.kind === "rename" ? "重命名会话" : "删除会话"}</Dialog.Title>
          <form onSubmit={submit}>
            {action?.kind === "rename"
              ? <input key={action.conversation.id} aria-label="会话标题" name="title" defaultValue={action.conversation.title} maxLength={120} required />
              : <Dialog.Description>确定删除「{action?.conversation.title}」？会话消息和产物将被删除。</Dialog.Description>}
            {mutate.isError && <p role="alert">{mutate.error.message}</p>}
            <div className="actions"><Dialog.Close render={<Button />}>取消</Dialog.Close><Button variant="primary" type="submit" disabled={mutate.isPending}>{action?.kind === "rename" ? "保存标题" : "确认删除"}</Button></div>
          </form>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  </div>;
}
