"use client";

import { Collapsible } from "@base-ui/react/collapsible";
import type { ReasoningUIPart } from "ai";
import { ChevronRight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatReasoningDuration, isReasoningOpen, isReasoningVisible } from "./reasoning-presentation";

function useReasoningDuration(streaming: boolean) {
  const startedAt = useRef<number | null>(null);
  const [duration, setDuration] = useState<number | undefined>(streaming ? 0 : undefined);

  useEffect(() => {
    if (streaming) {
      const start = performance.now();
      startedAt.current = start;
      const timer = window.setInterval(() => setDuration(performance.now() - start), 1000);
      return () => window.clearInterval(timer);
    }

    if (startedAt.current === null) return;
    const finalDuration = performance.now() - startedAt.current;
    const timer = window.setTimeout(() => setDuration(finalDuration), 0);
    return () => window.clearTimeout(timer);
  }, [streaming]);

  return duration;
}

export function ReasoningPart({ part, hasLaterOutput }: { part: ReasoningUIPart; hasLaterOutput: boolean }) {
  const streaming = part.state === "streaming";
  const duration = useReasoningDuration(streaming);
  const [manualOpen, setManualOpen] = useState<boolean>();
  if (!isReasoningVisible(part)) return null;

  const title = streaming ? `思考中 · ${formatReasoningDuration(duration ?? 0)}`
    : duration === undefined ? "思考过程" : `已思考 ${formatReasoningDuration(duration)}`;

  return (
    <Collapsible.Root
      className="w-full rounded-lg border border-(--line) bg-(--surface) text-sm text-(--muted)"
      open={isReasoningOpen(streaming, hasLaterOutput, manualOpen)}
      onOpenChange={setManualOpen}
    >
      <Collapsible.Trigger className="group flex w-full cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-left hover:bg-(--surface-hover)">
        <ChevronRight size={14} aria-hidden="true" className="shrink-0 group-aria-expanded:rotate-90" />
        {title}
      </Collapsible.Trigger>
      <Collapsible.Panel
        className="max-h-72 overflow-y-auto whitespace-pre-wrap px-3 pb-3"
        role="region"
        aria-label="思考过程正文"
      >
        {part.text}
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
