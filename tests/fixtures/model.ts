/**
 * Deterministic test model triggers:
 * - Streaming & TTFT: `slow*` (1.8s delay; `slow reconnect`/`slow assistant branch` 2.5s), `ttft wait`, `ttft retry`, `stream reasoning`, `long transcript`
 * - Artifacts & approvals: `publish plan`, `publish artifact <id>`, `update artifact <id>`, `slow artifact input`, `large artifact`, `fail after artifact`, `delete item <id>`, `search library <q>`
 * - MCP tools: `mcp lookup <q>`, `mcp large`, `mcp streaming payload`, `mcp fail <mode>`, `mcp crash`, `mcp write <args>`
 * - Compaction & inspection: `slow/fail/truncated/empty compaction`, `inspect context`, `inspect attachments`, `inspect tool history`, `simulate no vision`
 */
import { createHash } from "node:crypto";
import { APICallError } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { setTimeout as delay } from "node:timers/promises";
import { estimateTokens, imageAttachmentTokens } from "../../src/lib/conversations/context-budget";

const finish = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
} as const;

type Prompt = Parameters<MockLanguageModelV3["doStream"]>[0]["prompt"];

function inspectAttachments(prompt: Prompt) {
  const files = [];
  for (const message of prompt) {
    if (message.role !== "user") continue;
    for (const part of message.content) {
      if (part.type === "file" && part.mediaType.startsWith("image/") && part.data instanceof Uint8Array) {
        files.push({
          kind: "image", mediaType: part.mediaType, sizeBytes: part.data.byteLength,
          sha256: createHash("sha256").update(part.data).digest("hex"),
        });
      }
      if (part.type !== "text") continue;
      const block = /^<attachment name="([^"]*)" mediaType="([^"]*)" truncated="(true|false)">\n([\s\S]*)\n<\/attachment>$/.exec(part.text);
      if (block) {
        const [, filename, mediaType, truncated, body] = block;
        const marker = truncated === "true" ? /\n(\[已截断：[^\n]+\])$/.exec(body) : null;
        const content = marker ? body.slice(0, marker.index) : body;
        files.push({
          kind: "text", filename, mediaType, truncated: truncated === "true",
          characters: Array.from(content).length, sha256: createHash("sha256").update(content).digest("hex"),
          ...(marker ? { notice: marker[1] } : {}),
        });
      }
      if (part.text.startsWith("[附件 ") && part.text.endsWith(" 内容已不可用]")) {
        files.push({ kind: "missing", text: part.text });
      }
    }
  }
  return JSON.stringify(files);
}

export function createFakeModel(modelId = "test-vision") {
  return new MockLanguageModelV3({
    modelId,
    async doGenerate({ prompt, abortSignal }) {
      const input = JSON.stringify(prompt);
      if (input.includes("historical attachments")) {
        const summary = prompt.flatMap((message) => message.role === "user" ? message.content : []);
        return { ...finish, content: [{ type: "text", text: JSON.stringify(summary) }], warnings: [] };
      }
      if (input.includes("fail compaction")) throw new Error("Fixture summary failure");
      if (input.includes("truncated compaction")) return {
        ...finish, finishReason: { unified: "length", raw: "length" },
        content: [{ type: "text", text: "未完成" }], warnings: [],
      };
      if (input.includes("slow compaction")) await delay(2_500, undefined, { signal: abortSignal });
      const text = input.includes("empty compaction") ? " \n " :
        input.includes("保留对话目标与约束") ? "已合并前序摘要与新增约束。" : "保留对话目标与约束。";
      return { ...finish, content: [{ type: "text", text }], warnings: [] };
    },
    async doStream({ prompt, abortSignal }) {
      const userIndex = prompt.findLastIndex((message) => message.role === "user");
      const user = prompt[userIndex];
      const text = user?.role === "user" ? user.content.map((part) => part.type === "text" && !part.text.startsWith("<attachment ") && !part.text.startsWith("[附件 ") ? part.text : "").join("") : "";
      if (text.includes("simulate no vision") && prompt.some((message) => message.role === "user" &&
        message.content.some((part) => part.type === "file" && part.mediaType.startsWith("image/")))) {
        throw new APICallError({
          message: "Bad request", url: "http://fixture", requestBodyValues: {},
          statusCode: 400, responseBody: '{"error":{"message":"Current model does not support image input."}}',
        });
      }
      const last = prompt.at(-1);
      const lastTool = last?.role === "tool" ? last.content[0] : null;
      const toolOutput = lastTool?.type === "tool-result" ? lastTool.output : null;
      const data = toolOutput?.type === "json" ? toolOutput.value : null;
      const artifact = data as { artifactId?: string; version?: number; status?: string; currentVersion?: number } | null;
      const deletion = text.startsWith("delete item ");
      const searching = text.startsWith("search library ");
      const retryCase = text === "fail after artifact";
      const systemMessage = prompt.find((message) => message.role === "system");
      const system = systemMessage?.role === "system" ? systemMessage.content : "";
      const isRetry = system.includes("这是用户发起的重试");
      const calls: { name: string; input: object }[] = [];
      const mcpLookup = text.startsWith("mcp lookup ");
      const mcpLarge = text === "mcp large";
      const mcpPayload = text === "mcp streaming payload";
      const mcpFailure = text.startsWith("mcp fail ");
      const mcpCrash = text === "mcp crash";
      const mcpWriting = text.startsWith("mcp write ");
      const mcpResult = data as { status?: string; text?: string; error?: string; message?: string } | null;
      if (!lastTool && mcpLookup) {
        calls.push({ name: "mcp__fixture__lookup_doc", input: { query: text.slice(11) } });
      }
      if (!lastTool && mcpLarge) calls.push({ name: "mcp__fixture__echo_large", input: {} });
      if (!lastTool && mcpPayload) {
        calls.push({ name: "mcp__fixture__lookup_doc", input: { query: "preview-start" + "\n".repeat(10_500) + "preview-end" } });
      }
      if (!lastTool && mcpFailure) calls.push({ name: "mcp__fixture__fail_tool", input: { mode: text.slice(9) } });
      if (!lastTool && mcpCrash) calls.push({ name: "mcp__fixture__crash_once", input: {} });
      if (!lastTool && text === "mcp oversized") {
        calls.push({ name: "mcp__fixture__write_note", input: { text: "你".repeat(6_000) } });
      }
      if (mcpWriting) {
        const writes = prompt.slice(userIndex + 1).flatMap((message) => message.role === "tool" ? message.content : [])
          .filter((part) => part.type === "tool-result" && part.toolName === "mcp__fixture__write_note").length;
        if (writes === 0 || (text === "mcp write twice" && writes === 1)) {
          const input = text === "mcp write structured note"
            ? { text: "structured note", values: Array<number>(4_500).fill(0) }
            : { text: writes === 0 ? text.slice(10) : "second note" };
          calls.push({ name: "mcp__fixture__write_note", input });
        }
        if (writes === 0 && text === "mcp write parallel") {
          calls.push({ name: "mcp__fixture__write_note", input: { text: "parallel note" } });
        }
      }
      const inputTokens = (modelId === "test-alternate" ? 23 : 0) + prompt.reduce((total, message) => total + (
        message.role === "system" ? estimateTokens(message.content) :
          4 + message.content.reduce((sum, part) => {
            if (part.type === "file" && part.mediaType.startsWith("image/")) return sum + imageAttachmentTokens;
            return sum + estimateTokens(part.type === "text" ? part.text : JSON.stringify(part));
          }, 0)
      ), 0);
      const usage = {
        ...finish.usage,
        outputTokens: modelId === "test-alternate" ? { total: 3, text: 3, reasoning: 0 } : finish.usage.outputTokens,
        inputTokens: { ...finish.usage.inputTokens, total: inputTokens, noCache: inputTokens },
      };

      if (!lastTool && deletion) calls.push({ name: "deleteLibraryItem", input: { libraryItemId: text.slice(12) } });
      if (!lastTool && searching) calls.push({ name: "searchLibrary", input: { query: text.slice(15) } });
      const slowArtifact = text === "slow artifact input";
      const largeArtifact = text === "large artifact input";
      if (!lastTool && (slowArtifact || largeArtifact)) {
        const content = largeArtifact ? "x".repeat(41_000) + "preview-end" : "# 计划";
        calls.push({ name: "createArtifact", input: { title: "慢速计划", kind: "markdown", content } });
      }
      if (!lastTool && text === "create artifacts") {
        calls.push(
          { name: "createArtifact", input: { title: "计划", kind: "markdown", content: "# 原始计划" } },
          { name: "createArtifact", input: { title: "示例代码", kind: "code", language: "javascript", content: "const answer = 42;" } },
        );
      }
      if (!lastTool && (text === "publish plan" || retryCase && !isRetry)) {
        calls.push({ name: "createArtifact", input: { title: "计划", kind: "markdown", content: "# 待发布计划" } });
      }
      if (lastTool?.type === "tool-result" && lastTool.toolName === "createArtifact" && artifact?.artifactId && text === "publish plan") {
        calls.push({ name: "publishArtifact", input: { artifactId: artifact.artifactId } });
      }
      if (retryCase && !isRetry && lastTool?.type === "tool-result" && lastTool.toolName === "createArtifact" && artifact?.artifactId) {
        calls.push({
          name: "updateArtifact",
          input: { artifactId: artifact.artifactId, title: "过期更新", content: "不能覆盖当前版本", expectedVersion: 99 },
        });
      }
      if (!lastTool && text.startsWith("publish artifact ")) {
        calls.push({ name: "publishArtifact", input: { artifactId: text.slice(17) } });
      }
      if (text === "update from v2") {
        const priorUpdate = prompt.flatMap((message) => message.role === "tool" ? message.content : [])
          .findLast((part) => part.type === "tool-result" && part.toolName === "updateArtifact");
        const output = priorUpdate?.type === "tool-result" && priorUpdate.output.type === "json" ? priorUpdate.output.value : null;
        const previous = output as { artifactId?: string } | null;
        const expectedVersion = !lastTool ? 2 : artifact?.status === "version_conflict" ? artifact.currentVersion : undefined;
        const artifactId = !lastTool ? previous?.artifactId : artifact?.artifactId;
        if (artifactId && expectedVersion !== undefined) {
          calls.push({
            name: "updateArtifact",
            input: { artifactId, title: "分支更新", content: "# 分支内容", expectedVersion },
          });
        }
      }
      if (!lastTool && text.startsWith("update artifact ")) {
        calls.push({
          name: "updateArtifact",
          input: { artifactId: text.slice(16), title: "更新计划", content: "# Agent 更新", expectedVersion: 1 },
        });
      }

      return {
        stream: new ReadableStream({
          async start(controller) {
            if (calls.length) {
              if (slowArtifact || largeArtifact || mcpPayload) {
                controller.enqueue({ type: "text-start", id: "opening" });
                controller.enqueue({ type: "text-delta", id: "opening", delta: mcpPayload ? "正在准备查询。" : "正在准备产物。" });
                controller.enqueue({ type: "text-end", id: "opening" });
                const id = "call-" + prompt.length + "-0";
                const call = calls[0];
                const input = JSON.stringify(call.input);
                const firstDelta = mcpPayload ? '{"query":"preview-start' : '{"title":"慢速计划"';
                controller.enqueue({ type: "tool-input-start", id, toolName: call.name });
                await delay(2_000);
                controller.enqueue({ type: "tool-input-delta", id, delta: firstDelta });
                await delay(2_500);
                controller.enqueue({ type: "tool-input-delta", id, delta: input.slice(firstDelta.length) });
                controller.enqueue({ type: "tool-input-end", id });
              }
              calls.forEach((call, index) => controller.enqueue({
                type: "tool-call", toolCallId: "call-" + prompt.length + "-" + index, toolName: call.name, input: JSON.stringify(call.input),
              }));
              controller.enqueue({ ...finish, usage, finishReason: { unified: "tool-calls", raw: "tool-calls" } });
            } else if (text === "fail model request" && modelId !== "test-alternate" || retryCase && artifact?.status === "version_conflict") {
              controller.enqueue({ type: "error", error: new Error("Fixture model request failure") });
            } else if (text === "stream reasoning") {
              controller.enqueue({ type: "reasoning-start", id: "thought" });
              await delay(700);
              controller.enqueue({ type: "reasoning-delta", id: "thought", delta: "先检查已知条件。" });
              await delay(700);
              controller.enqueue({ type: "reasoning-delta", id: "thought", delta: "\n再比较候选方案。" });
              await delay(1_600);
              controller.enqueue({ type: "reasoning-end", id: "thought" });
              await delay(300);
              controller.enqueue({ type: "text-start", id: "reply" });
              controller.enqueue({ type: "text-delta", id: "reply", delta: "推理完成后的答复。" });
              controller.enqueue({ type: "text-end", id: "reply" });
              controller.enqueue({ ...finish, usage });
            } else {
              controller.enqueue({ type: "text-start", id: "reply" });
              if (text === "ttft wait" || text === "ttft retry") {
                controller.enqueue({ type: "text-delta", id: "reply", delta: " " });
                await delay(1_500, undefined, { signal: abortSignal });
                if (text === "ttft retry" && !isRetry) {
                  controller.enqueue({ type: "text-delta", id: "reply", delta: "失败前的回复。" });
                  controller.enqueue({ type: "text-end", id: "reply" });
                  await delay(250, undefined, { signal: abortSignal });
                  controller.enqueue({ type: "error", error: new Error("Fixture retry failure") });
                  controller.close();
                  return;
                }
                controller.enqueue({ type: "text-delta", id: "reply", delta: "首个可见分片。 " });
                await delay(800, undefined, { signal: abortSignal });
              }
              const slow = text.startsWith("slow");
              if (slow) {
                controller.enqueue({ type: "text-delta", id: "reply", delta: "前缀。 " });
                await new Promise((resolve) => setTimeout(resolve, text === "slow reconnect" || text === "slow assistant branch" ? 2500 : 1800));
              }
              const entries = Array.isArray(data) ? data as { title: string; url: string }[] : [];
              const baseline = system.includes("<conversation_summary>")
                ? "；模型收到 " + prompt.filter(({ role }) => role !== "system").length + " 条消息和历史摘要" : "";
              const response = deletion && artifact?.status ? "删除决断：" + artifact.status + baseline
                : mcpResult?.status === "rejected" && mcpResult.message ? "MCP rejected: " + mcpResult.message
                : (mcpLookup || mcpWriting) && mcpResult?.status === "ok" ? "MCP result: " + mcpResult.text
                : mcpWriting && mcpResult?.status === "error" ? "MCP error: " + mcpResult.error
                : mcpLarge && mcpResult?.text ? `MCP result length: ${mcpResult.text.length}`
                : (mcpFailure || mcpCrash) && mcpResult ? "MCP error: " + (mcpResult.text ?? mcpResult.error)
                : searching ? entries.map((entry) => "[" + entry.title + "](" + entry.url + ")").join("\n") || "没有相关条目"
                : retryCase ? "已从已有产物继续"
                : text.startsWith("update artifact ") && artifact?.version ? "已保存为 v" + artifact.version
                : text === "long transcript" ? Array.from({ length: 80 }, (_, index) => "第 " + (index + 1) + " 段").join("\n\n")
                : text === "inspect context" ? "模型收到 " + prompt.filter(({ role }) => role !== "system").length + " 条消息"
                : text === "inspect attachments" || text === "" ? inspectAttachments(prompt)
                : text === "inspect tool history" ? JSON.stringify({
                  call: prompt.some((message) => message.role === "assistant" && message.content.some(
                    (part) => part.type === "tool-call" && part.toolCallId === "historical-tool",
                  )),
                  result: prompt.find((message) => message.role === "tool" && message.content.some(
                    (part) => part.type === "tool-result" && part.toolCallId === "historical-tool",
                  ))?.content[0],
                })
                : text === "inspect compacted context" ? JSON.stringify({
                  summary: system.split("<conversation_summary>\n")[1]?.split("\n</conversation_summary>")[0],
                  messages: prompt.filter(({ role }) => role !== "system").length,
                  earlyMessage: JSON.stringify(prompt).includes("first historical message"),
                })
                : "已收到：" + text;
              controller.enqueue({ type: "text-delta", id: "reply", delta: response });
              controller.enqueue({ type: "text-end", id: "reply" });
              controller.enqueue({ ...finish, usage });
            }
            controller.close();
          },
        }),
      };
    },
  });
}
