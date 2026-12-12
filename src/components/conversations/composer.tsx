"use client";

import { useRef, type FormEvent, type ComponentProps, type Ref } from "react";
import { ArrowUp, ListPlus, Square } from "lucide-react";
import { maxMessageLength, type AttachmentReference } from "@/lib/conversations/contracts";
import { Button } from "@/components/ui/button";
import { ModelPicker } from "./model-picker";
import { AttachmentInput } from "./attachment-input";
import { attachmentSubmission, useAttachmentDraft, useWorkbench } from "./ui-state";

export type ComposerSubmission = { text: string; attachments: AttachmentReference[]; onAccepted: () => void };

export function Composer({ draftKey, send, queue, queueActive, queueDisabled, busy, stop, modelPicker, blocked, inputRef }: {
  draftKey: string;
  send: (submission: ComposerSubmission) => void;
  queue?: (submission: ComposerSubmission) => void;
  queueActive?: boolean;
  queueDisabled?: boolean;
  busy: boolean;
  stop?: () => void;
  modelPicker: ComponentProps<typeof ModelPicker>;
  blocked?: boolean;
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const value = useWorkbench((state) => state.composerText[draftKey] ?? "");
  const setValue = useWorkbench((state) => state.setComposerText);
  const { attachments } = useAttachmentDraft(draftKey);
  const composing = useRef(false);
  const { readyAttachments, canSubmit: canSend } = attachmentSubmission(value, attachments);
  const inQueueMode = Boolean(queue && queueActive);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (composing.current || !canSend) return;
    if (inQueueMode) {
      if (queueDisabled) return;
    } else if (busy || blocked) {
      return;
    }
    const submittedKeys = new Set(readyAttachments.map(({ key }) => key));
    const submission: ComposerSubmission = {
      text: value.trim(),
      attachments: readyAttachments.map(({ attachment }) => attachment),
      onAccepted: () => {
        const state = useWorkbench.getState();
        if (state.composerText[draftKey] === value) setValue(draftKey, "");
        state.updateAttachmentDraft(draftKey, (current) => ({
          attachments: current.attachments.filter(({ key }) => !submittedKeys.has(key)),
        }));
      },
    };
    if (inQueueMode) queue?.(submission);
    else send(submission);
  }

  return <form className="composer" onSubmit={submit}>
    <AttachmentInput draftKey={draftKey} actions={<>
      <ModelPicker {...modelPicker} />
      {busy && stop && <Button type="button" onClick={stop}><Square size={15} />停止</Button>}
      {inQueueMode
        ? <Button type="submit" variant="primary" disabled={queueDisabled || !canSend}><ListPlus size={15} />排队发送</Button>
        : !(busy && stop) && <Button type="submit" variant="primary" disabled={busy || blocked || !canSend}><ArrowUp size={15} />发送</Button>}
    </>}>
      <textarea
        ref={inputRef}
        aria-label="输入消息"
        placeholder={inQueueMode ? "输入下一条指令，将在当前回复结束后自动发送…" : "你想一起做些什么？"}
        value={value}
        maxLength={maxMessageLength}
        onChange={(event) => setValue(draftKey, event.target.value)}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !composing.current &&
            !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
      />
    </AttachmentInput>
    {modelPicker.model?.supportsVision === false && readyAttachments.some(({ attachment }) => attachment.kind === "image") &&
      <p className="composer-model-warning" role="status">当前模型不支持图片输入，请切换模型或移除图片。</p>}
  </form>;
}
