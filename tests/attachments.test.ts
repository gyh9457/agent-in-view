import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";
import { getStore } from "@/lib/conversations/runtime";
import { POST as upload } from "@/app/api/attachments/route";
import { GET as download } from "@/app/api/attachments/[id]/route";
import { GET as list, POST as create } from "@/app/api/conversations/route";
import { GET as recover, DELETE as remove } from "@/app/api/conversations/[id]/route";
import { POST as send } from "@/app/api/conversations/[id]/chat/route";
import { POST as branch } from "@/app/api/conversations/[id]/branch/route";
import { GET as subscribe } from "@/app/api/conversations/[id]/stream/route";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "agent-in-view-attachments-"));
  vi.stubEnv("AGENT_IN_VIEW_DB", join(directory, "test.db"));
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  vi.stubEnv("OPENAI_MODEL_SUPPORTS_VISION", "");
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
  expect(await (await list(new Request("http://local"))).json()).toEqual([]);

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

test("counts each image as 1,000 tokens and estimates expanded CJK text before any calibration", async () => {
  vi.stubEnv("OPENAI_MODEL_SUPPORTS_VISION", " false ");
  const image = await (await uploadFile("budget.png", png, "image/png")).json();
  const text = await (await uploadFile("budget.txt", "汉".repeat(1_200), "text/plain")).json();
  const base = await start({ firstMessage: "Budget" });
  const before = (await snapshot(base.id)).lastRun!.inputTokens!;
  const one = await start({ firstMessage: "Budget", attachmentIds: [image.id] });
  const two = await start({ firstMessage: "Budget", attachmentIds: [image.id, text.id] });
  const oneUsage = (await snapshot(one.id)).contextUsage;
  const twoUsage = (await snapshot(two.id)).contextUsage;
  expect(oneUsage).toMatchObject({ calibrated: false, inputTokens: before + 1_000 });
  expect(twoUsage.calibrated).toBe(false);
  expect(twoUsage.inputTokens - oneUsage.inputTokens).toBeGreaterThan(1_200);
  expect(twoUsage.inputTokens - oneUsage.inputTokens).toBeLessThan(1_240);

  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "1500");
  const limited = await start({ firstMessage: "Budget", attachmentIds: [image.id, text.id] });
  const limitedUsage = (await snapshot(limited.id)).contextUsage;
  expect(limitedUsage.inputTokens).toBeGreaterThan(1_340);
  expect(limitedUsage.inputTokens).toBeLessThanOrEqual(1_350);
});

test("compacts attachment history using small text excerpts and sends only the checkpoint to later prompts", async () => {
  vi.stubEnv("OPENAI_CONTEXT_WINDOW", "4100");
  vi.stubEnv("OPENAI_COMPACTION_THRESHOLD", "0.65");
  const image = await (await uploadFile("old.png", png, "image/png")).json();
  const text = await (await uploadFile("old.txt", "opening note " + "汉".repeat(1_793) + " secret late content", "text/plain")).json();
  const { id } = await start({ firstMessage: "historical attachments", attachmentIds: [image.id, text.id] });
  expect((await snapshot(id)).compactionCheckpoints).toEqual([]);
  vi.stubEnv("OPENAI_MODEL_SUPPORTS_VISION", "false");
  await (await send(messageRequest({ text: "inspect attachments" }), route(id))).text();
  const checkpoint = (await snapshot(id)).compactionCheckpoints[0];
  expect(checkpoint.summary).toContain("old.png");
  expect(checkpoint.summary).toContain("image/png");
  expect(checkpoint.summary).toContain("old.txt");
  expect(checkpoint.summary).toContain("text/plain");
  expect(checkpoint.summary).toContain(String(text.sizeBytes));
  expect(checkpoint.summary).toContain("opening note");
  expect(checkpoint.summary).not.toContain("secret late content");
  expect(checkpoint.summary).not.toContain("汉".repeat(401));
  expect(checkpoint.summary).not.toContain(png.toString("base64"));
  expect(checkpoint.summary).not.toContain('"type":"file"');
  expect(JSON.parse(await modelReply(id))).toEqual([]);
  await (await send(messageRequest({ text: "inspect attachments" }), route(id))).text();
  expect(JSON.parse(await modelReply(id))).toEqual([]);
  expect((await snapshot(id)).messages[0].parts).toHaveLength(3);
});

const visionError = "当前模型不支持图片输入，请切换到支持视觉的模型或移除图片后重试。";

test("blocks retained images before calling a model explicitly configured without vision", async () => {
  vi.stubEnv("OPENAI_MODEL_SUPPORTS_VISION", " FaLsE ");
  const image = await (await uploadFile("guard.png", png, "image/png")).json();
  const text = await (await uploadFile("notes.txt", "notes", "text/plain")).json();
  const { id, events } = await start({ attachmentIds: [image.id] });
  expect((await snapshot(id)).lastRun).toMatchObject({ status: "failed", error: visionError, inputTokens: null });
  expect(events).not.toContain("start-step");
  const textOnly = await start({ attachmentIds: [text.id] });
  expect(JSON.parse(await modelReply(textOnly.id))).toMatchObject([{ filename: "notes.txt" }]);
  await rm(join(directory, "attachments", sha256(png)));
  await (await send(messageRequest({ text: "inspect attachments" }), route(id))).text();
  expect(JSON.parse(await modelReply(id))).toMatchObject([{ kind: "missing" }]);
});

test("classifies a streaming upstream 400 vision error only for requests containing images", async () => {
  const image = await (await uploadFile("history.png", png, "image/png")).json();
  const { id } = await start({ firstMessage: "initial request", attachmentIds: [image.id] });
  await (await send(messageRequest({ text: "please simulate no vision" }), route(id))).text();
  expect((await snapshot(id)).lastRun).toMatchObject({ status: "failed", error: visionError });
  const textOnly = await start({ firstMessage: "please simulate no vision" });
  expect(await modelReply(textOnly.id)).toContain("please simulate no vision");
  await (await send(messageRequest({ text: "fail model request" }), route(id))).text();
  expect((await snapshot(id)).lastRun).toMatchObject({
    status: "failed", error: "执行中断，已保留前序结果。可以重试。",
  });
});

test("branches with shared historical references and replaces the edited message's attachment list", async () => {
  const uploadText = async (filename: string) => {
    const { createdAt, ...attachment } = await (await uploadFile(filename, filename, "text/plain")).json();
    expect(createdAt).toEqual(expect.any(String));
    return { type: "data-attachment", data: attachment };
  };
  const [historical, keep, remove, add] = await Promise.all([
    uploadText("historical.txt"), uploadText("keep.txt"), uploadText("remove.txt"), uploadText("add.txt"),
  ]);
  const { id } = await start({ firstMessage: "original", attachmentIds: [historical.data.id] });
  await (await send(messageRequest({ text: "edit this", attachmentIds: [keep.data.id, remove.data.id] }), route(id))).text();
  const original = await snapshot(id);
  const files = (await readdir(join(directory, "attachments"))).sort();
  const fork = (input: object) => branch(messageRequest(input), route(id));
  const edit = (input: object) => fork({ kind: "edit", sourceMessageId: original.messages[2].id, ...input });
  const finish = async (response: Response) => {
    expect(response.status).toBe(201);
    const child = await response.json();
    await readRun(child.id, child.activeRunId);
    const state = await snapshot(child.id);
    expect(state.lastRun?.status).toBe("completed");
    expect(state.messages[0].parts).toContainEqual(historical);
    return state;
  };
  expect((await edit({ attachmentIds: [] })).status).toBe(400);
  expect((await edit({ text: "Still invalid", attachmentIds: Array(6).fill(keep.data.id) })).status).toBe(400);
  expect((await edit({ attachmentIds: [keep.data.id, "7453b0ad-1d33-4f86-b678-fe5ffbc87240"] })).status).toBe(400);
  expect((await snapshot(id)).branches).toEqual([]);

  const regen = await finish(await fork({ kind: "regenerate", sourceMessageId: original.messages[3].id }));
  expect(regen.messages[2].parts).toEqual(original.messages[2].parts);
  const edited = await finish(await edit({ text: " ", attachmentIds: [keep.data.id, add.data.id, keep.data.id] }));
  expect(edited.messages[2].parts).toEqual([keep, add]);
  expect(edited.conversation.title).toBe("keep.txt");
  const emptied = await finish(await edit({ text: "No attachments", attachmentIds: [] }));
  expect(emptied.messages[2].parts).toEqual([{ type: "text", text: "No attachments" }]);
  expect((await snapshot(id)).messages).toEqual(original.messages);
  expect((await readdir(join(directory, "attachments"))).sort()).toEqual(files);
});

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

test.each([
  { mediaType: "IMAGE/PNG", kind: "image", content: png },
  { mediaType: "Text/Plain; charset=utf-8", kind: "text", content: "plain text" },
])("recognizes $mediaType case-insensitively without a filename extension", async ({ mediaType, kind, content }) => {
  // The File constructor lowercases its type, so preserve the original spelling at the store boundary.
  const input = new class extends File {
    override get type() { return mediaType; }
  }([content], "attachment");
  await expect(getStore().attachments.upload(input)).resolves.toMatchObject({ kind, mediaType });
});

test("rejects malformed uploads, unsupported types, empty files, invalid UTF-8 and NUL bytes", async () => {
  const response = await upload(messageRequest({ file: "not a form" }));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: expect.stringContaining("上传一个附件") });

  for (const [filename, content, mediaType, error] of [
    ["unknown.bin", "bytes", "application/octet-stream", "不支持"],
    ["unknown.example", "bytes", "application/octet-stream", "不支持"],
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
