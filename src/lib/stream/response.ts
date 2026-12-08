import { createUIMessageStream, createUIMessageStreamResponse } from "ai";
import type { TaskService } from "@/lib/agent/task-service";
import type { TaskMessage } from "@/lib/task";

export function runStream(
  service: TaskService, id: string, runId: string, afterSeq: number, signal: AbortSignal, disconnect = false,
) {
  const stream = createUIMessageStream<TaskMessage>({
    async execute({ writer }) {
      let started = false;
      for await (const event of service.events(id, runId, afterSeq, signal)) {
        if (!started) {
          writer.write({ type: "start", messageId: runId });
          started = true;
        }
        const { snapshot } = service.recover(id);
        writer.write({
          type: "data-progress", id: String(event.seq),
          data: snapshot.lastSeq === event.seq && snapshot.lastRunId === runId ? { ...event, snapshot } : event,
        });
        if (disconnect) break;
      }
    },
  });
  return createUIMessageStreamResponse({ stream });
}
