import { randomUUID } from "node:crypto";
import { defineConfig } from "@playwright/test";

const port = 3187;

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.e2e.ts",
  workers: 1,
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
      OPENAI_CONTEXT_WINDOW: "1200",
      OPENAI_COMPACTION_THRESHOLD: "0.8",
      AGENT_IN_VIEW_DB: `test-results/playwright-${randomUUID()}.db`,
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
});
