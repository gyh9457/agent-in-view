import { ApiError } from "./api";

export type ConnectionState = "connected" | "reconnecting" | "offline";

export type ConnectionEnvironment = {
  networkEvents: EventTarget;
  visibilityEvents: EventTarget;
  isOnline: () => boolean;
  isVisible: () => boolean;
};

export function browserConnectionEnvironment(): ConnectionEnvironment | undefined {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  return {
    networkEvents: window,
    visibilityEvents: document,
    isOnline: () => window.navigator.onLine !== false,
    isVisible: () => document.visibilityState === "visible",
  };
}

export class ConnectionRetriesExhausted extends Error {
  constructor(cause: unknown) {
    super("连接中断，无法自动续传。", { cause });
  }
}

export async function retryConnection<T>(
  signal: AbortSignal,
  environment: ConnectionEnvironment | undefined,
  report: (state: ConnectionState) => void,
  random: () => number,
  connect: (signal: AbortSignal, received: () => void) => Promise<T>,
  canRetry = () => true,
): Promise<T> {
  let retries = 0;
  let offlineEvent = false;
  let attempt: AbortController | undefined;
  let wake: (() => void) | undefined;
  const offline = () => offlineEvent || environment?.isOnline() === false;
  const onOffline = () => {
    offlineEvent = true;
    report("offline");
    attempt?.abort();
    wake?.();
  };
  const onOnline = () => {
    const wasOffline = offlineEvent;
    offlineEvent = false;
    if (wasOffline && !offline()) report("reconnecting");
    wake?.();
  };
  const onVisibility = () => {
    if (environment?.isVisible() && !offline()) wake?.();
  };
  const wait = (delay?: number) => new Promise<void>((resolve) => {
    signal.throwIfAborted();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      wake = undefined;
      resolve();
    };
    const timer = delay === undefined ? undefined : setTimeout(done, delay);
    wake = done;
    signal.addEventListener("abort", done, { once: true });
  });
  const received = () => {
    retries = 0;
    report("connected");
  };

  environment?.networkEvents.addEventListener("offline", onOffline);
  environment?.networkEvents.addEventListener("online", onOnline);
  environment?.visibilityEvents.addEventListener("visibilitychange", onVisibility);
  try {
    for (;;) {
      signal.throwIfAborted();
      if (offline()) {
        report("offline");
        do {
          await wait();
          signal.throwIfAborted();
        } while (offline());
        report("reconnecting");
      }

      attempt = new AbortController();
      const attemptSignal = AbortSignal.any([signal, attempt.signal]);
      let delay: number;
      try {
        const result = await connect(attemptSignal, received);
        attemptSignal.throwIfAborted();
        return result;
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof ApiError && error.status >= 400 && error.status < 500) throw error;
        if (!canRetry()) throw error;
        if (attempt.signal.aborted || offline()) {
          if (!offline()) report("reconnecting");
          continue;
        }
        if (retries === 12) throw new ConnectionRetriesExhausted(error);
        report("reconnecting");
        const cap = Math.min(500 * 2 ** retries++, 15_000);
        delay = cap * (0.5 + random() * 0.5);
      } finally {
        attempt.abort();
        attempt = undefined;
      }
      if (!offline()) await wait(delay);
    }
  } finally {
    environment?.networkEvents.removeEventListener("offline", onOffline);
    environment?.networkEvents.removeEventListener("online", onOnline);
    environment?.visibilityEvents.removeEventListener("visibilitychange", onVisibility);
  }
}

export async function readWithSilenceTimeout<T>(reader: ReadableStreamDefaultReader<T>, signal: AbortSignal, timeoutMs: number) {
  signal.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([reader.read(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("SSE read timed out")), timeoutMs);
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    })]);
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
}
