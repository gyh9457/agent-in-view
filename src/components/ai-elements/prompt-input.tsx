"use client";

import { ArrowUp } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export const defaultPrompt = "整理本周的产品反馈，生成带来源引用的周报，并在审批后保存到项目资料库。";

export function PromptInput({ enabled, submit }: { enabled: boolean; submit: (text: string) => void }) {
  const [value, setValue] = useState(defaultPrompt);
  return (
    <form className="prompt" onSubmit={(event) => {
      event.preventDefault();
      if (enabled && value.trim()) submit(value.trim());
    }}>
      <textarea aria-label="反馈整理请求" rows={2} maxLength={3000} value={value} onChange={(event) => setValue(event.target.value)} disabled={!enabled} />
      <Button type="submit" variant="primary" disabled={!enabled || !value.trim()} aria-label="发送请求"><ArrowUp size={17} /></Button>
    </form>
  );
}
