import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";
import { POST as upload } from "@/app/api/attachments/route";
import { GET as download } from "@/app/api/attachments/[id]/route";
import { GET as list, POST as create } from "@/app/api/conversations/route";
import { GET as recover, DELETE as remove } from "@/app/api/conversations/[id]/route";
import { POST as send } from "@/app/api/conversations/[id]/chat/route";
import { GET as subscribe } from "@/app/api/conversations/[id]/stream/route";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "agent-in-view-attachments-"));
  vi.stubEnv("AGENT_IN_VIEW_DB", join(directory, "test.db"));
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function route(id: string) {
  return { params: Promise.resolve({ id }) };
}

function uploadFile(filename: string, content: BlobPart, mediaType = "application/octet-stream") {
  const form = new FormData();
  form.append("file", new Blob([content], { type: mediaType }), filename);
  return upload(new Request("http://local/api/attachments", { method: "POST", body: form }));
}

function readFile(id: string) {
  return download(new Request("http://local/api/attachments/" + id), route(id));
}

test("uploads immutable text attachments and reuses the content hash across filenames", async () => {
  const [first, second] = await Promise.all([
    uploadFile("first.txt", "hello", "text/plain"),
    uploadFile("second.txt", "hello", "text/plain"),
  ]);
  expect(first.status).toBe(201);
  expect(second.status).toBe(201);
  const a = await first.json();
  const b = await second.json();
  expect(a).toEqual({
    id: expect.any(String), filename: "first.txt", kind: "text", mediaType: "text/plain", sizeBytes: 5,
    url: "/api/attachments/" + a.id, createdAt: expect.any(String),
  });
  expect(b).toMatchObject({ filename: "second.txt", url: "/api/attachments/" + b.id });
  expect(a.id).not.toBe(b.id);
  expect(await readdir(join(directory, "attachments"))).toEqual([
    "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  ]);
  const file = await readFile(b.id);
  expect(file.status).toBe(200);
  expect(file.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(file.headers.get("x-content-type-options")).toBe("nosniff");
  expect(file.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
  expect(await file.text()).toBe("hello");
});

function messageRequest(input: object) {
  return new Request("http://local", { method: "POST", body: JSON.stringify(input) });
}

async function snapshot(id: string): Promise<ConversationSnapshot> {
  return (await recover(new Request("http://local"), route(id))).json();
}

async function readRun(id: string, runId: string) {
  return (await subscribe(new Request("http://local?runId=" + runId + "&afterSeq=0"), route(id))).text();
}

test("starts a conversation with attachments only and restores lightweight references", async () => {
  const filename = "很长".repeat(16) + ".txt";
  const content = "attachment body that must not be persisted";
  const { createdAt, ...attachment } = await (await uploadFile(filename, content)).json();
  expect(createdAt).toEqual(expect.any(String));

  const response = await create(messageRequest({ attachmentIds: [attachment.id, attachment.id] }));
  expect(response.status).toBe(201);
  const { id, activeRunId, title } = await response.json();
  expect(title).toBe("很长".repeat(15));
  const events = await readRun(id, activeRunId);
  const state = await snapshot(id);
  expect(state.messages[0].parts).toEqual([{ type: "data-attachment", data: attachment }]);
  expect(JSON.stringify(state)).not.toContain(content);
  expect(events).not.toContain(content);

  const next = await send(messageRequest({ text: "  ", attachmentIds: [attachment.id] }), route(id));
  expect(next.status).toBe(200);
  await next.text();
  expect((await snapshot(id)).messages.filter(({ role }) => role === "user").at(-1)?.parts).toEqual([{ type: "data-attachment", data: attachment }]);
  expect((await remove(new Request("http://local"), route(id))).status).toBe(204);
  expect(await (await readFile(attachment.id)).text()).toBe(content);
});

test("rejects blank messages and invalid attachment references without creating messages or runs", async () => {
  const attachment = await (await uploadFile("notes.md", "notes")).json();
  const unknown = "7453b0ad-1d33-4f86-b678-fe5ffbc87240";
  for (const attachmentIds of [undefined, [], [attachment.id, unknown], ["invalid"], Array(6).fill(attachment.id)]) {
    const reply = await create(messageRequest({ firstMessage: "", attachmentIds }));
    expect(reply.status).toBe(400);
  }
  expect(await (await list()).json()).toEqual([]);

  const { id, activeRunId } = await (await create(messageRequest({ firstMessage: "hello" }))).json();
  await readRun(id, activeRunId);
  expect((await send(messageRequest({}), route(id))).status).toBe(400);
  const invalid = await send(messageRequest({ text: "hello", attachmentIds: [unknown] }), route(id));
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "找不到消息中的附件。" });
  const state = await snapshot(id);
  expect(state.lastRun?.id).toBe(activeRunId);
  expect(state.messages).toHaveLength(2);

  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "");
  vi.stubEnv("OPENAI_API_KEY", "");
  expect((await create(messageRequest({ attachmentIds: [unknown] }))).status).toBe(400);
  expect((await send(messageRequest({ attachmentIds: [unknown] }), route(id))).status).toBe(400);
});

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jEQ0AAAAASUVORK5CYII=", "base64");

async function start(input: object) {
  const response = await create(messageRequest(input));
  expect(response.status).toBe(201);
  const { id, activeRunId } = await response.json();
  const events = await readRun(id, activeRunId);
  return { id, events };
}

async function modelReply(id: string) {
  const state = await snapshot(id);
  expect(state.lastRun?.status).toBe("completed");
  const parts = state.messages.at(-1)?.parts ?? [];
  return parts.filter((part) => part.type === "text").map((part) => part.text).join("");
}

function sha256(content: string | Uint8Array) {
  return createHash("sha256").update(content).digest("hex");
}

test("sends image bytes and truncated text to the model while keeping storage and SSE lightweight", async () => {
  const image = await (await uploadFile("screenshot.png", png, "image/png")).json();
  const content = "a".repeat(24_000) + " private tail";
  const text = await (await uploadFile("long.txt", content, "text/plain")).json();
  const { id, events } = await start({ attachmentIds: [image.id, text.id] });
  expect(JSON.parse(await modelReply(id))).toEqual([
    { kind: "image", mediaType: "image/png", sizeBytes: png.length, sha256: sha256(png) },
    {
      kind: "text", filename: "long.txt", mediaType: "text/plain", truncated: true,
      characters: 16_000, sha256: sha256("a".repeat(16_000)),
      notice: "[已截断：原始 " + content.length + " 字节，仅展示前 16000 字符]",
    },
  ]);
  for (const serialized of [events, JSON.stringify(await snapshot(id))]) {
    expect(serialized).not.toContain(png.toString("base64"));
    expect(serialized).not.toContain("a".repeat(100));
    expect(serialized).not.toContain("private tail");
  }
});

test("tightens the common model budget across text attachments", async () => {
  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "500");
  const content = "汉".repeat(10_000);
  const [first, second] = await Promise.all([
    uploadFile("first.md", content).then((response) => response.json()),
    uploadFile("second.md", content).then((response) => response.json()),
  ]);
  const { id } = await start({ attachmentIds: [first.id, second.id] });
  const files = JSON.parse(await modelReply(id));
  expect(files).toMatchObject([
    { filename: "first.md", truncated: true },
    { filename: "second.md", truncated: true },
  ]);
  expect(files[0].characters).toBeGreaterThan(0);
  expect(files[0].characters + files[1].characters).toBeLessThan(450);
  expect(files[0].sha256).toBe(sha256("汉".repeat(files[0].characters)));
  expect((await snapshot(id)).lastRun?.inputTokens).toBeLessThanOrEqual(450);
});

test("keeps a historical reference and continues the run when its disk file goes missing", async () => {
  const content = "short content";
  const attachment = await (await uploadFile("notes.txt", content)).json();
  const { id } = await start({ attachmentIds: [attachment.id] });
  expect(JSON.parse(await modelReply(id))).toEqual([{
    kind: "text", filename: "notes.txt", mediaType: "application/octet-stream", truncated: false,
    characters: content.length, sha256: sha256(content),
  }]);
  await rm(join(directory, "attachments", sha256(content)));
  expect((await readFile(attachment.id)).status).toBe(404);
  expect((await readFile("7453b0ad-1d33-4f86-b678-fe5ffbc87240")).status).toBe(404);
  const next = await send(messageRequest({ text: "inspect attachments" }), route(id));
  expect(next.status).toBe(200);
  await next.text();
  expect(JSON.parse(await modelReply(id))).toEqual([{ kind: "missing", text: "[附件 notes.txt 内容已不可用]" }]);
  expect((await snapshot(id)).messages[0].parts[0]).toMatchObject({
    type: "data-attachment", data: { id: attachment.id },
  });
});

test("accepts supported images and serves source files as plain text", async () => {
  const images = [
    { filename: "capture.png", mediaType: "image/png", content: png },
    {
      filename: "capture.jpg", mediaType: "image/jpeg",
      content: Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex"),
    },
    {
      filename: "capture.webp", mediaType: "image/webp",
      content: Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64"),
    },
  ];

  for (const { filename, mediaType, content } of images) {
    const response = await uploadFile(filename, content, mediaType);
    expect(response.status).toBe(201);
    const attachment = await response.json();
    expect(attachment).toMatchObject({ kind: "image", filename, mediaType, sizeBytes: content.length });
    const downloaded = await readFile(attachment.id);
    expect(downloaded.headers.get("content-type")).toBe(mediaType);
    expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(content);
  }

  for (const [filename, content, mediaType] of [
    ["index.html", "<script>alert(1)</script>", "text/html"],
    ["image.svg", '<svg onload="alert(1)"/>', "image/svg+xml"],
    [".env.example", "MODEL=test", "application/octet-stream"],
    ["fixture", '{"project":"测试"}', "application/json"],
  ]) {
    const response = await uploadFile(filename, content, mediaType);
    expect(response.status).toBe(201);
    const attachment = await response.json();
    expect(attachment).toMatchObject({ kind: "text", filename, mediaType });
    const downloaded = await readFile(attachment.id);
    expect(downloaded.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await downloaded.text()).toBe(content);
  }
});

test("rejects malformed uploads, unsupported types, empty files, invalid UTF-8 and NUL bytes", async () => {
  const response = await upload(messageRequest({ file: "not a form" }));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: expect.stringContaining("上传一个附件") });

  for (const [filename, content, mediaType, error] of [
    ["unknown.bin", "bytes", "application/octet-stream", "不支持"],
    ["picture.gif", "GIF89a", "image/gif", "不支持"],
    ["empty.md", "", "text/plain", "不能为空"],
    ["invalid.md", new Uint8Array([0xc3, 0x28]), "text/plain", "UTF-8"],
    ["binary.csv", new Uint8Array([0x61, 0x00, 0x62]), "text/csv", "NUL"],
  ] as const) {
    const rejected = await uploadFile(filename, content, mediaType);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toEqual({ error: expect.stringContaining(error) });
  }

  const form = new FormData();
  form.append("file", new Blob(["a"]), "a.txt");
  form.append("file", new Blob(["b"]), "b.txt");
  expect((await upload(new Request("http://local", { method: "POST", body: form }))).status).toBe(400);
  form.set("file", new Blob(["a"]), "a.txt");
  form.append("extraFile", new Blob(["b"]), "b.txt");
  expect((await upload(new Request("http://local", { method: "POST", body: form }))).status).toBe(400);
});

test("enforces the inclusive size limit for each attachment kind", async () => {
  const mb = 1024 * 1024;
  expect((await uploadFile("exact.txt", "a".repeat(mb))).status).toBe(201);
  const text = await uploadFile("large.txt", "a".repeat(mb + 1));
  expect(text.status).toBe(413);
  expect(await text.json()).toEqual({ error: expect.stringContaining("1 MB") });

  const image = Buffer.alloc(5 * mb + 1);
  png.copy(image);
  expect((await uploadFile("exact.png", image.subarray(0, 5 * mb), "image/png")).status).toBe(201);
  const large = await uploadFile("large.png", image, "image/png");
  expect(large.status).toBe(413);
  expect(await large.json()).toEqual({ error: expect.stringContaining("5 MB") });
});
