import type { Progress } from "@/lib/task";

export class RunBuffer {
  readonly events: Progress[] = [];
  private listeners = new Set<() => void>();
  done = false;

  publish(event: Progress) {
    this.events.push(event);
    this.notify();
  }

  finish() {
    this.done = true;
    this.notify();
  }

  wait(signal: AbortSignal): Promise<void> {
    if (this.done || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const release = () => {
        this.listeners.delete(release);
        signal.removeEventListener("abort", release);
        resolve();
      };
      this.listeners.add(release);
      signal.addEventListener("abort", release, { once: true });
    });
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }
}
