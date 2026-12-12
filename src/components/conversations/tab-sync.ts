const channelName = "agent-in-view:tab-sync";
const storageKey = channelName + ":event";
const eventTypes = [
  "run_started", "run_finished", "approval_decided",
  "artifact_updated", "conversation_updated", "conversation_deleted",
] as const;

export type TabSyncEventType = typeof eventTypes[number];
type Signal = { conversationId: string; type: TabSyncEventType; runId?: string };
type Message = Signal & { tabId: string; ts: number };
type Listener = (message: Message) => void;

const listeners = new Set<Listener>();
let tabId: string | undefined;
let channel: BroadcastChannel | undefined;

function getTabId() {
  return tabId ??= window.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
}

function openChannel() {
  try {
    return typeof window.BroadcastChannel === "function" ? new window.BroadcastChannel(channelName) : undefined;
  } catch {
    return undefined;
  }
}

function receive(value: unknown) {
  if (!value || typeof value !== "object") return;
  const { tabId, conversationId, type, runId, ts } = value as Partial<Message>;
  if (typeof tabId !== "string" || tabId === getTabId() || typeof conversationId !== "string" ||
    !type || !eventTypes.includes(type) || (runId !== undefined && typeof runId !== "string") ||
    typeof ts !== "number" || !Number.isFinite(ts)) return;
  for (const listener of listeners) listener({ tabId, conversationId, type, runId, ts });
}

const onMessage = (event: MessageEvent) => receive(event.data);
const onStorage = (event: StorageEvent) => {
  if (event.key !== storageKey || !event.newValue) return;
  let value: unknown;
  try { value = JSON.parse(event.newValue); } catch { return; }
  receive(value);
};

export function subscribeTabSync(listener: Listener) {
  if (typeof window === "undefined") return () => {};
  if (!listeners.size) {
    channel = openChannel();
    channel?.addEventListener("message", onMessage);
    window.addEventListener("storage", onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    channel?.close();
    channel = undefined;
    window.removeEventListener("storage", onStorage);
  };
}

export function broadcastTabSync({ conversationId, type, runId }: Signal) {
  if (typeof window === "undefined") return;
  const message: Message = { tabId: getTabId(), conversationId, type, runId, ts: Date.now() };
  const sender = channel ?? openChannel();
  try {
    if (sender) {
      sender.postMessage(message);
      return;
    }
  } catch {
    // Fall back to storage if the browser blocks the channel.
  } finally {
    if (sender !== channel) sender?.close();
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(message));
    window.localStorage.removeItem(storageKey);
  } catch {
    // Synchronization is optional in browsers that block both transports.
  }
}
