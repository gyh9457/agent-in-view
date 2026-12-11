"use client";

import { useEffect, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";

export function ArtifactCopyButton({ content, label }: { content: string; label: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");
  const reset = useRef<number>(undefined);
  const request = useRef(0);
  useEffect(() => () => {
    window.clearTimeout(reset.current);
    request.current++;
  }, []);

  async function copy() {
    const current = ++request.current;
    window.clearTimeout(reset.current);
    let result: "copied" | "failed";
    try {
      await navigator.clipboard.writeText(content);
      result = "copied";
    } catch {
      result = "failed";
    }
    if (current !== request.current) return;
    setStatus(result);
    reset.current = window.setTimeout(() => setStatus("idle"), 1500);
  }

  return <Button variant="ghost" className="artifact-action" aria-label={label} onClick={() => void copy()}>
    <Copy size={14} />
    <span aria-live={status === "idle" ? "off" : "polite"}>{status === "copied" ? "已复制" : status === "failed" ? "复制失败" : "复制"}</span>
  </Button>;
}
