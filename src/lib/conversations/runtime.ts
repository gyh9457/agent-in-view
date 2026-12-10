import { openConversationDatabase } from "./connection";
import { RunService } from "./run-service";
import { createStore } from "./store";

const registry = globalThis as typeof globalThis & { conversationServices?: Map<string, RunService> };

export function getService() {
  const filename = process.env.AGENT_IN_VIEW_DB || "data/agent-in-view.db";
  const services = registry.conversationServices ??= new Map<string, RunService>();
  let service = services.get(filename);
  if (!service) {
    service = new RunService(createStore(openConversationDatabase(filename)));
    services.set(filename, service);
  }
  return service;
}

export function getStore() {
  return getService().store;
}
