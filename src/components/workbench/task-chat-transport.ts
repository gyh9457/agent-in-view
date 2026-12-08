import { DefaultChatTransport, type ChatTransport, type UIMessageChunk } from "ai";
import type { TaskMessage } from "@/lib/task";

type ProgressPart = Extract<TaskMessage["parts"][number], { type: "data-progress" }>;

export class TaskChatTransport extends DefaultChatTransport<TaskMessage> {
  override async reconnectToStream(options: Parameters<ChatTransport<TaskMessage>["reconnectToStream"]>[0]) {
    const stream = await super.reconnectToStream(options);
    const resume = options.body as { runId?: string; recoveredParts?: ProgressPart[] } | undefined;
    const recovered = resume?.recoveredParts;
    if (!stream || !recovered?.length) return stream;

    // The wire response is a suffix. Rebuild the assistant message from the
    // recovered prefix and that suffix when useChat replaces it by message ID.
    return stream.pipeThrough(new TransformStream<UIMessageChunk, UIMessageChunk>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        if (chunk.type === "start" && chunk.messageId === resume?.runId) {
          for (const part of recovered) controller.enqueue(part);
        }
      },
    }));
  }
}
