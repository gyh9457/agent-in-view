import type { UIMessageChunk } from "ai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ApiError } from "@/components/conversations/api";
import { ConversationTransport } from "@/components/conversations/chat-transport";

const start = { type: "start", messageId: "r1" } as const;
const finish = { type: "finish" } as const;
const heartbeat = { type: "data-heartbeat", data: { ts: 1 } } as const;
const event = (seq: number, chunk: UIMessageChunk): UIMessageChunk => ({
  type: "data-run-event", data: { runId: "r1", seq, chunk },
});

function snapshot(lastSeq = 0) {
  const run = { id: "r1", lastSeq };
  return Response.json({ activeRun: run, lastRun: run, lastSeq, prefix: [] });
}

function subscription(...chunks: UIMessageChunk[]) {
  const encoder = new TextEncoder();
  const cancel = vi.fn();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const send = (chunk: UIMessageChunk) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
  const response = new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      controller = stream;
      chunks.forEach(send);
    },
    cancel,
  }), { headers: { "X-Run-Id": "r1" } });
  return { response, send, cancel };
}

function setup(random = 1) {
  const networkEvents = new EventTarget();
  const visibilityEvents = new EventTarget();
  const onConnectionState = vi.fn();
  const fetch = vi.spyOn(globalThis, "fetch");
  let online = true;
  let visible = true;
  const transport = new ConversationTransport("c1", undefined, {
    silenceTimeoutMs: 1000, random: () => random, onConnectionState,
    environment: { networkEvents, visibilityEvents, isOnline: () => online, isVisible: () => visible },
  });
  return {
    fetch, networkEvents, onConnectionState, transport,
    resume: async (abortSignal?: AbortSignal) => (await transport.reconnectToStream({ chatId: "c1", abortSignal }))!.getReader(),
    setOnline(value: boolean) {
      online = value;
      networkEvents.dispatchEvent(new Event(value ? "online" : "offline"));
    },
    setVisible(value: boolean) {
      visible = value;
      visibilityEvents.dispatchEvent(new Event("visibilitychange"));
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("uses a heartbeat to reset silence and never delivers it to useChat", async () => {
  const { fetch, resume, onConnectionState } = setup();
  const live = subscription(event(1, start));
  fetch.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(live.response);
  const reader = await resume();
  expect((await reader.read()).value).toEqual(start);
  const next = reader.read();
  await vi.advanceTimersByTimeAsync(900);
  live.send(heartbeat);
  await vi.advanceTimersByTimeAsync(900);
  expect(live.cancel).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(2);
  live.send(event(2, finish));
  expect((await next).value).toEqual(finish);
  expect((await reader.read()).done).toBe(true);
  expect(onConnectionState).not.toHaveBeenCalledWith("reconnecting");
  expect(vi.getTimerCount()).toBe(0);
});

test("cancels each silent read, resumes from the last cursor, and resets retries on heartbeat", async () => {
  const { fetch, resume, onConnectionState } = setup();
  const stalled = subscription(event(1, start));
  const heartbeats = subscription(heartbeat);
  const recovered = subscription(event(1, start), event(2, finish));
  fetch.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(stalled.response)
    .mockRejectedValueOnce(new TypeError("unreachable"))
    .mockResolvedValueOnce(heartbeats.response).mockResolvedValueOnce(recovered.response);
  const reader = await resume();
  expect((await reader.read()).value).toEqual(start);
  await vi.advanceTimersByTimeAsync(1000);
  expect(stalled.cancel).toHaveBeenCalledOnce();
  expect(onConnectionState).toHaveBeenLastCalledWith("reconnecting");
  await vi.advanceTimersByTimeAsync(500);
  expect(fetch).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(1000);
  expect(onConnectionState).toHaveBeenLastCalledWith("connected");
  await vi.advanceTimersByTimeAsync(1000);
  expect(heartbeats.cancel).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(500);
  expect(fetch.mock.calls.slice(2).map(([url]) => url)).toEqual(Array(3).fill("/api/conversations/c1/stream?runId=r1&afterSeq=1"));
  expect((await reader.read()).value).toEqual(finish);
  expect((await reader.read()).done).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test.each([["stream", 1], ["snapshot", 0]] as const)("exhausts twelve capped, jittered %s retries", async (target, random) => {
  const { fetch, resume, onConnectionState } = setup(random);
  if (target === "stream") fetch.mockResolvedValueOnce(snapshot());
  fetch.mockRejectedValue(new ApiError(503, "unavailable"));
  const initialCalls = target === "stream" ? 2 : 1;
  const failed = expect(resume().then((reader) => reader.read())).rejects.toThrow("连接中断");
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(initialCalls);
  for (let retry = 0; retry < 12; retry++) {
    const delay = Math.min(500 * 2 ** retry, 15_000) * (0.5 + random * 0.5);
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(fetch).toHaveBeenCalledTimes(initialCalls + retry);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(initialCalls + retry + 1);
  }
  await failed;
  expect(onConnectionState).toHaveBeenLastCalledWith("connected");
  expect(vi.getTimerCount()).toBe(0);
});

test("pauses offline without spending retries and wakes backoff when visible or online", async () => {
  const { fetch, resume, setOnline, setVisible, onConnectionState } = setup();
  fetch.mockResolvedValueOnce(snapshot()).mockRejectedValueOnce(new TypeError("lost"))
    .mockRejectedValueOnce(new TypeError("lost again")).mockResolvedValueOnce(subscription(event(1, finish)).response);
  setOnline(false);
  const pending = resume();
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetch).not.toHaveBeenCalled();
  expect(onConnectionState).toHaveBeenLastCalledWith("offline");
  setOnline(true);
  const reader = await pending;
  await vi.advanceTimersByTimeAsync(0);
  expect(onConnectionState).toHaveBeenLastCalledWith("reconnecting");
  setVisible(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(2);
  setVisible(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).toHaveBeenCalledTimes(3);
  setOnline(false);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(onConnectionState).toHaveBeenLastCalledWith("offline");
  setOnline(true);
  expect((await reader.read()).value).toEqual(finish);
  expect((await reader.read()).done).toBe(true);
  expect(fetch).toHaveBeenCalledTimes(4);
});

test("an offline event interrupts an open stream even when navigator still reports online", async () => {
  const { fetch, networkEvents, resume, onConnectionState } = setup();
  const live = subscription(event(1, start));
  fetch.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(live.response)
    .mockResolvedValueOnce(subscription(event(2, finish)).response);
  const reader = await resume();
  expect((await reader.read()).value).toEqual(start);
  networkEvents.dispatchEvent(new Event("offline"));
  await vi.advanceTimersByTimeAsync(120_000);
  expect(live.cancel).toHaveBeenCalledOnce();
  expect(onConnectionState).toHaveBeenLastCalledWith("offline");
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);

  networkEvents.dispatchEvent(new Event("online"));
  expect((await reader.read()).value).toEqual(finish);
  expect((await reader.read()).done).toBe(true);
  expect(fetch).toHaveBeenLastCalledWith("/api/conversations/c1/stream?runId=r1&afterSeq=1", expect.anything());
});

test.each(["abort", "cancel", "disconnect"])("cleans up a silent subscription on %s", async (stop) => {
  const { fetch, resume, transport, setOnline, setVisible, onConnectionState } = setup();
  const live = subscription(event(1, start));
  fetch.mockResolvedValueOnce(snapshot()).mockResolvedValueOnce(live.response);
  const abort = new AbortController();
  const reader = await resume(abort.signal);
  expect((await reader.read()).value).toEqual(start);
  if (stop === "abort") abort.abort();
  if (stop === "cancel") await reader.cancel();
  if (stop === "disconnect") transport.disconnect();
  expect((await reader.read()).done).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(live.cancel).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  const states = onConnectionState.mock.calls.length;
  setOnline(false);
  setOnline(true);
  setVisible(true);
  expect(onConnectionState).toHaveBeenCalledTimes(states);
  expect(fetch).toHaveBeenCalledTimes(2);
});

test.each(["stream", "snapshot"])("fails immediately on 4xx in %s", async (target) => {
  const { fetch, resume } = setup();
  if (target === "stream") fetch.mockResolvedValueOnce(snapshot());
  fetch.mockResolvedValue(Response.json({ error: "missing" }, { status: 404 }));
  await expect(resume().then((reader) => reader.read())).rejects.toMatchObject({ status: 404, message: "missing" });
  expect(fetch).toHaveBeenCalledTimes(target === "stream" ? 2 : 1);
  expect(vi.getTimerCount()).toBe(0);
});
