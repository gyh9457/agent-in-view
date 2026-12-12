import type { Approval, AttachmentReference } from "../../src/lib/conversations/contracts";

export function makeAttachmentReference(
  overrides: Partial<AttachmentReference> = {},
): AttachmentReference {
  const id = overrides.id ?? "att-1";
  return {
    id,
    kind: "text",
    filename: "notes.md",
    mediaType: "text/markdown",
    sizeBytes: 120,
    url: `/api/attachments/${id}`,
    ...overrides,
  };
}

export function makeApproval(overrides: Partial<Approval> = {}): Approval {
  return {
    id: "app-1",
    conversationId: "conv-1",
    runId: "run-1",
    kind: "tool_action",
    status: "pending",
    artifactId: null,
    targetVersion: null,
    toolCallId: "call-1",
    toolName: "deleteLibraryItem",
    toolServerId: null,
    toolServerName: null,
    toolDisplayName: null,
    toolInput: null,
    libraryItemId: "lib-1",
    libraryItemTitle: "架构文档",
    createdAt: "2026-01-01T00:00:00.000Z",
    decidedAt: null,
    ...overrides,
  };
}

export function mcpToolName(serverId: string, toolName: string): string {
  return `mcp__${serverId}__${toolName}`;
}
