import { z } from "zod";
import type { AttachmentDraft, EditDraft } from "./ui-state";

export const draftStorageKey = "agent-in-view:workbench-drafts";
const maxArtifactBytes = 512 * 1024;
const maxPayloadBytes = 2 * 1024 * 1024;
const envelopeStart = '{"version":1,"entries":[';
const envelopeEnd = ']}';

const attachmentReference = z.object({
  id: z.uuid(), kind: z.enum(["image", "text"]), filename: z.string(),
  mediaType: z.string(), sizeBytes: z.number().int().positive(), url: z.string(),
}).refine(({ id, url }) => url === "/api/attachments/" + id);
const draftAttachment = z.object({ key: z.string(), filename: z.string() });
const readyAttachment = draftAttachment.extend({ status: z.literal("ready"), attachment: attachmentReference });
const persistedAttachments = z.object({
  attachments: z.array(z.discriminatedUnion("status", [
    readyAttachment, draftAttachment.extend({ status: z.literal(["uploading", "failed"]) }),
  ])),
}).transform(({ attachments }) => ({
  attachments: attachments.filter((attachment) => attachment.status === "ready"),
}));

const key = z.string();
const uuid = z.uuid();
const updatedAt = z.number().int().nonnegative();
const envelope = z.object({
  version: z.literal(1),
  entries: z.array(z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("composer"), key, value: z.string(), updatedAt }),
    z.object({ kind: z.literal("attachments"), key, value: persistedAttachments, updatedAt }),
    z.object({
      kind: z.literal("artifact"), key, conversationId: uuid,
      value: z.object({ title: z.string(), content: z.string(), baseVersion: z.number().int().positive() }),
      updatedAt,
    }),
  ])),
});
type Entry = z.infer<typeof envelope>["entries"][number];
type DraftChange =
  | { kind: "composer"; key: string; value: string }
  | { kind: "attachments"; key: string; value: AttachmentDraft }
  | { kind: "artifact"; key: string; value: EditDraft & { conversationId: string } | undefined };
type StorageAccess = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const composerKey = z.union([uuid, z.literal("__new__")]);

function utf16Bytes(value: string) {
  return value.length * 2;
}

function keepEntry(entry: Entry) {
  switch (entry.kind) {
    case "composer":
      return composerKey.safeParse(entry.key).success && Boolean(entry.value);
    case "attachments":
      return composerKey.safeParse(entry.key).success && entry.value.attachments.length > 0;
    case "artifact":
      return uuid.safeParse(entry.key).success && utf16Bytes(JSON.stringify(entry.value)) <= maxArtifactBytes;
  }
}

function toEntry(change: DraftChange, updatedAt: number): Entry | undefined {
  const { key, kind, value } = change;
  switch (kind) {
    case "composer":
      return { kind, key, value, updatedAt };
    case "attachments": {
      const parsed = persistedAttachments.safeParse(value);
      return parsed.success ? { kind, key, value: parsed.data, updatedAt } : undefined;
    }
    case "artifact": {
      if (!value) return undefined;
      const { conversationId, title, content, baseVersion } = value;
      return { kind, key, conversationId, value: { title, content, baseVersion }, updatedAt };
    }
  }
}

export function createDraftStorage(getStorage: () => StorageAccess | undefined) {
  let entries: Entry[] = [];
  let lastPayload: string | null | undefined;
  let lastUpdatedAt = 0;

  function read() {
    try {
      const storage = getStorage();
      if (!storage) return { entries };
      const raw = storage.getItem(draftStorageKey);
      if (raw === lastPayload) return { raw, entries };
      const parsed = envelope.safeParse(raw && JSON.parse(raw));
      return { raw, entries: parsed.success ? parsed.data.entries.filter(keepEntry) : [] };
    } catch {
      return { entries };
    }
  }

  function write(next: Entry[], stored?: string | null) {
    const encoded = next.toSorted((a, b) => a.updatedAt - b.updatedAt)
      .map((entry) => ({ entry, json: JSON.stringify(entry) }));
    let bytes = utf16Bytes(envelopeStart + envelopeEnd) + encoded.reduce((total, { json }) => total + utf16Bytes(json) + 2, 0);
    while (encoded.length && bytes - utf16Bytes(",") > maxPayloadBytes) {
      bytes -= utf16Bytes(encoded.shift()!.json) + 2;
    }
    lastPayload = undefined;
    while (true) {
      try {
        const storage = getStorage();
        const payload = encoded.length ? envelopeStart + encoded.map(({ json }) => json).join(",") + envelopeEnd : null;
        if (storage && payload !== stored) {
          if (payload === null) storage.removeItem(draftStorageKey);
          else storage.setItem(draftStorageKey, payload);
        }
        lastPayload = storage ? payload : undefined;
        break;
      } catch (error) {
        if (!error || typeof error !== "object" || !("name" in error) || error.name !== "QuotaExceededError" || !encoded.length) break;
        encoded.shift();
      }
    }
    entries = encoded.map(({ entry }) => entry);
  }

  return {
    hydrate() {
      const current = read();
      write(current.entries, current.raw);
      lastUpdatedAt = entries.at(-1)?.updatedAt ?? 0;
      return entries;
    },
    save(change: DraftChange) {
      const { kind, key } = change;
      const known = entries.find((entry) => entry.kind === kind && entry.key === key);
      const current = read();
      const previous = current.entries.find((entry) => entry.kind === kind && entry.key === key);
      const updatedAt = current.entries.reduce((time, entry) => Math.max(time, entry.updatedAt + 1),
        Math.max(Date.now(), lastUpdatedAt + 1));
      const next = toEntry(change, updatedAt);
      if (next && keepEntry(next)) {
        if (previous && previous.updatedAt === known?.updatedAt &&
          JSON.stringify({ ...previous, updatedAt }) === JSON.stringify(next)) return;
        lastUpdatedAt = updatedAt;
        write([...current.entries.filter((entry) => entry !== previous), next], current.raw);
      } else if (previous && previous.updatedAt === known?.updatedAt) {
        write(current.entries.filter((entry) => entry !== previous), current.raw);
      }
    },
    forget(conversationId: string, artifactIds: string[]) {
      const current = read();
      const remaining = current.entries.filter((entry) => entry.kind === "artifact"
        ? entry.conversationId !== conversationId && !artifactIds.includes(entry.key)
        : entry.key !== conversationId);
      if (remaining.length !== current.entries.length) write(remaining, current.raw);
    },
  };
}
