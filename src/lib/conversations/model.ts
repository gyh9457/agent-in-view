import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { modelConfigurationHint, readableModelProfile, resolveModelProfile, type ModelProfile } from "./model-profiles";
import { RequestError } from "./http";
export { modelConfigurationHint } from "./model-profiles";

export const visionUnsupported = "当前模型不支持图片输入，请切换到支持视觉的模型或移除图片后重试。";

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
  return readableModelProfile(null) !== undefined;
}

export async function getModel(profile: ModelProfile = resolveModelProfile(), purpose: "conversation" | "compaction" = "conversation") {
  if (profile.test) {
    const { createFakeModel } = await import("../../../tests/fixtures/model");
    return createFakeModel(profile.id);
  }
  const { apiKey, baseURL, model } = profile;
  if (!apiKey || !baseURL) throw new RequestError(503, modelConfigurationHint);
  const modelId = purpose === "compaction" ? process.env.OPENAI_COMPACTION_MODEL?.trim() || model : model;
  return createOpenAICompatible({ name: "local-workbench", apiKey, baseURL }).chatModel(modelId);
}
