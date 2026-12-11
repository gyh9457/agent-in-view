import { create } from "zustand";
import { hasMessageContent, type AttachmentReference } from "@/lib/conversations/contracts";
import { appendArtifactQuote, type ArtifactQuote } from "./artifact-quote";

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
type WorkbenchState = {
  sidebarOpen: boolean | null;
  setSidebar: (open: boolean) => void;
  panels: Record<string, PanelView>;
  setPanel: (conversationId: string, panel: Partial<PanelView>) => void;
  drafts: Record<string, EditDraft | undefined>;
  setDraft: (artifactId: string, draft?: EditDraft) => void;
  composerText: Record<string, string | undefined>;
  setComposerText: (key: string, text: string) => void;
  quoteArtifact: (conversationId: string, quote: ArtifactQuote) => boolean;
  attachmentDrafts: Record<string, AttachmentDraft | undefined>;
  updateAttachmentDraft: (key: string, update: (draft: AttachmentDraft) => AttachmentDraft) => void;
  forget: (conversationId: string, artifactIds: string[]) => void;
};

export const useWorkbench = create<WorkbenchState>((set, get) => ({
  sidebarOpen: null,
  setSidebar: (open) => set({ sidebarOpen: open }),
  panels: {},
  setPanel: (id, patch) => set((state) => ({
    panels: { ...state.panels, [id]: { ...(state.panels[id] ?? { open: false }), ...patch } },
  })),
  drafts: {},
  setDraft: (id, draft) => set((state) => {
    const drafts = { ...state.drafts };
    if (draft) drafts[id] = draft;
    else delete drafts[id];
    return { drafts };
  }),
  composerText: {},
  setComposerText: (key, text) => set((state) => {
    const composerText = { ...state.composerText };
    if (text) composerText[key] = text;
    else delete composerText[key];
    return { composerText };
  }),
  quoteArtifact: (conversationId, quote) => {
    const key = conversationDraftKey(conversationId);
    const { composerText, setComposerText } = get();
    const existing = composerText[key] ?? "";
    const next = appendArtifactQuote(existing, quote);
    if (next === existing) return false;
    setComposerText(key, next);
    return true;
  },
  attachmentDrafts: {},
  updateAttachmentDraft: (key, update) => set((state) => {
    const previous = state.attachmentDrafts[key] ?? emptyAttachmentDraft;
    const draft = update(previous);
    if (draft === previous) return state;
    const attachmentDrafts = { ...state.attachmentDrafts };
    if (draft.attachments.length || draft.error) attachmentDrafts[key] = draft;
    else delete attachmentDrafts[key];
    return { attachmentDrafts };
  }),
  forget: (id, artifactIds) => set((state) => {
    const panels = { ...state.panels };
    const drafts = { ...state.drafts };
    const composerText = { ...state.composerText };
    const attachmentDrafts = { ...state.attachmentDrafts };
    delete panels[id];
    const key = conversationDraftKey(id);
    delete composerText[key];
    delete attachmentDrafts[key];
    for (const artifactId of artifactIds) delete drafts[artifactId];
    return { panels, drafts, composerText, attachmentDrafts };
  }),
}));

export function useAttachmentDraft(key?: string) {
  return useWorkbench((state) => (key === undefined ? undefined : state.attachmentDrafts[key]) ?? emptyAttachmentDraft);
}
