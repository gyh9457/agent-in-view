import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { Attachment, AttachmentKind, AttachmentReference } from "./contracts";
import { RequestError } from "./http";
import { attachments } from "./schema";

const imageTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
const textTypes = new Set([
  "application/json", "application/xml", "application/javascript", "application/typescript",
  "application/yaml", "application/toml", "application/x-sh", "application/sql", "image/svg+xml",
]);
const textExtensions = new Set([
  ".md", ".markdown", ".txt", ".json", ".jsonl", ".csv", ".tsv",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".go", ".rs", ".java",
  ".c", ".cc", ".cpp", ".h", ".hpp", ".cs", ".rb", ".php", ".swift", ".kt",
  ".css", ".scss", ".html", ".svg", ".xml", ".yaml", ".yml", ".toml", ".ini", ".cfg",
  ".conf", ".sh", ".bash", ".zsh", ".fish", ".sql", ".log", ".env",
]);
const textFilenames = new Set([".env", "dockerfile", "makefile"]);

function isTextAttachment(filename: string, mime: string) {
  const name = filename.toLowerCase();
  return mime.startsWith("text/") || textTypes.has(mime) || textExtensions.has(extname(name)) ||
    textFilenames.has(name) || name.endsWith(".env.example");
}

function isFsError(error: unknown, code: string) {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export function attachmentReference({ id, kind, filename, mediaType, sizeBytes }: typeof attachments.$inferSelect): AttachmentReference {
  return { id, kind, filename, mediaType, sizeBytes, url: "/api/attachments/" + id };
}

export function createAttachmentStore(db: BetterSQLite3Database, filename: string) {
  let temporaryDirectory: Promise<string> | undefined;
  const directory = () => filename === ":memory:"
    ? temporaryDirectory ??= mkdtemp(join(tmpdir(), "agent-in-view-attachments-"))
    : join(dirname(filename), "attachments");

  function get(id: string) {
    return db.select().from(attachments).where(eq(attachments.id, id)).get();
  }

  return {
    get,
    async upload(file: File): Promise<Attachment> {
      const mediaType = file.type || "application/octet-stream";
      const mime = mediaType.split(";")[0].trim();
      const kind: AttachmentKind = imageTypes.has(mime) ? "image" : "text";
      if (kind === "text" && !isTextAttachment(file.name, mime)) {
        throw new RequestError(400, "不支持此附件类型。");
      }
      if (file.size === 0) throw new RequestError(400, "附件不能为空。");
      const limitMB = kind === "image" ? 5 : 1;
      if (file.size > limitMB * 1024 * 1024) {
        throw new RequestError(413, "附件大小不能超过 " + limitMB + " MB。");
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (kind === "text") {
        if (bytes.includes(0)) throw new RequestError(400, "文本附件不能包含 NUL 字节。");
        try {
          new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        } catch {
          throw new RequestError(400, "文本附件必须是有效的 UTF-8 文本。");
        }
      }

      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const id = randomUUID();
      const root = await directory();
      await mkdir(root, { recursive: true });
      const path = join(root, sha256);
      const temporary = join(root, "." + id);
      // Publish only a fully written file. Concurrent uploads preserve the first copy.
      try {
        await writeFile(temporary, bytes, { flag: "wx" });
        await link(temporary, path).catch((error: unknown) => {
          if (!isFsError(error, "EEXIST")) throw error;
        });
      } finally {
        await rm(temporary, { force: true });
      }
      const row = { id, sha256, kind, filename: file.name, mediaType, sizeBytes: bytes.length, createdAt: new Date().toISOString() };
      db.insert(attachments).values(row).run();
      return { ...attachmentReference(row), createdAt: row.createdAt };
    },
    async read(sha256: string) {
      try {
        return await readFile(join(await directory(), sha256));
      } catch (error) {
        if (isFsError(error, "ENOENT") || isFsError(error, "ENOTDIR")) return undefined;
        throw error;
      }
    },
  };
}
