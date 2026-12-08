"use client";

import { Dialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import type { Feedback } from "@/lib/task";
import { requestJson } from "./client-api";

export function SourceSheet({ id, close }: { id: string | null; close: () => void }) {
  const [result, setResult] = useState<{ id: string; feedback?: Feedback; error?: string }>();
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    requestJson<Feedback>(`/api/feedback/${id}`, { signal: controller.signal }).then(
      (feedback) => setResult({ id, feedback }),
      (error) => { if (!controller.signal.aborted) setResult({ id, error: error.message }); },
    );
    return () => controller.abort();
  }, [id]);

  const current = result?.id === id ? result : undefined;

  return (
    <Dialog.Root open={id !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="sheet-backdrop" />
        <Dialog.Popup className="source-sheet">
          <div className="sheet-heading">
            <Dialog.Title>原始反馈</Dialog.Title>
            <Dialog.Close className="icon-button" aria-label="关闭原始反馈"><X size={19} /></Dialog.Close>
          </div>
          <Dialog.Description className="mono">{id}</Dialog.Description>
          {current?.feedback && <>
            <h3>{current.feedback.title}</h3>
            <p className="muted">{current.feedback.date} · {current.feedback.channel}</p>
            <p>{current.feedback.body}</p>
          </>}
          {current?.error && <p role="alert">{current.error}</p>}
          {!current && <p role="status">正在加载反馈…</p>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
