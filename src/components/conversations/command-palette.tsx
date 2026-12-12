"use client";

import { Dialog } from "@base-ui/react/dialog";
import { BookOpen, MessageSquare, Plus, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ConversationListItem } from "@/lib/conversations/contracts";

type PaletteItem =
  | { id: string; kind: "action"; label: string; keywords: string; href: string; icon: "new" | "library" }
  | { id: string; kind: "conversation"; label: string; href: string; activeRun: boolean; current: boolean };

export function CommandPalette({
  open,
  onOpenChange,
  conversations,
  currentConversationId,
  onNavigate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversations: ConversationListItem[];
  currentConversationId?: string;
  onNavigate?: () => void;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo<PaletteItem[]>(() => {
    const normalized = query.trim().toLowerCase();
    const actions: Extract<PaletteItem, { kind: "action" }>[] = [
      { id: "action-new", kind: "action", label: "新建会话", keywords: "new create 新会话 新建", href: "/", icon: "new" },
      { id: "action-library", kind: "action", label: "打开资料库", keywords: "library 资料库", href: "/library", icon: "library" },
    ];
    const matchedActions = normalized
      ? actions.filter((item) => item.label.toLowerCase().includes(normalized) || item.keywords.toLowerCase().includes(normalized))
      : actions;
    const matchedConversations: PaletteItem[] = conversations
      .filter((conversation) => !normalized || conversation.title.toLowerCase().includes(normalized))
      .map((conversation) => ({
        id: `conv-${conversation.id}`,
        kind: "conversation",
        label: conversation.title,
        href: `/c/${conversation.id}`,
        activeRun: Boolean(conversation.activeRunId),
        current: conversation.id === currentConversationId,
      }));
    return [...matchedActions, ...matchedConversations];
  }, [conversations, currentConversationId, query]);

  const activeIndex = items.length ? Math.min(selectedIndex, items.length - 1) : -1;
  const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined;

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [open]);

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen) {
      setQuery("");
      setSelectedIndex(0);
    }
    onOpenChange(nextOpen);
  }

  function execute(item: PaletteItem) {
    handleOpenChange(false);
    onNavigate?.();
    router.push(item.href);
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="modal-backdrop" />
        <Dialog.Popup className="modal command-palette" aria-label="快捷切换与新建会话">
          <Dialog.Title className="sr-only">快捷切换与新建会话</Dialog.Title>
          <div className="command-palette-search">
            <Search size={16} aria-hidden="true" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-expanded={true}
              aria-controls="command-palette-list"
              aria-activedescendant={activeItem?.id}
              aria-label="搜索会话或操作"
              placeholder="搜索会话或输入操作…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSelectedIndex(0);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  if (items.length) setSelectedIndex((current) => (current + 1) % items.length);
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  if (items.length) setSelectedIndex((current) => (current - 1 + items.length) % items.length);
                } else if (event.key === "Enter" && activeItem) {
                  event.preventDefault();
                  execute(activeItem);
                }
              }}
            />
            <kbd className="shortcut-hint" aria-hidden="true">Esc</kbd>
          </div>
          <div id="command-palette-list" className="command-palette-list" role="listbox" aria-label="匹配结果">
            {items.length === 0 ? (
              <p className="command-palette-empty" role="status">没有匹配的会话或操作</p>
            ) : (
              items.map((item, index) => {
                const selected = index === activeIndex;
                return (
                  <button
                    key={item.id}
                    id={item.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    className="command-palette-item"
                    data-selected={selected}
                    onMouseEnter={() => setSelectedIndex(index)}
                    onClick={() => execute(item)}
                  >
                    <span className="command-palette-item-main">
                      {item.kind === "action" ? (
                        item.icon === "new" ? <Plus size={15} aria-hidden="true" /> : <BookOpen size={15} aria-hidden="true" />
                      ) : item.activeRun ? (
                        <span className="run-dot" role="img" aria-label="执行中" />
                      ) : (
                        <MessageSquare size={15} aria-hidden="true" />
                      )}
                      <span className="command-palette-item-label">{item.label}</span>
                    </span>
                    <span className="command-palette-item-meta">
                      {item.kind === "action" ? "操作" : item.current ? "当前会话" : "会话"}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
