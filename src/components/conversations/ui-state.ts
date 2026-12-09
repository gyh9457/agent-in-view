import { create } from "zustand";

export type EditDraft = { title: string; content: string; baseVersion: number };
type PanelView = { open: boolean; artifactId?: string; version?: number; diff?: boolean; diffBase?: number };
type WorkbenchState = {
  sidebarOpen: boolean | null;
  setSidebar: (open: boolean) => void;
  panels: Record<string, PanelView>;
  setPanel: (conversationId: string, panel: Partial<PanelView>) => void;
  drafts: Record<string, EditDraft | undefined>;
  setDraft: (artifactId: string, draft?: EditDraft) => void;
  forget: (conversationId: string, artifactIds: string[]) => void;
};

export const useWorkbench = create<WorkbenchState>((set) => ({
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
  forget: (id, artifactIds) => set((state) => {
    const panels = { ...state.panels };
    const drafts = { ...state.drafts };
    delete panels[id];
    for (const artifactId of artifactIds) delete drafts[artifactId];
    return { panels, drafts };
  }),
}));
