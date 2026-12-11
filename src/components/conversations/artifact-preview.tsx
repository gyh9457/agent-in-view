"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Quote } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ArtifactQuote } from "./artifact-quote";
import { useWorkbench } from "./ui-state";

export function ArtifactPreview({ conversationId, source, onQuoted, children }: {
  conversationId: string;
  source: Omit<ArtifactQuote, "text">;
  onQuoted: () => void;
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState("");
  const [outOfSpace, setOutOfSpace] = useState(false);
  const quoteArtifact = useWorkbench((state) => state.quoteArtifact);

  useEffect(() => {
    function updateSelection() {
      const selection = window.getSelection();
      const inside = selection && !selection.isCollapsed && selection.rangeCount === 1 &&
        content.current?.contains(selection.anchorNode) && content.current.contains(selection.focusNode);
      if (inside) {
        const endpoints = [selection.anchorNode, selection.focusNode];
        const inChrome = endpoints.some((node) => {
          const element = node instanceof Element ? node : node?.parentElement;
          return element?.closest("[data-selection-chrome]");
        });
        if (!inChrome) {
          const fragment = selection.getRangeAt(0).cloneContents();
          const chrome = fragment.querySelectorAll("[data-selection-chrome]");
          let text: string;
          if (chrome.length > 0) {
            chrome.forEach((node) => node.remove());
            text = fragment.textContent ?? "";
          } else {
            text = selection.toString();
          }
          setSelected(text.trim() ? text : "");
          setOutOfSpace(false);
          return;
        }
      }
      setSelected("");
      setOutOfSpace(false);
    }

    document.addEventListener("selectionchange", updateSelection);
    return () => document.removeEventListener("selectionchange", updateSelection);
  }, []);

  function quote() {
    if (!quoteArtifact(conversationId, { ...source, text: selected })) {
      setOutOfSpace(true);
      return;
    }
    window.getSelection()?.removeAllRanges();
    setSelected("");
    onQuoted();
  }

  return <section className="artifact-preview" aria-label="产物预览">
    <div ref={content} className="artifact-preview-content">{children}</div>
    {selected && <div className="artifact-quote-bar">
      {outOfSpace && <span role="status">输入框剩余空间不足</span>}
      <Button
        className="artifact-action"
        onPointerDown={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
        onClick={quote}
      >
        <Quote size={14} />引用到对话
      </Button>
    </div>}
  </section>;
}
