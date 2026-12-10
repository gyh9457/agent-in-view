"use client";

import { useRef, useState, type FormEvent } from "react";
import { ArrowUp, Square } from "lucide-react";
import { maxMessageLength } from "@/lib/conversations/contracts";
import { Button } from "@/components/ui/button";

export function Composer({ send, busy, stop }: { send: (text: string) => void; busy: boolean; stop?: () => void }) {
  const [value, setValue] = useState("");
  const composing = useRef(false);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || composing.current || !value.trim()) return;
    send(value.trim());
    if (stop) setValue("");
  }

  return <form className="composer" onSubmit={submit}>
    <textarea
      aria-label="输入消息"
      placeholder="你想一起做些什么？"
      value={value}
      maxLength={maxMessageLength}
      onChange={(event) => setValue(event.target.value)}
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
    <div className="composer-actions">
      {busy && stop
        ? <Button type="button" onClick={stop}><Square size={15} />停止</Button>
        : <Button type="submit" variant="primary" disabled={busy || !value.trim()}><ArrowUp size={15} />发送</Button>}
    </div>
  </form>;
}
