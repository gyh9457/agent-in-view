import { MockLanguageModelV3 } from "ai/test";

const finish = {
  type: "finish",
  finishReason: { unified: "stop", raw: "stop" },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: 1, text: 1, reasoning: 0 },
  },
} as const;

export function createFakeModel() {
  return new MockLanguageModelV3({
    async doStream({ prompt }) {
      const user = prompt.findLast((message) => message.role === "user");
      const text = user?.content.map((part) => part.type === "text" ? part.text : "").join("") ?? "";
      const last = prompt.at(-1);
      const lastTool = last?.role === "tool" ? last.content[0] : null;
      const toolOutput = lastTool?.type === "tool-result" ? lastTool.output : null;
      const data = toolOutput?.type === "json" ? toolOutput.value : null;
      const artifact = data as { artifactId?: string; version?: number; status?: string } | null;
      const deletion = text.startsWith("delete item ");
      const searching = text.startsWith("search library ");
      const retryCase = text === "fail after artifact";
      const isRetry = prompt.some((message) => message.role === "system" && message.content.includes("这是用户发起的重试"));
      const calls: { name: string; input: object }[] = [];

      if (!lastTool && deletion) calls.push({ name: "deleteLibraryItem", input: { libraryItemId: text.slice(12) } });
      if (!lastTool && searching) calls.push({ name: "searchLibrary", input: { query: text.slice(15) } });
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
              calls.forEach((call, index) => controller.enqueue({
                type: "tool-call", toolCallId: "call-" + prompt.length + "-" + index, toolName: call.name, input: JSON.stringify(call.input),
              }));
              controller.enqueue({ ...finish, finishReason: { unified: "tool-calls", raw: "tool-calls" } });
            } else if (text === "fail model request") {
              controller.enqueue({ type: "error", error: new Error("Fixture model request failure") });
            } else {
              controller.enqueue({ type: "text-start", id: "reply" });
              const slow = text.startsWith("slow");
              if (slow) {
                controller.enqueue({ type: "text-delta", id: "reply", delta: "前缀。 " });
                await new Promise((resolve) => setTimeout(resolve, text === "slow reconnect" ? 2500 : 1800));
              }
              const entries = Array.isArray(data) ? data as { title: string; url: string }[] : [];
              const response = deletion && artifact?.status ? "删除决断：" + artifact.status
                : searching ? entries.map((entry) => "[" + entry.title + "](" + entry.url + ")").join("\n") || "没有相关条目"
                : retryCase ? "已从已有产物继续"
                : text === "long transcript" ? Array.from({ length: 80 }, (_, index) => "第 " + (index + 1) + " 段").join("\n\n")
                : text === "inspect context" ? "模型收到 " + prompt.filter(({ role }) => role !== "system").length + " 条消息"
                : "已收到：" + text;
              controller.enqueue({ type: "text-delta", id: "reply", delta: response });
              controller.enqueue({ type: "text-end", id: "reply" });
              controller.enqueue(finish);
            }
            controller.close();
          },
        }),
      };
    },
  });
}
