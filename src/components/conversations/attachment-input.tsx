"use client";

import { generateId } from "ai";
import { Paperclip, X } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { attachmentAccept, maxAttachmentsPerMessage, validateAttachmentMetadata } from "@/lib/conversations/attachment-rules";
import type { Attachment, AttachmentReference } from "@/lib/conversations/contracts";
import { AttachmentCard } from "./attachment-preview";
import { useAttachmentDraft, useWorkbench, type DraftAttachment } from "./ui-state";

async function upload(file: File): Promise<AttachmentReference> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch("/api/attachments", { method: "POST", body });
  if (!response.ok) {
    const problem = await response.json().catch(() => null);
    throw new Error(problem?.error ?? "上传失败，请重试。");
  }
  const { id, kind, filename, mediaType, sizeBytes, url }: Attachment = await response.json();
  return { id, kind, filename, mediaType, sizeBytes, url };
}

export function AttachmentInput({ draftKey, children, actions, disabled = false }: {
  draftKey: string;
  children: ReactNode;
  actions: ReactNode;
  disabled?: boolean;
}) {
  const draft = useAttachmentDraft(draftKey);
  const input = useRef<HTMLInputElement>(null);
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);

  function add(files: File[]) {
    if (disabled || !files.length) return;
    const { attachmentDrafts, updateAttachmentDraft } = useWorkbench.getState();
    const available = maxAttachmentsPerMessage - (attachmentDrafts[draftKey]?.attachments.length ?? 0);
    const batch = files.slice(0, available).map((file) => {
      const validation = validateAttachmentMetadata(file);
      const entry = { key: generateId(), filename: file.name };
      const draftAttachment: DraftAttachment = "error" in validation
        ? { ...entry, status: "failed", error: validation.error }
        : { ...entry, status: "uploading" };
      return { file, entry: draftAttachment };
    });
    updateAttachmentDraft(draftKey, (current) => ({
      attachments: [...current.attachments, ...batch.map(({ entry }) => entry)],
      error: files.length > available ? `单条消息最多添加 ${maxAttachmentsPerMessage} 个附件。` : undefined,
    }));
    for (const { file, entry } of batch) {
      if (entry.status !== "uploading") continue;
      const replace = (next: DraftAttachment) => updateAttachmentDraft(draftKey, (current) =>
        current.attachments.some(({ key }) => key === entry.key)
          ? { ...current, attachments: current.attachments.map((item) => item.key === entry.key ? next : item) }
          : current);
      void upload(file).then(
        (attachment) => replace({ ...entry, status: "ready", attachment }),
        (error) => replace({
          ...entry,
          status: "failed",
          error: error instanceof TypeError ? "无法上传，请检查网络连接后重试。" : error.message,
        }),
      );
    }
  }

  function remove(key: string) {
    useWorkbench.getState().updateAttachmentDraft(draftKey, (current) => ({
      attachments: current.attachments.filter((attachment) => attachment.key !== key),
    }));
  }

  function isFileDrag(event: DragEvent<HTMLDivElement>) {
    return event.dataTransfer.types.includes("Files");
  }

  return <div className="attachment-input"
    onDragEnter={(event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (disabled) return;
      dragDepth.current += 1;
      setDragging(true);
    }}
    onDragOver={(event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    }}
    onDragLeave={() => {
      dragDepth.current = Math.max(0, dragDepth.current - 1);
      if (dragDepth.current === 0) setDragging(false);
    }}
    onDrop={(event) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      dragDepth.current = 0;
      setDragging(false);
      add(Array.from(event.dataTransfer.files));
    }}
    onPaste={(event) => {
      const files = Array.from(event.clipboardData?.files ?? []);
      if (disabled || !files.length) return;
      event.preventDefault();
      add(files);
    }}>
    {children}
    {draft.attachments.length > 0 && <ul className="attachment-draft-list" aria-label="待发送附件">
      {draft.attachments.map((entry) => <li className="attachment-draft" key={entry.key}>
        {entry.status === "ready" ? <AttachmentCard attachment={entry.attachment} compact /> :
          <span className="attachment-filename" title={entry.filename}>{entry.filename}</span>}
        {entry.status === "failed"
          ? <span className="attachment-error" role="alert">{entry.error}</span>
          : <span className="attachment-meta" role="status">{entry.status === "ready" ? "已就绪" : "上传中…"}</span>}
        <Button variant="ghost" type="button" disabled={disabled} aria-label={"移除 " + entry.filename} onClick={() => remove(entry.key)}>
          <X size={15} />
        </Button>
      </li>)}
    </ul>}
    {draft.error && <p className="attachment-error" role="alert">{draft.error}</p>}
    <div className="composer-actions">
      <input ref={input} type="file" aria-label="选择附件" multiple hidden disabled={disabled} accept={attachmentAccept}
        onChange={(event) => {
          add(Array.from(event.currentTarget.files ?? []));
          event.currentTarget.value = "";
        }} />
      <Button type="button" variant="ghost" disabled={disabled} onClick={() => input.current?.click()}><Paperclip size={16} />添加附件</Button>
      {actions}
    </div>
    {dragging && <div className="attachment-drop-label" aria-hidden="true">松开以上传附件</div>}
  </div>;
}
