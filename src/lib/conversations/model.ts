import type { LanguageModel } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { RequestError } from "./http";

function usesTestModel() {
  return process.env.NODE_ENV !== "production" && process.env.AGENT_IN_VIEW_TEST_MODEL === "1";
}

export const modelConfigurationHint = "模型未配置。请在服务端配置 OPENAI_API_KEY、OPENAI_BASE_URL 和 OPENAI_MODEL。";

export function hasModelConfiguration() {
  return usesTestModel() || Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_BASE_URL && process.env.OPENAI_MODEL);
}

export async function getModel(purpose: "conversation" | "compaction" = "conversation"): Promise<LanguageModel> {
  if (usesTestModel()) {
    const { createFakeModel } = await import("../../../tests/fixtures/model");
    return createFakeModel();
  }
  const { OPENAI_API_KEY: apiKey, OPENAI_BASE_URL: baseURL, OPENAI_MODEL: model } = process.env;
  if (!apiKey || !baseURL || !model) {
    throw new RequestError(503, modelConfigurationHint);
  }
  const modelId = purpose === "compaction" ? process.env.OPENAI_COMPACTION_MODEL?.trim() || model : model;
  return createOpenAICompatible({ name: "local-workbench", apiKey, baseURL }).chatModel(modelId);
}
