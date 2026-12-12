import { describe, expect, it } from "vitest";
import type { UIMessage } from "ai";
import type { Approval } from "../src/lib/conversations/contracts";
import {
  collectPendingApprovals,
  collectToolStatuses,
  detectLiveAnnouncement,
  type ConversationLiveState,
} from "../src/components/conversations/live-announcements";
import {
  isCommandPaletteShortcut,
  isEscapeStopShortcut,
} from "../src/components/conversations/keyboard-shortcuts";

function emptyLiveState(overrides: Partial<ConversationLiveState> = {}): ConversationLiveState {
  return {
    busy: false,
    tools: new Map(),
    pendingApprovalIds: new Map(),
    ...overrides,
  };
}

function makeApproval(overrides: Partial<Approval>): Approval {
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

describe("live announcements", () => {
  it("announces streaming lifecycle transitions", () => {
    const idle = emptyLiveState();
    const busy = emptyLiveState({ busy: true });
    expect(detectLiveAnnouncement(idle, busy)).toBe("正在生成回复");
    expect(detectLiveAnnouncement(busy, emptyLiveState({ lastRunId: "r1", lastRunStatus: "completed" }))).toBe("回复已生成");
    expect(detectLiveAnnouncement(busy, emptyLiveState({ lastRunId: "r1", lastRunStatus: "stopped" }))).toBe("已停止生成");
    expect(detectLiveAnnouncement(busy, emptyLiveState({ errorMessage: "请求超时" }))).toBe("生成失败：请求超时");
  });

  it("announces tool execution start, completion, and error", () => {
    const servers = new Map([["fs", "Filesystem"]]);
    const runningMessage = {
      id: "m1",
      role: "assistant",
      parts: [{
        type: "tool-mcp__fs__read_file",
        toolCallId: "call-1",
        state: "input-available",
        input: { path: "README.md" },
      }],
    } as unknown as UIMessage;
    const completedMessage = {
      id: "m1",
      role: "assistant",
      parts: [{
        type: "tool-mcp__fs__read_file",
        toolCallId: "call-1",
        state: "output-available",
        input: { path: "README.md" },
        output: { ok: true },
      }],
    } as unknown as UIMessage;
    const failedMessage = {
      id: "m1",
      role: "assistant",
      parts: [{
        type: "tool-createArtifact",
        toolCallId: "call-2",
        state: "output-error",
        input: {},
        errorText: "boom",
      }],
    } as unknown as UIMessage;

    const prev = emptyLiveState({ busy: true });
    const running = emptyLiveState({ busy: true, tools: collectToolStatuses([runningMessage], servers) });
    const done = emptyLiveState({ busy: true, tools: collectToolStatuses([completedMessage], servers) });
    const failed = emptyLiveState({ busy: true, tools: collectToolStatuses([failedMessage], servers) });

    expect(detectLiveAnnouncement(prev, running)).toBe("正在执行工具：Filesystem / read_file");
    expect(detectLiveAnnouncement(running, done)).toBe("工具执行完成：Filesystem / read_file");
    expect(detectLiveAnnouncement(prev, failed)).toBe("工具执行失败：createArtifact");
  });

  it("announces new inline, MCP, and publish approvals", () => {
    const prev = emptyLiveState({ busy: true });
    const deleteApproval = makeApproval({ id: "a1", kind: "tool_action", libraryItemTitle: "设计稿" });
    const publishApproval = makeApproval({ id: "a2", kind: "publish_artifact", libraryItemTitle: null });
    const mcpApproval = makeApproval({
      id: "a3",
      kind: "tool_action",
      toolServerId: "srv",
      toolServerName: "GitHub",
      toolDisplayName: "create_issue",
      libraryItemTitle: null,
    });

    expect(detectLiveAnnouncement(prev, emptyLiveState({
      busy: true,
      pendingApprovalIds: collectPendingApprovals([deleteApproval]),
    }))).toBe("需要审批：删除资料库条目「设计稿」，请在对话中确认");

    expect(detectLiveAnnouncement(prev, emptyLiveState({
      busy: true,
      pendingApprovalIds: collectPendingApprovals([publishApproval]),
    }))).toBe("需要审批：发布产物到资料库，请在右侧产物面板确认");

    expect(detectLiveAnnouncement(prev, emptyLiveState({
      busy: true,
      pendingApprovalIds: collectPendingApprovals([mcpApproval]),
    }))).toBe("需要审批：执行 MCP 工具 GitHub / create_issue，请在对话中确认");
  });
});

describe("keyboard shortcuts", () => {
  it("matches Cmd/Ctrl+K without extra modifiers or IME composition", () => {
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false })).toBe(true);
    expect(isCommandPaletteShortcut({ key: "K", metaKey: false, ctrlKey: true, altKey: false, shiftKey: false })).toBe(true);
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: true })).toBe(false);
    expect(isCommandPaletteShortcut({ key: "k", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(isCommandPaletteShortcut({ key: "k", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, isComposing: true })).toBe(false);
  });

  it("matches Escape stop only when active and not conflicting with overlays or other inputs", () => {
    const esc = { key: "Escape", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };
    expect(isEscapeStopShortcut(esc, { canStop: true, hasOpenOverlay: false, isEditingMessage: false, targetRole: "composer" })).toBe(true);
    expect(isEscapeStopShortcut(esc, { canStop: true, hasOpenOverlay: false, isEditingMessage: false, targetRole: "page" })).toBe(true);
    expect(isEscapeStopShortcut(esc, { canStop: true, hasOpenOverlay: false, isEditingMessage: false, targetRole: "other-input" })).toBe(false);
    expect(isEscapeStopShortcut(esc, { canStop: true, hasOpenOverlay: true, isEditingMessage: false, targetRole: "composer" })).toBe(false);
    expect(isEscapeStopShortcut(esc, { canStop: true, hasOpenOverlay: false, isEditingMessage: true, targetRole: "page" })).toBe(false);
    expect(isEscapeStopShortcut(esc, { canStop: false, hasOpenOverlay: false, isEditingMessage: false, targetRole: "page" })).toBe(false);
  });
});
