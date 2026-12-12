import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const event = { conversationId: "conversation", type: "run_started" as const, runId: "run" };

it("delivers BroadcastChannel signals and filters the originating tab", async () => {
  vi.stubGlobal("window", Object.assign(new EventTarget(), { BroadcastChannel }));
  const { subscribeTabSync, broadcastTabSync } = await import("@/components/conversations/tab-sync");
  vi.resetModules();
  const remote = await import("@/components/conversations/tab-sync");
  const self = vi.fn();
  const unsubscribeSelf = subscribeTabSync(self);
  let unsubscribeRemote: (() => void) | undefined;
  try {
    const received = new Promise((resolve) => { unsubscribeRemote = remote.subscribeTabSync(resolve); });
    broadcastTabSync(event);
    expect(await received).toEqual({ ...event, tabId: expect.any(String), ts: expect.any(Number) });
    expect(self).not.toHaveBeenCalled();
  } finally {
    unsubscribeSelf();
    unsubscribeRemote?.();
  }
});

it("uses storage events without BroadcastChannel and ignores malformed and self messages", async () => {
  const browser = new EventTarget();
  const setItem = vi.fn();
  vi.stubGlobal("window", Object.assign(browser, { localStorage: { setItem, removeItem: vi.fn() } }));
  const { subscribeTabSync, broadcastTabSync } = await import("@/components/conversations/tab-sync");
  const receive = vi.fn();
  const unsubscribe = subscribeTabSync(receive);
  broadcastTabSync({ ...event, draft: "local text" } as typeof event);
  const [[key, payload]] = setItem.mock.calls;
  const decoded = JSON.parse(payload);
  expect(decoded).toEqual({ ...event, tabId: expect.any(String), ts: expect.any(Number) });
  const dispatch = (newValue: string) => browser.dispatchEvent(Object.assign(new Event("storage"), { key, newValue }));
  dispatch("broken");
  dispatch(payload);
  dispatch(JSON.stringify({ ...decoded, tabId: "another-tab" }));
  expect(receive).toHaveBeenCalledExactlyOnceWith({ ...decoded, tabId: "another-tab" });
  unsubscribe();
  dispatch(JSON.stringify({ ...decoded, tabId: "another-tab" }));
  expect(receive).toHaveBeenCalledTimes(1);
});

it("is safe during SSR and when browser storage is restricted", async () => {
  const { subscribeTabSync, broadcastTabSync } = await import("@/components/conversations/tab-sync");
  expect(() => { subscribeTabSync(vi.fn())(); broadcastTabSync(event); }).not.toThrow();
  const browser = Object.defineProperty(new EventTarget(), "localStorage", {
    get() { throw new DOMException("Blocked", "SecurityError"); },
  });
  vi.stubGlobal("window", browser);
  expect(() => { subscribeTabSync(vi.fn())(); broadcastTabSync(event); }).not.toThrow();
});
