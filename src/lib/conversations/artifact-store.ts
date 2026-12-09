import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { z } from "zod";
import type { createArtifactInput, saveArtifactInput } from "./contracts";
import { RequestError } from "./http";
import { approvals, artifacts, artifactVersions } from "./schema";

function hashContent(title: string, content: string) {
  return createHash("sha256").update(JSON.stringify([title, content])).digest("hex");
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
    listArtifacts(conversationId: string) {
      return db.select({
        id: artifacts.id, conversationId: artifacts.conversationId, kind: artifacts.kind, language: artifacts.language,
        title: artifactVersions.title, version: artifactVersions.version, contentHash: artifactVersions.contentHash,
      }).from(artifacts)
        .innerJoin(artifactVersions, and(eq(artifactVersions.artifactId, artifacts.id), eq(artifactVersions.version, artifacts.currentVersion)))
        .where(eq(artifacts.conversationId, conversationId)).orderBy(desc(artifacts.updatedAt)).all();
    },
    createArtifact(conversationId: string, input: z.infer<typeof createArtifactInput>) {
      const artifactId = randomUUID();
      const now = new Date().toISOString();
      return db.transaction((tx) => {
        tx.insert(artifacts).values({
          id: artifactId, conversationId, kind: input.kind, language: input.language ?? null,
          currentVersion: 1, createdAt: now, updatedAt: now,
        }).run();
        return tx.insert(artifactVersions).values({
          artifactId, version: 1, title: input.title, content: input.content,
          contentHash: hashContent(input.title, input.content), createdAt: now,
        }).returning().get();
      }, { behavior: "immediate" });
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
