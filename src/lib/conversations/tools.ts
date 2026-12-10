import { tool } from "ai";
import { RequestError } from "./http";
import type { ConversationStore } from "./store";
import { createArtifactInput, deleteLibraryItemInput, publishArtifactInput, searchLibraryInput, updateArtifactInput, type Run } from "./contracts";

export function conversationTools(store: ConversationStore, run: Run, onArtifact: (artifactId: string) => void) {
  return {
    deleteLibraryItem: tool({
      description: "请求用户确认删除指定资料库条目，当前轮次将暂停直到完成审批。",
      inputSchema: deleteLibraryItemInput,
    }),
    publishArtifact: tool({
      description: "为会话内产物发起发布审批。审批完成前资料库不会写入，其他对话可以继续。",
      inputSchema: publishArtifactInput,
      execute: ({ artifactId }) => {
        const approval = store.requestPublish(run, artifactId);
        onArtifact(artifactId);
        return { artifactId, approvalId: approval.id, version: approval.targetVersion };
      },
    }),
    searchLibrary: tool({
      description: "只读检索已发布的资料库条目。回复中使用 [标题](/library?item=条目ID) 引用来源。",
      inputSchema: searchLibraryInput,
      execute: ({ query }) => store.listLibrary(query, 12).map(({ id, title, content }) => ({
        id, title, summary: content.slice(0, 500), url: "/library?item=" + id,
      })),
    }),
    createArtifact: tool({
      description: "创建独立的 Markdown 文档或代码产物，返回产物 ID 和版本号。",
      inputSchema: createArtifactInput,
      execute: (input) => {
        const { artifactId, title, version } = store.createArtifact(run.conversationId, input);
        onArtifact(artifactId);
        return { artifactId, title, version };
      },
    }),
    updateArtifact: tool({
      description: "用完整内容更新本会话中已有的产物。expectedVersion 必须是当前版本。局部编辑时保留用户未要求改动的内容，提交前核对完整正文，一次保存该次编辑。",
      inputSchema: updateArtifactInput,
      execute: ({ artifactId, ...input }) => {
        try {
          const { title, version } = store.saveArtifact(run.conversationId, artifactId, input);
          onArtifact(artifactId);
          return { artifactId, title, version };
        } catch (error) {
          if (!(error instanceof RequestError) || error.status !== 409 || !store.getConversation(run.conversationId).branchKind) {
            throw error;
          }
          const { currentVersion, versions } = store.getArtifact(run.conversationId, artifactId);
          const { title, content } = versions[0];
          return {
            status: "version_conflict", artifactId, currentVersion, title, content,
            message: "本次更新未保存。请按用户要求重新核对当前分支的正文，仍需修改时，以 currentVersion 为 expectedVersion 重新提交。",
          };
        }
      },
    }),
  };
}
