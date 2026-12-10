import type { LanguageModel } from "ai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { RequestError } from "./http";

function usesTestModel() {
  return process.env.NODE_ENV !== "production" && process.env.AGENT_IN_VIEW_TEST_MODEL === "1";
}

export const modelConfigurationHint = "模型未配置。请在服务端配置 OPENAI_API_KEY、OPENAI_BASE_URL 和 OPENAI_MODEL。";
export const visionUnsupported = "当前模型不支持图片输入，请切换到支持视觉的模型或移除图片后重试。";

export function modelSupportsVision() {
  return process.env.OPENAI_MODEL_SUPPORTS_VISION?.trim().toLowerCase() !== "false";
}

const visionErrorPattern = /\b(?:vision|image_url|image[ _-]inputs?|multi[ -]?modal|does not support (?:\w+ ){0,3}images?|unsupported content type)\b/i;

export function isVisionRequestError(error: unknown) {
  if (typeof error !== "object" || error === null || !("statusCode" in error)) return false;
  const { statusCode } = error;
  if (typeof statusCode !== "number" || statusCode < 400 || statusCode >= 500) return false;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  const body = "responseBody" in error && typeof error.responseBody === "string" ? error.responseBody : "";
  return visionErrorPattern.test(message) || visionErrorPattern.test(body);
}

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
