import type { AttachmentKind } from "./contracts";

const bytesPerMB = 1024 * 1024;
export const maxAttachmentsPerMessage = 5;
export const maxImageAttachmentBytes = 5 * bytesPerMB;
export const maxTextAttachmentBytes = bytesPerMB;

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
const envExampleSuffix = ".env.example";

function extension(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : "";
}

// The picker only supports final extensions, so validation checks the full .env.example suffix.
export const attachmentAccept = [
  ...imageTypes, "text/*", ...textTypes, ...textExtensions, extension(envExampleSuffix),
].join(",");

export function attachmentMime(mediaType: string) {
  return mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function isTextAttachment(filename: string, mime: string) {
  const name = filename.slice(filename.lastIndexOf("/") + 1).toLowerCase();
  return mime.startsWith("text/") || textTypes.has(mime) || textExtensions.has(extension(name)) ||
    textFilenames.has(name) || name.endsWith(envExampleSuffix);
}

export function validateAttachmentMetadata({ name, type, size }: Pick<File, "name" | "type" | "size">):
  { kind: AttachmentKind } | { status: 400 | 413; error: string } {
  const mime = attachmentMime(type);
  const kind = imageTypes.has(mime) ? "image" : "text";
  if (kind === "text" && !isTextAttachment(name, mime)) {
    return { status: 400, error: "不支持此附件类型。" };
  }
  if (size === 0) return { status: 400, error: "附件不能为空。" };
  const limit = kind === "image" ? maxImageAttachmentBytes : maxTextAttachmentBytes;
  if (size > limit) return { status: 413, error: `附件大小不能超过 ${limit / bytesPerMB} MB。` };
  return { kind };
}
