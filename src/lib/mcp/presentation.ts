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
