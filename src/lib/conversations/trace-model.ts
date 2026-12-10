import { wrapLanguageModel } from "ai";
import type { TraceResult, TraceStart } from "./trace-store";

type Model = Parameters<typeof wrapLanguageModel>[0]["model"];

export function observeModelSteps(model: Model, start: (input: TraceStart) => number,
  update: (span: number, result: TraceResult) => void,
): Model {
  let stepIndex = 0;
  return wrapLanguageModel({
    model,
    middleware: {
      specificationVersion: "v3",
      async wrapStream({ doStream }) {
        const id = start({ kind: "step", stepIndex: ++stepIndex });
        const response = await doStream();
        let failed = false;
        return {
          ...response,
          stream: response.stream.pipeThrough(new TransformStream({
            transform(part, controller) {
              if (part.type === "error") failed = true;
              if (part.type === "finish") {
                const finishReason = part.finishReason.unified;
                const error = failed || finishReason === "error";
                update(id, {
                  status: error ? "failed" : "completed", finishReason,
                  inputTokens: part.usage.inputTokens.total, outputTokens: part.usage.outputTokens.total,
                  error: error ? "模型请求失败。" : null,
                });
                if (!failed && error) controller.enqueue({ type: "error", error: new Error("Model stream finished with an error") });
              }
              controller.enqueue(part);
            },
          })),
        };
      },
    },
  });
}
