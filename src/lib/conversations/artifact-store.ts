import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getToolName, isToolUIPart, type UIMessage } from "ai";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { z } from "zod";
import type { ArtifactKind, createArtifactInput, saveArtifactInput } from "./contracts";
import { RequestError } from "./http";
import { approvals, artifacts, artifactVersions } from "./schema";

function hashContent(title: string, content: string) {
  return createHash("sha256").update(JSON.stringify([title, content])).digest("hex");
}

type Transaction = Parameters<Parameters<BetterSQLite3Database["transaction"]>[0]>[0];

function artifactToolOutput(part: UIMessage["parts"][number]) {
  if (!isToolUIPart(part) || part.state !== "output-available") return;
  if (!["createArtifact", "updateArtifact", "publishArtifact"].includes(getToolName(part))) return;
  const output = part.output as { artifactId?: unknown; version?: unknown } | null;
  if (typeof output?.artifactId === "string" && typeof output.version === "number") {
    return { artifactId: output.artifactId, version: output.version };
  }
}

function remapArtifactIds(value: unknown, copies: Map<string, string>): unknown {
  if (Array.isArray(value)) return value.map((entry) => remapArtifactIds(entry, copies));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
    key,
    key === "artifactId" && typeof entry === "string" ? copies.get(entry) ?? entry : remapArtifactIds(entry, copies),
  ]));
}

function insertArtifact(
  tx: Transaction,
  conversationId: string,
  artifact: { kind: ArtifactKind; language: string | null },
  snapshot: { title: string; content: string; contentHash: string },
) {
  const artifactId = randomUUID();
  const now = new Date().toISOString();
  tx.insert(artifacts).values({
    id: artifactId, conversationId, ...artifact,
    currentVersion: 1, createdAt: now, updatedAt: now,
  }).run();
  return tx.insert(artifactVersions).values({
    artifactId, version: 1, ...snapshot, createdAt: now,
  }).returning().get();
}

export function createArtifactStore(db: BetterSQLite3Database) {
  function getArtifact(conversationId: string, id: string) {
    const artifact = db.select().from(artifacts).where(and(eq(artifacts.id, id), eq(artifacts.conversationId, conversationId))).get();
    if (!artifact) throw new RequestError(404, "找不到此产物。");
    const versions = db.select().from(artifactVersions).where(eq(artifactVersions.artifactId, id))
      .orderBy(desc(artifactVersions.version)).all();
    return { ...artifact, versions };
  }

  return {
    getArtifact,
    getArtifactVersionContent(artifactId: string, version: number) {
      return db.select({ content: artifactVersions.content }).from(artifactVersions)
        .where(and(eq(artifactVersions.artifactId, artifactId), eq(artifactVersions.version, version))).get()?.content;
    },
    listArtifacts(conversationId: string) {
      return db.select({
        id: artifacts.id, conversationId: artifacts.conversationId, kind: artifacts.kind, language: artifacts.language,
        title: artifactVersions.title, version: artifactVersions.version, contentHash: artifactVersions.contentHash,
      }).from(artifacts)
        .innerJoin(artifactVersions, and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)))
        .where(eq(artifacts.conversationId, conversationId)).orderBy(desc(artifacts.updatedAt)).all();
    },
    createArtifact(conversationId: string, input: z.infer<typeof createArtifactInput>) {
      return db.transaction((tx) => insertArtifact(
        tx, conversationId, { kind: input.kind, language: input.language ?? null },
        { title: input.title, content: input.content, contentHash: hashContent(input.title, input.content) },
      ), { behavior: "immediate" });
    },
    inheritArtifacts(tx: Transaction, parentId: string, branchId: string, prefix: UIMessage[]) {
      const versions = new Map<string, number>();
      for (const message of prefix) {
        for (const part of message.parts) {
          const output = artifactToolOutput(part);
          if (!output) continue;
          const { artifactId, version } = output;
          versions.set(artifactId, Math.max(versions.get(artifactId) ?? 0, version));
        }
      }

      const copies = new Map<string, string>();
      for (const [artifactId, version] of versions) {
        const source = tx.select({
          kind: artifacts.kind, language: artifacts.language, title: artifactVersions.title,
          content: artifactVersions.content, contentHash: artifactVersions.contentHash,
        }).from(artifacts).innerJoin(artifactVersions, eq(artifactVersions.artifactId, artifacts.id))
          .where(and(eq(artifacts.conversationId, parentId), eq(artifacts.id, artifactId), eq(artifactVersions.version, version))).get();
        if (!source) continue;
        const { kind, language, ...snapshot } = source;
        copies.set(artifactId, insertArtifact(tx, branchId, { kind, language }, snapshot).artifactId);
      }

      const history = prefix.map((message) => ({
        ...message,
        parts: message.parts.flatMap((part) => {
          // A stopped run can save a panel notification before its tool result exists.
          if (part.type === "data-artifact") {
            const { artifactId } = part.data as { artifactId: string };
            if (!copies.has(artifactId)) return [];
          }
          const output = artifactToolOutput(part);
          // The inherited artifact starts at v1, including when this history is branched again.
          const localPart = output && copies.has(output.artifactId) && "output" in part
            ? { ...part, output: { ...part.output as object, version: 1 } }
            : part;
          return [remapArtifactIds(localPart, copies) as UIMessage["parts"][number]];
        }),
      }));
      return { history, copies };
    },
    saveArtifact(conversationId: string, id: string, input: z.infer<typeof saveArtifactInput>) {
      return db.transaction((tx) => {
        const artifact = getArtifact(conversationId, id);
        if (artifact.currentVersion !== input.expectedVersion) {
          throw new RequestError(409, "产物已更新。请查看最新版本后再保存。");
        }
        const version = artifact.currentVersion + 1;
        const now = new Date().toISOString();
        const saved = tx.insert(artifactVersions).values({
          artifactId: id, version, title: input.title, content: input.content,
          contentHash: hashContent(input.title, input.content), createdAt: now,
        }).returning().get();
        tx.update(artifacts).set({ currentVersion: version, updatedAt: now }).where(eq(artifacts.id, id)).run();
        tx.update(approvals).set({ targetVersion: version }).where(and(
          eq(approvals.artifactId, id), eq(approvals.status, "pending"),
        )).run();
        return saved;
      }, { behavior: "immediate" });
    },
  };
}
