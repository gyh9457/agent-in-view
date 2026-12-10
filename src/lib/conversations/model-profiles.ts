import { readFileSync } from "node:fs";
import { z } from "zod";
import type { ModelCatalog, ModelProfileMetadata } from "./contracts";
import { contextBudget } from "./context-budget";
import { RequestError } from "./http";

export type ModelProfile = ModelProfileMetadata & {
  model: string;
  apiKey?: string;
  baseURL?: string;
  test: boolean;
};

const nonEmpty = z.string().trim().min(1);
const profileConfig = z.strictObject({
  id: nonEmpty.max(100),
  label: nonEmpty,
  model: nonEmpty,
  apiKey: nonEmpty.optional(),
  baseURL: z.url().optional(),
  contextWindow: z.number().int().positive().optional(),
  supportsVision: z.boolean().optional(),
  default: z.boolean().optional(),
});
const catalogConfig = z.array(profileConfig).min(1).refine((profiles) =>
  new Set(profiles.map(({ id }) => id)).size === profiles.length &&
  profiles.filter((profile) => profile.default).length <= 1);

export const modelConfigurationHint = "模型未配置。请在服务端配置 OPENAI_API_KEY、OPENAI_BASE_URL 和 OPENAI_MODEL，或配置 OPENAI_MODELS。";

export function defaultModelSupportsVision() {
  return process.env.OPENAI_MODEL_SUPPORTS_VISION?.trim().toLowerCase() !== "false";
}

function readConfiguredProfiles(source: string) {
  try {
    return catalogConfig.parse(JSON.parse(source.startsWith("[") ? source : readFileSync(source, "utf8")));
  } catch {
    throw new RequestError(503, "OPENAI_MODELS 配置无效，请检查服务端模型目录。");
  }
}

function catalog() {
  const test = process.env.NODE_ENV !== "production" && process.env.AGENT_IN_VIEW_TEST_MODEL === "1";
  const { OPENAI_API_KEY: apiKey, OPENAI_BASE_URL: baseURL, OPENAI_MODEL: model } = process.env;
  const source = process.env.OPENAI_MODELS?.trim();
  const { contextWindow } = contextBudget();
  const supportsVision = defaultModelSupportsVision();
  const configured: z.infer<typeof catalogConfig> = source ? readConfiguredProfiles(source) : test ? [
    { id: "test-vision", label: "测试视觉模型", model: "test-vision", default: true },
    {
      id: "test-small", label: "测试小窗口模型", model: "test-small",
      contextWindow: Math.min(4096, Math.max(1, Math.floor(contextWindow / 2))), supportsVision: false,
    },
    { id: "test-alternate", label: "测试备用模型", model: "test-alternate", supportsVision: true },
  ] : apiKey && baseURL && model ? [{ id: "default", label: model, model }] : [];

  const profiles: ModelProfile[] = configured.map((config) => ({
    id: config.id,
    label: config.label,
    model: config.model,
    apiKey: config.apiKey ?? apiKey,
    baseURL: config.baseURL ?? baseURL,
    contextWindow: config.contextWindow ?? contextWindow,
    supportsVision: config.supportsVision ?? supportsVision,
    test,
  }));
  return { profiles, defaultModelId: configured.find((profile) => profile.default)?.id ?? profiles[0]?.id ?? null };
}

export function publicModelCatalog(): ModelCatalog {
  const { profiles, defaultModelId } = catalog();
  return {
    defaultModelId,
    models: profiles.map(({ id, label, contextWindow, supportsVision }) => ({ id, label, contextWindow, supportsVision })),
  };
}

export function resolveModelProfile(modelId?: string | null, explicit = false): ModelProfile {
  const { profiles, defaultModelId } = catalog();
  const profile = profiles.find(({ id }) => id === (modelId ?? defaultModelId));
  if (!profile) {
    if (modelId) throw new RequestError(400, explicit ? "找不到此模型，请选择可用模型。" : "此会话的模型已不可用，请切换到可用模型。");
    throw new RequestError(503, modelConfigurationHint);
  }
  if (!profile.test && (!profile.apiKey || !profile.baseURL)) throw new RequestError(503, modelConfigurationHint);
  return profile;
}

export function readableModelProfile(modelId: string | null) {
  try {
    return resolveModelProfile(modelId);
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    return undefined;
  }
}
