"use client";

import { Fragment, memo, useState } from "react";
import type { UIMessage } from "ai";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import {
  isAttachmentPart, maxMessageLength,
  type Approval, type CompactionCheckpoint, type ConversationSnapshot, type RunTraceSummary,
} from "@/lib/conversations/contracts";
import { AttachmentCard } from "./attachment-preview";
import { AttachmentInput } from "./attachment-input";
import { ErrorBoundary } from "./error-boundary";
import { MarkdownContent } from "./markdown";
import { ReasoningPart } from "./reasoning-part";
import { isVisibleReasoningOutput } from "./reasoning-presentation";
import { RunTrace } from "./run-trace";
import { ToolPart } from "./tool-part";
import { attachmentSubmission, editMessageDraftKey, useAttachmentDraft } from "./ui-state";

export type ConversationMessageProps = {
  conversationId: string;
  message: UIMessage;
  isSaved: boolean;
  canRegenerate: boolean;
  inherited: boolean;
  approvals: Approval[];
  trace?: RunTraceSummary;
  childrenBranches?: ConversationSnapshot["branches"];
  checkpoint?: CompactionCheckpoint;
  mcpServerNames: Map<string, string>;
  branchBusy: boolean;
  modelBlocked: boolean;
  branchError?: string;
  isEditing: boolean;
  onStartEdit: (message: UIMessage) => void;
  onCancelEdit: () => void;
  onSubmitEdit: (messageId: string, text: string, attachmentIds: string[]) => void;
  onRegenerate: (messageId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
};

function MessageEditForm({
  draftKey,
  message,
  branchBusy,
  modelBlocked,
  onCancelEdit,
  onSubmitEdit,
}: {
  draftKey: string;
  message: UIMessage;
  branchBusy: boolean;
  modelBlocked: boolean;
  onCancelEdit: () => void;
  onSubmitEdit: (messageId: string, text: string, attachmentIds: string[]) => void;
}) {
  const [text, setText] = useState(() =>
    message.parts.filter((part) => part.type === "text").map((part) => part.text).join("\n"),
  );
  const { attachments } = useAttachmentDraft(draftKey);
  const { readyAttachments, canSubmit } = attachmentSubmission(text, attachments);

  return (
    <form
      className="message-edit"
      onSubmit={(event) => {
        event.preventDefault();
        if (!branchBusy && canSubmit && !modelBlocked) {
          onSubmitEdit(
            message.id,
            text.trim(),
            readyAttachments.map(({ attachment }) => attachment.id),
          );
        }
      }}
    >
      <AttachmentInput
        draftKey={draftKey}
        disabled={branchBusy}
        actions={
          <>
            <Button type="button" disabled={branchBusy} onClick={onCancelEdit}>取消</Button>
            <Button type="submit" variant="primary" disabled={branchBusy || !canSubmit || modelBlocked}>发送为新分支</Button>
          </>
        }
      >
        <textarea
          aria-label="编辑消息"
          value={text}
          disabled={branchBusy}
          onChange={(event) => setText(event.target.value)}
          maxLength={maxMessageLength}
        />
      </AttachmentInput>
    </form>
  );
}

export const ConversationMessage = memo(function ConversationMessage({
  conversationId,
  message,
  isSaved,
  canRegenerate,
  inherited,
  approvals,
  trace,
  childrenBranches,
  checkpoint,
  mcpServerNames,
  branchBusy,
  modelBlocked,
  branchError,
  isEditing,
  onStartEdit,
  onCancelEdit,
  onSubmitEdit,
  onRegenerate,
  onOpenArtifact,
}: ConversationMessageProps) {
  const editDraftKey = isEditing ? editMessageDraftKey(conversationId, message.id) : undefined;
  const lastOutputIndex = message.role === "assistant" ? message.parts.findLastIndex(isVisibleReasoningOutput) : -1;

  return (
    <Fragment>
      <article data-role={message.role} className="chat-message">
        <ErrorBoundary fallbackTitle="该条消息渲染异常" resetKey={message.id}>
          {inherited && message.parts.some(({ type }) => type === "data-artifact") && (
            <p className="message-provenance">历史回复沿用来源会话的版本描述</p>
          )}
          {editDraftKey && isEditing ? (
            <MessageEditForm
              draftKey={editDraftKey}
              message={message}
              branchBusy={branchBusy}
              modelBlocked={modelBlocked}
              onCancelEdit={onCancelEdit}
              onSubmitEdit={onSubmitEdit}
            />
          ) : (
            <>
              {message.parts.map((part, partIndex) => {
                if (message.role === "assistant" && part.type === "reasoning") {
                  return <ReasoningPart key={partIndex} part={part} hasLaterOutput={lastOutputIndex > partIndex} />;
                }
                if (part.type === "text") {
                  return (
                    <ErrorBoundary key={partIndex} fallbackTitle="消息正文渲染异常" resetKey={`${message.id}:${partIndex}`}>
                      <MarkdownContent content={part.text} />
                    </ErrorBoundary>
                  );
                }
                if (isAttachmentPart(part)) return <AttachmentCard key={part.data.id} attachment={part.data} />;
                return (
                  <ErrorBoundary key={partIndex} fallbackTitle="工具卡片渲染异常" resetKey={`${message.id}:${partIndex}`}>
                    <ToolPart
                      part={part}
                      approvals={approvals}
                      inherited={inherited}
                      openArtifact={onOpenArtifact}
                      mcpServerNames={mcpServerNames}
                      runStatus={trace?.status}
                    />
                  </ErrorBoundary>
                );
              })}
              {message.role === "user" && isSaved && (
                <Button className="message-action" variant="ghost" disabled={branchBusy} onClick={() => onStartEdit(message)}>
                  编辑
                </Button>
              )}
              {message.role === "assistant" && isSaved && canRegenerate && (
                <Button
                  className="message-action"
                  variant="ghost"
                  disabled={branchBusy || modelBlocked}
                  onClick={() => onRegenerate(message.id)}
                >
                  重新生成
                </Button>
              )}
            </>
          )}
          {branchError && <p role="alert">{branchError}</p>}
          {childrenBranches && (
            <details className="message-branches">
              <summary>{childrenBranches.length} 个分支</summary>
              <ul>
                {childrenBranches.map((child) => (
                  <li key={child.id}><Link href={"/c/" + child.id}>{child.title}</Link></li>
                ))}
              </ul>
            </details>
          )}
          {trace && <RunTrace conversationId={conversationId} summary={trace} />}
        </ErrorBoundary>
      </article>
      {checkpoint && (
        <details key={checkpoint.id} className="compaction-boundary">
          <summary>已压缩前 {checkpoint.coveredMessageCount} 条消息</summary>
          <ErrorBoundary fallbackTitle="压缩摘要渲染异常" resetKey={checkpoint.id}>
            <MarkdownContent content={checkpoint.summary} />
          </ErrorBoundary>
        </details>
      )}
    </Fragment>
  );
});
