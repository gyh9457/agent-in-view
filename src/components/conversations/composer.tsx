"use client";

import { useRef, type FormEvent } from "react";
import { ArrowUp, Square } from "lucide-react";
import { maxMessageLength, type AttachmentReference } from "@/lib/conversations/contracts";
import { Button } from "@/components/ui/button";
import { AttachmentInput, useAttachmentDraft } from "./attachment-input";
import { useWorkbench } from "./ui-state";

export type ComposerSubmission = { text: string; attachments: AttachmentReference[]; onAccepted: () => void };

export function Composer({ draftKey, send, busy, stop }: {
  draftKey: string;
  send: (submission: ComposerSubmission) => void;
  busy: boolean;
  stop?: () => void;
}) {
  const value = useWorkbench((state) => state.composerText[draftKey] ?? "");
  const setValue = useWorkbench((state) => state.setComposerText);
  const { files } = useAttachmentDraft(draftKey);
  const composing = useRef(false);
  const ready = files.filter((file) => file.status === "ready");
  const canSend = ready.length === files.length && Boolean(value.trim() || ready.length);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || composing.current || !canSend) return;
    const submittedKeys = new Set(ready.map(({ key }) => key));
    send({
      text: value.trim(),
      attachments: ready.map(({ attachment }) => attachment),
      onAccepted: () => {
        const state = useWorkbench.getState();
        if (state.composerText[draftKey] === value) setValue(draftKey, "");
        state.updateAttachmentDraft(draftKey, (current) => ({
          files: current.files.filter(({ key }) => !submittedKeys.has(key)),
        }));
      },
    });
  }

  return <form className="composer" onSubmit={submit}>
    <AttachmentInput draftKey={draftKey} actions={busy && stop
      ? <Button type="button" onClick={stop}><Square size={15} />停止</Button>
      : <Button type="submit" variant="primary" disabled={busy || !canSend}><ArrowUp size={15} />发送</Button>}>
      <textarea
        aria-label="输入消息"
        placeholder="你想一起做些什么？"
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
  </form>;
}
