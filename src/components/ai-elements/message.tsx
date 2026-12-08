import { Activity, CircleAlert, FileText, User, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/workbench/markdown";
import type { TaskMessage } from "@/lib/task";

export function Message({
  message, onSource, onReview,
}: { message: TaskMessage; onSource: (id: string) => void; onReview?: () => void }) {
  const Icon = message.role === "user" ? User : Activity;
  return (
    <article className="message">
      <span className={`message-avatar ${message.role}`}><Icon size={16} /></span>
      <div className="message-body">
        <div className="message-name">{message.role === "user" ? "你" : "反馈整理 Agent"}</div>
        {message.parts.map((part, index) => {
          if (part.type === "text") return <Markdown key={index} onSource={onSource}>{part.text}</Markdown>;
          if (part.type !== "data-progress") return null;
          const progress = part.data;
          const PartIcon = progress.kind === "failure" ? CircleAlert : progress.kind === "draft" ? FileText : Wrench;
          return (
            <div className={`trace trace-${progress.kind}`} key={progress.seq}>
              <PartIcon size={15} />
              <div>
                <strong>{progress.label}</strong>
                {progress.detail && <Markdown onSource={onSource}>{progress.detail}</Markdown>}
                {progress.kind === "draft" && onReview && <Button variant="ghost" onClick={onReview}>查看任务面板</Button>}
              </div>
            </div>
          );
        })}
      </div>
    </article>
  );
}
