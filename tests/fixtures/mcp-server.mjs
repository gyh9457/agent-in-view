import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, InitializeRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";

const { MCP_FIXTURE_START_LOG, MCP_FIXTURE_CALL_LOG, MCP_FIXTURE_NOTE_LOG, MCP_FIXTURE_CRASH_MARKER, MCP_FIXTURE_SECRET } = process.env;
if (MCP_FIXTURE_START_LOG) appendFileSync(MCP_FIXTURE_START_LOG, `${process.pid}\n`);

const emptyInput = { type: "object", properties: {} };
const lookupNames = process.env.MCP_FIXTURE_LOOKUP_NAMES ? JSON.parse(process.env.MCP_FIXTURE_LOOKUP_NAMES) : ["lookup_doc"];
const tools = [
  ...lookupNames.map((name) => ({
    name, description: "Look up a fixture document.", annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { query: { type: "string" } } },
  })),
  {
    name: "write_note", description: "Record a fixture note.",
    inputSchema: { type: "object", properties: { text: { type: "string" } } },
  },
  { name: "echo_large", description: "Return a large mixed-content result.", inputSchema: emptyInput },
  {
    name: "fail_tool", description: "Simulate a fixture failure.",
    inputSchema: { type: "object", properties: { mode: { enum: ["error", "isError", "timeout"] } } },
  },
  { name: "crash_once", description: "Crash once, then succeed after reconnecting.", inputSchema: emptyInput },
];

const server = new Server({ name: "agent-in-view-fixture", version: "1.0.0" }, { capabilities: { tools: {} } });
const text = (value) => ({ type: "text", text: value });
let notes = 0;

function waitForCancellation(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

server.setRequestHandler(ListToolsRequestSchema, async (_, { signal }) => {
  if (process.env.MCP_FIXTURE_LIST_TIMEOUT === "1") await waitForCancellation(signal);
  return { tools };
});

server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  if (MCP_FIXTURE_CALL_LOG) appendFileSync(MCP_FIXTURE_CALL_LOG, `${params.name}\n`);
  const args = params.arguments ?? {};
  if (lookupNames.includes(params.name)) return { content: [text(`Fixture document: ${args.query ?? "default"}`)] };
  switch (params.name) {
    case "write_note":
      while (process.env.MCP_FIXTURE_NOTE_GATE && !existsSync(process.env.MCP_FIXTURE_NOTE_GATE)) {
        await delay(10, undefined, { signal });
      }
      if (MCP_FIXTURE_NOTE_LOG) appendFileSync(MCP_FIXTURE_NOTE_LOG, `${JSON.stringify(args)}\n`);
      return { content: [text(`Fixture note ${++notes} recorded.`)] };
    case "echo_large":
      return {
        content: [
          { type: "image", data: "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", mimeType: "image/gif" },
          { type: "resource", resource: { uri: "fixture://text", text: "Fixture text resource." } },
          { type: "resource", resource: { uri: "fixture://binary", blob: "Zml4dHVyZSBiaW5hcnk=", mimeType: "application/octet-stream" } },
          { type: "resource_link", uri: "fixture://link", name: "Linked resource" },
          text("x".repeat(20_000)),
        ],
      };
    case "fail_tool":
      if (args.mode === "timeout") return waitForCancellation(signal);
      if (args.mode === "isError") return { isError: true, content: [text("Fixture soft failure.")] };
      throw new Error(`Fixture request failed: ${MCP_FIXTURE_SECRET ?? "no secret"}`);
    case "crash_once":
      if (!MCP_FIXTURE_CRASH_MARKER || !existsSync(MCP_FIXTURE_CRASH_MARKER)) {
        if (MCP_FIXTURE_CRASH_MARKER) writeFileSync(MCP_FIXTURE_CRASH_MARKER, "1");
        process.exit(1);
      }
      return { content: [text("Fixture reconnected.")] };
    default:
      throw new Error("Unknown fixture tool.");
  }
});

const initializeMarker = process.env.MCP_FIXTURE_INITIALIZE_HANG_ONCE;
if (initializeMarker && !existsSync(initializeMarker)) {
  server.setRequestHandler(InitializeRequestSchema, () => {
    writeFileSync(initializeMarker, String(process.pid));
    return new Promise(() => {});
  });
  // Keep running after stdin closes to exercise forced cleanup.
  setInterval(() => {}, 60_000);
} else {
  process.stdin.once("end", () => process.exit(0));
}
await server.connect(new StdioServerTransport());
