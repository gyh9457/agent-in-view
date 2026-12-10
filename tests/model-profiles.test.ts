import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { GET as models } from "@/app/api/models/route";
import { POST as create } from "@/app/api/conversations/route";
import { GET as detail, PATCH as update } from "@/app/api/conversations/[id]/route";
import { POST as send } from "@/app/api/conversations/[id]/chat/route";
import { POST as retry } from "@/app/api/conversations/[id]/retry/route";
import { POST as branch } from "@/app/api/conversations/[id]/branch/route";
import { GET as stream } from "@/app/api/conversations/[id]/stream/route";

afterEach(() => vi.unstubAllEnvs());

const request = (body?: unknown) => new Request("http://local", body === undefined ? undefined : {
  method: "POST", body: JSON.stringify(body),
});
const route = (id: string) => ({ params: Promise.resolve({ id }) });
const finish = async (id: string, runId: string) => (await stream(new Request(
  "http://local?runId=" + runId + "&afterSeq=0",
), route(id))).text();
const recover = async (id: string) => (await detail(request(), route(id))).json();

test("publishes safe metadata, freezes the run model, and calibrates within the selected model", async () => {
  vi.stubEnv("AGENT_IN_VIEW_DB", ":memory:");
  vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "1");
  vi.stubEnv("OPENAI_MODELS", JSON.stringify([
    { id: "alpha", label: "Alpha", model: "upstream-alpha", apiKey: "private-key", baseURL: "https://private.example", default: true },
    { id: "beta", label: "Beta", model: "upstream-beta", contextWindow: 4096, supportsVision: false },
  ]));

  const catalog = await (await models()).json();
  expect(catalog.defaultModelId).toBe("alpha");
  expect(catalog.models[1]).toMatchObject({ id: "beta", label: "Beta", contextWindow: 4096, supportsVision: false });
  expect(JSON.stringify(catalog)).not.toMatch(/private|upstream|apiKey|baseURL/);

  const response = await create(request({ firstMessage: "slow first answer", modelId: "alpha" }));
  expect(response.status).toBe(201);
  const { id, activeRunId, modelId } = await response.json();
  expect(modelId).toBe("alpha");
  expect((await update(request({ modelId: "beta" }), route(id))).status).toBe(409);
  await finish(id, activeRunId);
  expect((await recover(id)).contextUsage.calibrated).toBe(true);

  expect(await (await update(request({ modelId: "beta", title: "Changed" }), route(id))).json()).toMatchObject({
    modelId: "beta", title: "Changed",
  });
  const switched = await recover(id);
  expect(switched.lastRun).toMatchObject({ modelId: "alpha", modelLabel: "Alpha" });
  expect(switched.contextUsage).toMatchObject({ contextWindow: 4096, calibrated: false });

  const sourceMessageId = switched.messages[0].id;
  const inherited = await (await branch(request({ kind: "edit", sourceMessageId, text: "Inherited" }), route(id))).json();
  expect(inherited.modelId).toBe("beta");
  await finish(inherited.id, inherited.activeRunId);
  const overridden = await (await branch(request({ kind: "edit", sourceMessageId, text: "Override", modelId: "alpha" }), route(id))).json();
  expect(overridden.modelId).toBe("alpha");
  await finish(overridden.id, overridden.activeRunId);

  const sent = await send(request({ text: "fail model request", modelId: "alpha" }), route(id));
  await sent.text();
  expect(await recover(id)).toMatchObject({
    conversation: { modelId: "alpha" }, lastRun: { modelId: "alpha", status: "failed" },
  });
  vi.stubEnv("OPENAI_MODELS", JSON.stringify([{ id: "beta", label: "Beta", model: "upstream-beta" }]));
  expect((await recover(id)).lastRun.modelLabel).toBe("Alpha");
  expect((await send(request({ text: "Blocked" }), route(id))).status).toBe(400);
  expect(await (await retry(request(), route(id))).json()).toMatchObject({ error: expect.stringContaining("切换") });
  const resumed = await retry(request({ modelId: "beta" }), route(id));
  expect(resumed.status).toBe(202);
  const run = await resumed.json();
  expect(run).toMatchObject({ modelId: "beta", modelLabel: "Beta" });
  await finish(id, run.id);
});

test("loads a local model catalog and keeps invalid configuration details private", async () => {
  const directory = mkdtempSync(join(tmpdir(), "agent-in-view-models-"));
  try {
    const filename = join(directory, "models.json");
    vi.stubEnv("AGENT_IN_VIEW_TEST_MODEL", "0");
    vi.stubEnv("OPENAI_API_KEY", "global-private-key");
    vi.stubEnv("OPENAI_BASE_URL", "https://global-private.example/v1");
    vi.stubEnv("OPENAI_MODEL", "legacy-model");
    vi.stubEnv("OPENAI_MODELS", "");
    vi.stubEnv("OPENAI_CONTEXT_WINDOW", "2048");
    vi.stubEnv("OPENAI_MODEL_SUPPORTS_VISION", "false");
    expect(await (await models()).json()).toEqual({
      defaultModelId: "default",
      models: [{ id: "default", label: "legacy-model", contextWindow: 2048, supportsVision: false }],
    });

    writeFileSync(filename, JSON.stringify([
      { id: "vision", label: "Vision", model: "upstream", supportsVision: true },
      { id: "text", label: "Text", model: "upstream", default: true, apiKey: "local-private-key", contextWindow: 1024 },
    ]));
    vi.stubEnv("OPENAI_MODELS", filename);
    expect(await (await models()).json()).toEqual({
      defaultModelId: "text",
      models: [
        { id: "vision", label: "Vision", contextWindow: 2048, supportsVision: true },
        { id: "text", label: "Text", contextWindow: 1024, supportsVision: false },
      ],
    });

    writeFileSync(filename, "invalid private contents");
    const invalid = await models();
    expect(invalid.status).toBe(503);
    expect(await invalid.text()).not.toMatch(/private|models\.json/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
