import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDraftStorage, draftStorageKey } from "@/components/conversations/draft-storage";

function memoryStorage(limit = Infinity) {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length * 2 > limit) throw new DOMException("Full", "QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key: string) => { items.delete(key); },
  };
}

const conversationId = randomUUID();
const artifactId = randomUUID();
const artifact = (content: string, key = artifactId, owner = conversationId) => ({
  kind: "artifact" as const, key, value: { title: "Artifact", content, baseVersion: 1, conversationId: owner },
});
const composer = (value: string, key: string = conversationId) => ({ kind: "composer" as const, key, value });
const attachmentId = randomUUID();
const ready = {
  key: "ready", filename: "notes.txt", status: "ready" as const,
  attachment: { id: attachmentId, kind: "text" as const, filename: "notes.txt", mediaType: "text/plain",
    sizeBytes: 5, url: "/api/attachments/" + attachmentId },
};

describe("local workbench draft storage", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("writes a v1 envelope and hydrates the new and existing conversation entries", () => {
    const storage = memoryStorage();
    const persistence = createDraftStorage(() => storage);
    persistence.save(composer("Existing"));
    persistence.save(composer("New", "__new__"));
    persistence.save(artifact("Local edit"));
    const stored = JSON.parse(storage.getItem(draftStorageKey)!);
    expect(stored.version).toBe(1);
    expect(stored.entries).toEqual([composer("Existing"), composer("New", "__new__"), {
      kind: "artifact", key: artifactId, conversationId, value: { title: "Artifact", content: "Local edit", baseVersion: 1 },
    }]
      .map((entry) => ({ ...entry, updatedAt: expect.any(Number) })));
    const write = vi.spyOn(storage, "setItem");
    expect(createDraftStorage(() => storage).hydrate()).toEqual(stored.entries);
    expect(write).not.toHaveBeenCalled();
  });

  it("cleans drafts from other tabs without restoring deleted entries on a later write", () => {
    const storage = memoryStorage();
    const first = createDraftStorage(() => storage);
    const second = createDraftStorage(() => storage);
    const stale = createDraftStorage(() => storage);

    first.hydrate();
    second.save(composer("Other tab's draft"));
    second.save(artifact("Other tab's edit"));
    stale.hydrate();
    first.forget(conversationId, []);
    expect(storage.getItem(draftStorageKey)).toBeNull();

    stale.save(composer("New draft", "__new__"));
    expect(createDraftStorage(() => storage).hydrate()).toMatchObject([composer("New draft", "__new__")]);
  });

  it.each(["", "{", '{"version":2,"entries":[]}', '{"version":1,"entries":[{"kind":"composer"}]}'])(
    "discards invalid stored data (%s)", (raw) => {
      const storage = memoryStorage();
      storage.setItem(draftStorageKey, raw);
      const persistence = createDraftStorage(() => storage);
      expect(persistence.hydrate()).toEqual([]);
      expect(storage.getItem(draftStorageKey)).toBeNull();
      persistence.save(composer("Fresh"));
      expect(createDraftStorage(() => storage).hydrate()).toMatchObject([composer("Fresh")]);
    },
  );

  it("keeps only ready composer attachments and strips transient errors on write and hydration", () => {
    const storage = memoryStorage();
    const persistence = createDraftStorage(() => storage);
    const attachments = {
      kind: "attachments" as const, key: "__new__", value: { error: "Transient", attachments: [
        { ...ready, error: "Transient" },
        { key: "pending", filename: "pending.txt", status: "uploading" as const },
        { key: "failed", filename: "failed.txt", status: "failed" as const, error: "Failed" },
      ] },
    };
    const editing = { ...attachments, key: `edit:${conversationId}:message` };
    const expected = { ...attachments, value: { attachments: [ready] }, updatedAt: expect.any(Number) };
    persistence.save(attachments);
    persistence.save(editing);
    expect(JSON.parse(storage.getItem(draftStorageKey)!).entries).toEqual([expected]);

    storage.setItem(draftStorageKey, JSON.stringify({
      version: 1, entries: [{ ...attachments, updatedAt: 1 }, { ...editing, updatedAt: 2 }],
    }));
    expect(createDraftStorage(() => storage).hydrate()).toEqual([expected]);
    expect(JSON.parse(storage.getItem(draftStorageKey)!).entries).toEqual([expected]);
  });

  it("evicts an oversized edit from storage and keeps the full edit in the workbench", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("window", { localStorage: storage });
    vi.resetModules();
    const { useWorkbench } = await import("@/components/conversations/ui-state");
    const { setDraft, hydrateDrafts } = useWorkbench.getState();
    hydrateDrafts();
    setDraft(artifactId, artifact("Small").value);
    expect(createDraftStorage(() => storage).hydrate()).toHaveLength(1);
    const largeEdit = artifact("\n".repeat(150_000)).value;
    setDraft(artifactId, largeEdit);
    expect(createDraftStorage(() => storage).hydrate()).toEqual([]);
    expect(useWorkbench.getState().drafts[artifactId]).toEqual(largeEdit);
  });

  it("evicts least recently updated entries at the 2 MiB budget", () => {
    const storage = memoryStorage();
    const persistence = createDraftStorage(() => storage);
    const content = "x".repeat(240_000);
    const edits = Array.from({ length: 5 }, () => artifact(content, randomUUID()));
    for (const entry of edits.slice(0, 4)) persistence.save(entry);
    persistence.save({ ...edits[0], value: { ...edits[0].value, title: "Refreshed" } });
    persistence.save(edits[4]);
    expect(storage.getItem(draftStorageKey)!.length * 2).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(createDraftStorage(() => storage).hydrate().map(({ key }) => key))
      .toEqual([edits[2].key, edits[3].key, edits[0].key, edits[4].key]);
  });

  it("retries the newest entries when the browser has less storage available", () => {
    const storage = memoryStorage(350);
    const persistence = createDraftStorage(() => storage);
    persistence.save(composer("x".repeat(50)));
    const newest = composer("y".repeat(50), "__new__");
    persistence.save(newest);
    expect(createDraftStorage(() => storage).hydrate()).toMatchObject([newest]);
  });

  it.each(["access", "operations", "quota"])("retains in-memory edits when storage fails (%s)", async (mode) => {
    const error = new DOMException("Blocked", mode === "quota" ? "QuotaExceededError" : "SecurityError");
    const fail = () => { throw error; };
    vi.stubGlobal("window", {
      get localStorage() {
        if (mode === "access") throw error;
        return mode === "quota" ? memoryStorage(0) : { getItem: fail, setItem: fail, removeItem: fail };
      },
    });
    vi.resetModules();
    const { useWorkbench } = await import("@/components/conversations/ui-state");
    const { hydrateDrafts, setComposerText, forget } = useWorkbench.getState();
    expect(() => hydrateDrafts()).not.toThrow();
    expect(() => setComposerText(conversationId, "Still editable")).not.toThrow();
    expect(useWorkbench.getState().composerText[conversationId]).toBe("Still editable");
    expect(() => forget(conversationId, [])).not.toThrow();
    expect(useWorkbench.getState().composerText[conversationId]).toBeUndefined();
  });

  it("forgets persisted entries and in-memory state even without cached artifact IDs", async () => {
    const storage = memoryStorage();
    const persistence = createDraftStorage(() => storage);
    const anotherId = randomUUID();
    const namedArtifact = artifact("Also removed", randomUUID(), anotherId);
    const keptArtifact = artifact("Keep", randomUUID(), anotherId);
    persistence.save(composer("Remove"));
    persistence.save({ kind: "attachments", key: conversationId, value: { attachments: [ready] } });
    persistence.save(artifact("Remove"));
    persistence.save(namedArtifact);
    persistence.save(composer("New conversation", "__new__"));
    persistence.save(keptArtifact);

    vi.stubGlobal("window", { localStorage: storage });
    vi.resetModules();
    const { useWorkbench } = await import("@/components/conversations/ui-state");
    const { hydrateDrafts, forget, updateAttachmentDraft } = useWorkbench.getState();
    expect(useWorkbench.getState().drafts).toEqual({});
    hydrateDrafts();
    expect(useWorkbench.getState().drafts[artifactId]).toBeDefined();
    updateAttachmentDraft(`edit:${conversationId}:message`, () => ({ attachments: [ready] }));
    forget(conversationId, [namedArtifact.key]);
    expect(createDraftStorage(() => storage).hydrate().map(({ key }) => key)).toEqual(["__new__", keptArtifact.key]);
    expect(useWorkbench.getState().composerText).toEqual({ __new__: "New conversation" });
    expect(useWorkbench.getState().attachmentDrafts).toEqual({});
    expect(Object.keys(useWorkbench.getState().drafts)).toEqual([keptArtifact.key]);
  });
});
