import { setTimeout as wait } from "node:timers/promises";
import { TaskStore } from "@/lib/db/task-store";
import { TaskProblem } from "@/lib/problem";
import { feedback, groupFeedback } from "@/lib/scenarios/feedback";
import { RunBuffer } from "@/lib/stream/run-buffer";
import type { Progress, Scenario } from "@/lib/task";
import { LiveRunner, liveAvailable } from "./live-runner";
import { ReplayRunner } from "./replay-runner";

export class TaskService {
  private readonly activeRuns = new Map<string, RunBuffer>();

  constructor(readonly store: TaskStore, private readonly stepDelayMs = 420) {}

  create(scenario: Scenario) {
    if (scenario === "live" && !liveAvailable()) throw new TaskProblem(409, "请先配置服务端模型参数。");
    return this.store.createTask(scenario);
  }

  recover(id: string) {
    const task = this.store.get(id);
    const runId = task.snapshot.activeRunId;
    if (runId && !this.activeRuns.has(runId)) {
      this.store.interrupt(id, runId);
      return this.store.get(id);
    }
    return task;
  }

  start(id: string, prompt: { id: string; text: string }) {
    const before = this.recover(id).snapshot;
    if (before.status === "idle") this.checkModel(before.scenario);
    const result = this.store.start(id, prompt);
    if (result.started) this.launch(id, result.runId, false);
    return { ...result, disconnect: result.started && before.scenario === "disconnect-resume" };
  }

  retry(id: string, previousRunId: string) {
    const { snapshot } = this.recover(id);
    if (snapshot.status === "failed" || snapshot.status === "interrupted") this.checkModel(snapshot.scenario);
    const result = this.store.retry(id, previousRunId);
    if (result.started) this.launch(id, result.runId, true);
    return result;
  }

  async *events(id: string, runId: string, afterSeq: number, signal: AbortSignal): AsyncGenerator<Progress> {
    const task = this.recover(id);
    const buffer = this.activeRuns.get(runId);
    const message = task.messages.find((entry) => entry.role === "assistant" && entry.id === runId);
    if (task.snapshot.lastRunId !== runId && !message) throw new TaskProblem(409, "找不到所请求的执行轮次。");

    if (!buffer) {
      for (const part of message?.parts ?? []) {
        if (signal.aborted) return;
        if (part.type === "data-progress" && part.data.seq > afterSeq) yield part.data;
      }
      return;
    }

    let index = 0;
    while (!signal.aborted) {
      while (!signal.aborted && index < buffer.events.length) {
        const event = buffer.events[index++];
        if (event.seq > afterSeq) yield event;
      }
      if (buffer.done || signal.aborted) return;
      await buffer.wait(signal);
    }
  }

  private checkModel(scenario: Scenario) {
    if (scenario === "live" && !liveAvailable()) throw new TaskProblem(409, "Live 模式的模型配置不可用。");
  }

  private launch(id: string, runId: string, retry: boolean) {
    const buffer = new RunBuffer();
    this.activeRuns.set(runId, buffer);
    void this.execute(id, runId, retry, buffer).finally(() => {
      buffer.finish();
      this.activeRuns.delete(runId);
    }).catch((error: unknown) => console.error("Could not persist task result", error));
  }

  private publish(id: string, buffer: RunBuffer) {
    const last = this.store.get(id).messages.at(-1)?.parts.at(-1);
    if (last?.type === "data-progress") buffer.publish(last.data);
  }

  private async execute(id: string, runId: string, retry: boolean, buffer: RunBuffer) {
    const { snapshot, messages } = this.store.get(id);
    const retrieve = snapshot.steps.find((step) => step.id === "retrieve");
    const group = snapshot.steps.find((step) => step.id === "group");
    const prompt = messages.find((message) => message.role === "user")?.parts
      .flatMap((part) => part.type === "text" ? [part.text] : []).join("\n") ?? "";
    const pause = () => wait(this.stepDelayMs);

    try {
      const items = retrieve?.outputJson ?? feedback;
      if (retrieve?.status !== "completed") {
        this.store.beginStep(id, runId, "retrieve");
        this.publish(id, buffer);
        await pause();
        this.store.completeStep(id, runId, "retrieve", items, `找到 ${items.length} 条反馈`);
        this.publish(id, buffer);
      }

      const groups = group?.outputJson ?? groupFeedback(items);
      if (group?.status !== "completed") {
        this.store.beginStep(id, runId, "group");
        this.publish(id, buffer);
        await pause();
        this.store.completeStep(id, runId, "group", groups, `归纳为 ${groups.length} 个主题`);
        this.publish(id, buffer);
      }

      this.store.beginStep(id, runId, "draft");
      this.publish(id, buffer);
      await pause();
      if (snapshot.scenario === "tool-failure" && !retry) {
        this.store.fail(id, runId, "生成草稿的工具暂时不可用。检索和归类成果已保存。");
      } else {
        const runner = snapshot.scenario === "live" ? new LiveRunner() : new ReplayRunner();
        const content = await runner.compose({ feedback: items, groups, prompt });
        this.store.finishDraft(id, runId, content);
      }
    } catch (error) {
      console.error("Task execution failed", error instanceof Error ? error.name : "Unknown error");
      this.store.fail(id, runId, "步骤未能完成。可重试并继续使用已经保存的成果。");
    }
    this.publish(id, buffer);
  }
}

const runtime = globalThis as typeof globalThis & { agentInViewService?: TaskService };

export function taskService() {
  return runtime.agentInViewService ??= new TaskService(new TaskStore(process.env.AGENT_IN_VIEW_DB ?? "data/agent-in-view.db"));
}
