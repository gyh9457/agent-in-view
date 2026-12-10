"use client";

import { generateId } from "ai";
import { Paperclip, X } from "lucide-react";
import { useRef, useState, type DragEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { Attachment, AttachmentReference } from "@/lib/conversations/contracts";
import { AttachmentCard } from "./attachment-preview";
import { emptyAttachmentDraft, useWorkbench, type DraftAttachment } from "./ui-state";

const attachmentLimit = 5;
const acceptedFiles = "image/png,image/jpeg,image/webp,text/*," +
  ".md,.markdown,.txt,.json,.jsonl,.csv,.tsv,.ts,.tsx,.js,.jsx,.mjs,.cjs,.py,.go,.rs,.java," +
  ".c,.cc,.cpp,.h,.hpp,.cs,.rb,.php,.swift,.kt,.css,.scss,.html,.svg,.xml,.yaml,.yml,.toml," +
  ".ini,.cfg,.conf,.sh,.bash,.zsh,.fish,.sql,.log,.env,.example";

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

export function useAttachmentDraft(key: string) {
  return useWorkbench((state) => state.attachmentDrafts[key] ?? emptyAttachmentDraft);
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
    const available = attachmentLimit - (attachmentDrafts[draftKey]?.files.length ?? 0);
    const batch = files.slice(0, available).map((file) => ({
      file,
      entry: { key: generateId(), filename: file.name, status: "uploading" as const },
    }));
    updateAttachmentDraft(draftKey, (current) => ({
      files: [...current.files, ...batch.map(({ entry }) => entry)],
      error: files.length > available ? "单条消息最多添加 5 个附件。" : undefined,
    }));
    for (const { file, entry } of batch) {
      const replace = (next: DraftAttachment) => updateAttachmentDraft(draftKey, (current) =>
        current.files.some(({ key }) => key === entry.key)
          ? { ...current, files: current.files.map((item) => item.key === entry.key ? next : item) }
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
      files: current.files.filter((file) => file.key !== key),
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
      const images = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith("image/"));
      if (!images.length) return;
      event.preventDefault();
      add(images);
    }}>
    {children}
    {draft.files.length > 0 && <ul className="attachment-draft-list" aria-label="待发送附件">
      {draft.files.map((entry) => <li className="attachment-draft" key={entry.key}>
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
      <input ref={input} type="file" aria-label="选择附件" multiple hidden disabled={disabled} accept={acceptedFiles}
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
