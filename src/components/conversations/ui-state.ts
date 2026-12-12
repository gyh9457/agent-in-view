import { create } from "zustand";
import { hasMessageContent, type AttachmentReference } from "@/lib/conversations/contracts";
import { appendArtifactQuote, type ArtifactQuote } from "./artifact-quote";
import { createDraftStorage } from "./draft-storage";
import type { QueuedMessage } from "./message-queue";

export type EditDraft = { title: string; content: string; baseVersion: number };
export type DraftAttachment = { key: string; filename: string } & (
  | { status: "uploading" }
  | { status: "ready"; attachment: AttachmentReference }
  | { status: "failed"; error: string }
);
export type AttachmentDraft = { attachments: DraftAttachment[]; error?: string };
export const emptyAttachmentDraft: AttachmentDraft = { attachments: [] };

export const newConversationDraftKey = "__new__";
export const conversationDraftKey = (conversationId: string) => conversationId;
export const editMessageDraftKey = (conversationId: string, messageId: string) => `edit:${conversationId}:${messageId}`;

export function attachmentSubmission(text: string, attachments: DraftAttachment[]) {
  const readyAttachments = attachments.filter((attachment) => attachment.status === "ready");
  return {
    readyAttachments,
    canSubmit: readyAttachments.length === attachments.length && hasMessageContent(text, readyAttachments.length),
  };
}

type PanelView = { open: boolean; artifactId?: string; version?: number; diff?: boolean; diffBase?: number };
type OwnedEditDraft = EditDraft & { conversationId: string };
type WorkbenchState = {
  notice: string | null;
  setNotice: (notice: string | null) => void;
  hydrateDrafts: () => void;
  sidebarOpen: boolean | null;
  setSidebar: (open: boolean) => void;
  panels: Record<string, PanelView>;
  setPanel: (conversationId: string, panel: Partial<PanelView>) => void;
  drafts: Record<string, OwnedEditDraft | undefined>;
  setDraft: (artifactId: string, draft?: OwnedEditDraft) => void;
  composerText: Record<string, string | undefined>;
  setComposerText: (key: string, text: string) => void;
  persistComposerDraft: (key: string) => void;
  quoteArtifact: (conversationId: string, quote: ArtifactQuote) => boolean;
  attachmentDrafts: Record<string, AttachmentDraft | undefined>;
  updateAttachmentDraft: (key: string, update: (draft: AttachmentDraft) => AttachmentDraft) => void;
  queuedMessages: Record<string, QueuedMessage[] | undefined>;
  enqueueMessage: (conversationId: string, message: QueuedMessage) => void;
  removeQueuedMessage: (conversationId: string, messageId: string) => void;
  clearQueuedMessages: (conversationId: string) => void;
  forget: (conversationId: string, artifactIds: string[]) => void;
};

const persistence = createDraftStorage(() => typeof window === "undefined" ? undefined : window.localStorage);
let draftsHydrated = false;

export const useWorkbench = create<WorkbenchState>((set, get) => ({
  notice: null,
  setNotice: (notice) => set({ notice }),
  hydrateDrafts: () => {
    if (draftsHydrated || typeof window === "undefined") return;
    draftsHydrated = true;
    const { drafts, composerText, attachmentDrafts } = get();
    const restored = { drafts: { ...drafts }, composerText: { ...composerText }, attachmentDrafts: { ...attachmentDrafts } };
    for (const entry of persistence.hydrate()) {
      switch (entry.kind) {
        case "artifact":
          restored.drafts[entry.key] = { ...entry.value, conversationId: entry.conversationId };
          break;
        case "composer":
          restored.composerText[entry.key] = entry.value;
          break;
        case "attachments":
          restored.attachmentDrafts[entry.key] = entry.value;
          break;
      }
    }
    set(restored);
  },
  sidebarOpen: null,
  setSidebar: (open) => set({ sidebarOpen: open }),
  panels: {},
  setPanel: (id, patch) => set((state) => ({
    panels: { ...state.panels, [id]: { ...(state.panels[id] ?? { open: false }), ...patch } },
  })),
  drafts: {},
  setDraft: (id, draft) => {
    get().hydrateDrafts();
    set((state) => {
      const drafts = { ...state.drafts };
      if (draft) drafts[id] = draft;
      else delete drafts[id];
      return { drafts };
    });
    persistence.save({ kind: "artifact", key: id, value: draft });
  },
  composerText: {},
  setComposerText: (key, text) => {
    get().hydrateDrafts();
    set((state) => {
      const composerText = { ...state.composerText };
      if (text) composerText[key] = text;
      else delete composerText[key];
      return { composerText };
    });
    persistence.save({ kind: "composer", key, value: text });
  },
  persistComposerDraft: (key) => {
    const { composerText, attachmentDrafts } = get();
    const text = composerText[key];
    const draft = attachmentDrafts[key];
    if (text) persistence.save({ kind: "composer", key, value: text });
    if (draft) persistence.save({ kind: "attachments", key, value: draft });
  },
  quoteArtifact: (conversationId, quote) => {
    get().hydrateDrafts();
    const key = conversationDraftKey(conversationId);
    const { composerText, setComposerText } = get();
    const existing = composerText[key] ?? "";
    const next = appendArtifactQuote(existing, quote);
    if (next === existing) return false;
    setComposerText(key, next);
    return true;
  },
  attachmentDrafts: {},
  updateAttachmentDraft: (key, update) => {
    get().hydrateDrafts();
    const previous = get().attachmentDrafts[key] ?? emptyAttachmentDraft;
    const draft = update(previous);
    if (draft === previous) return;
    set((state) => {
      const attachmentDrafts = { ...state.attachmentDrafts };
      if (draft.attachments.length || draft.error) attachmentDrafts[key] = draft;
      else delete attachmentDrafts[key];
      return { attachmentDrafts };
    });
    persistence.save({ kind: "attachments", key, value: draft });
  },
  queuedMessages: {},
  enqueueMessage: (conversationId, message) => set((state) => ({
    queuedMessages: {
      ...state.queuedMessages,
      [conversationId]: [...(state.queuedMessages[conversationId] ?? []), message],
    },
  })),
  removeQueuedMessage: (conversationId, messageId) => set((state) => {
    const current = state.queuedMessages[conversationId];
    if (!current) return state;
    const next = current.filter(({ id }) => id !== messageId);
    const queuedMessages = { ...state.queuedMessages };
    if (next.length) queuedMessages[conversationId] = next;
    else delete queuedMessages[conversationId];
    return { queuedMessages };
  }),
  clearQueuedMessages: (conversationId) => set((state) => {
    if (!state.queuedMessages[conversationId]) return state;
    const queuedMessages = { ...state.queuedMessages };
    delete queuedMessages[conversationId];
    return { queuedMessages };
  }),
  forget: (id, artifactIds) => {
    get().hydrateDrafts();
    set((state) => {
      const panels = { ...state.panels };
      const drafts = { ...state.drafts };
      const composerText = { ...state.composerText };
      const attachmentDrafts = { ...state.attachmentDrafts };
      const queuedMessages = { ...state.queuedMessages };
      delete panels[id];
      const key = conversationDraftKey(id);
      delete composerText[key];
      delete attachmentDrafts[key];
      delete queuedMessages[id];
      const editPrefix = editMessageDraftKey(id, "");
      for (const draftKey of Object.keys(attachmentDrafts)) {
        if (draftKey.startsWith(editPrefix)) delete attachmentDrafts[draftKey];
      }
      for (const [artifactId, draft] of Object.entries(drafts)) {
        if (draft?.conversationId === id || artifactIds.includes(artifactId)) delete drafts[artifactId];
      }
      return { panels, drafts, composerText, attachmentDrafts, queuedMessages };
    });
    persistence.forget(id, artifactIds);
  },
}));

export function useAttachmentDraft(key?: string) {
  return useWorkbench((state) => (key === undefined ? undefined : state.attachmentDrafts[key]) ?? emptyAttachmentDraft);
}
