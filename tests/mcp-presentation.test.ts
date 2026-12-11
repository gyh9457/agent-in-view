import { describe, expect, test } from "vitest";
import { getMcpToolStatus, inspectMcpOutput, parseMcpToolName } from "@/lib/mcp/presentation";

describe("MCP tool presentation", () => {
  test("reads namespaced tools and preserves separators inside the tool name", () => {
    expect(parseMcpToolName("mcp__local-docs__read__page")).toEqual({ serverId: "local-docs", toolName: "read__page" });
  });

  test("uses the known server ID when it contains a namespace separator", () => {
    expect(parseMcpToolName("mcp__local__docs__read", ["local", "local__docs"])).toEqual({ serverId: "local__docs", toolName: "read" });
  });

  test.each(["deleteLibraryItem", "mcp__server__", "mcp____read", "mcp__server__with spaces"])("ignores invalid names: %s", (name) => {
    expect(parseMcpToolName(name)).toBeNull();
  });

  test.each(["ok", "error", "rejected"])("recognizes normalized %s output", (status) => {
    const output = { status, text: "Result", error: "Failure", serverName: "Local docs", toolName: "read", truncated: true };
    expect(inspectMcpOutput(output)).toEqual(output);
  });

  test("ignores invalid output and fields", () => {
    expect(inspectMcpOutput(null)).toBeNull();
    expect(inspectMcpOutput({ status: "failed" })).toBeNull();
    expect(inspectMcpOutput({ status: "ok", text: 1, truncated: "true" })).toMatchObject({
      status: "ok", text: undefined, truncated: false,
    });
  });

  test.each(["failed", "stopped"] as const)("shows a %s run over streaming input", (runStatus) => {
    expect(getMcpToolStatus({ state: "input-streaming", runStatus })).toBe(runStatus);
  });

  test("uses a terminal tool outcome even when the run ends differently", () => {
    expect(getMcpToolStatus({ state: "output-available", runStatus: "failed" })).toBe("completed");
    expect(getMcpToolStatus({ state: "output-denied", runStatus: "stopped" })).toBe("rejected");
    expect(getMcpToolStatus({ state: "output-error", runStatus: "stopped" })).toBe("failed");
    expect(getMcpToolStatus({ state: "input-streaming", approvalStatus: "cancelled", runStatus: "stopped" })).toBe("cancelled");
    expect(getMcpToolStatus({ state: "input-streaming", runStatus: "running" })).toBe("streaming");
  });
});
