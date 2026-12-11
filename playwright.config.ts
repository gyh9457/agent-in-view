import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { defineConfig } from "@playwright/test";

const port = Number(process.env.PLAYWRIGHT_PORT || 3187);
const mcpCallLog = join(__dirname, "test-results", "mcp-calls.log");

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.e2e.ts",
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  metadata: { mcpCallLog },
  use: { baseURL: `http://127.0.0.1:${port}`, browserName: "chromium" },
  webServer: {
    command: `pnpm dev --hostname 127.0.0.1 --port ${port}`,
    url: `http://127.0.0.1:${port}`,
    timeout: 90_000,
    env: {
      OPENAI_API_KEY: "",
      OPENAI_MODELS: "",
      OPENAI_MODEL_SUPPORTS_VISION: "",
      AGENT_IN_VIEW_E2E: "1",
      AGENT_IN_VIEW_TEST_MODEL: "1",
      MCP_SERVERS: JSON.stringify([
        {
          id: "fixture", name: "测试文档服务", transport: "stdio", command: process.execPath,
          args: [join(__dirname, "tests/fixtures/mcp-server.mjs")],
          env: { MCP_FIXTURE_CALL_LOG: mcpCallLog },
          autoApproveTools: ["lookup_doc", "fail_tool", "echo_large"],
        },
        { id: "disabled", name: "测试停用服务", transport: "stdio", command: process.execPath, enabled: false, approval: "never" },
      ]),
      OPENAI_CONTEXT_WINDOW: "1200",
      OPENAI_COMPACTION_THRESHOLD: "0.8",
      AGENT_IN_VIEW_DB: `test-results/playwright-${randomUUID()}.db`,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
