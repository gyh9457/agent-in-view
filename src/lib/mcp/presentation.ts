import type { ToolUIPart } from "ai";
import type { ApprovalStatus, RunTraceSummary } from "@/lib/conversations/contracts";

export function parseMcpToolName(name: string, knownServerIds: Iterable<string> = []) {
  const match = /^mcp__([a-zA-Z0-9_-]+?)__([a-zA-Z0-9_-]+)$/.exec(name);
  if (!match) return null;
  let [, serverId, toolName] = match;
  for (const id of knownServerIds) {
    const prefix = `mcp__${id}__`;
    if (id.length > serverId.length && name.startsWith(prefix) && name.length > prefix.length) {
      serverId = id;
      toolName = name.slice(prefix.length);
    }
  }
  return { serverId, toolName };
}

export function getMcpToolStatus({ state, outputStatus, approvalStatus, runStatus }: {
  state: ToolUIPart["state"];
  outputStatus?: NonNullable<ReturnType<typeof inspectMcpOutput>>["status"];
  approvalStatus?: ApprovalStatus;
  runStatus?: RunTraceSummary["status"];
}) {
  if (outputStatus === "rejected" || approvalStatus === "rejected" || state === "output-denied") return "rejected";
  if (approvalStatus === "cancelled") return "cancelled";
  if (outputStatus === "error" || state === "output-error") return "failed";
  if (state === "output-available") return "completed";
  if (runStatus === "failed" || runStatus === "stopped") return runStatus;
  if (state === "input-streaming") return "streaming";
  if (approvalStatus === "pending") return "awaiting_approval";
  return "running";
}

export function inspectMcpOutput(output: unknown) {
  if (typeof output !== "object" || output === null || !("status" in output)) return null;
  const { status } = output;
  if (status !== "ok" && status !== "error" && status !== "rejected") return null;
  const fields = output as Record<string, unknown>;
  return {
    status,
    truncated: fields.truncated === true,
    text: typeof fields.text === "string" ? fields.text : undefined,
    error: typeof fields.error === "string" ? fields.error : undefined,
    serverId: typeof fields.serverId === "string" ? fields.serverId : undefined,
    serverName: typeof fields.serverName === "string" ? fields.serverName : undefined,
    toolName: typeof fields.toolName === "string" ? fields.toolName : undefined,
  };
}
