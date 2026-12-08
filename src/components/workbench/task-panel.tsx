"use client";

import { Tabs } from "@base-ui/react/tabs";
import { diffLines } from "diff";
import { Check, Circle, CircleAlert, CircleCheck, FileText, ListChecks, LoaderCircle, Pencil, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { stepLabels, type DraftContent, type DraftVersion, type TaskSnapshot } from "@/lib/task";
import { Markdown } from "./markdown";

type Props = {
  snapshot: TaskSnapshot;
  busy: boolean;
  onSource: (id: string) => void;
  onEdit: (version: number, content: DraftContent) => Promise<boolean>;
  onDecision: (decision: "approve" | "reject") => void;
  onRetry: () => void;
};

const stepIcons = { pending: Circle, running: LoaderCircle, completed: CircleCheck, failed: CircleAlert };

export function TaskPanel({ snapshot, busy, onSource, onEdit, onDecision, onRetry }: Props) {
  const draft = snapshot.drafts.at(-1);

  return (
    <section className="panel task-panel" aria-label="任务面板">
      <div className="panel-heading"><FileText size={17} /><h2>任务面板</h2></div>
      {snapshot.error && <div className="notice error task-error"><CircleAlert size={17} /><p>{snapshot.error}</p><Button disabled={busy} onClick={onRetry}><RotateCcw size={15} />重试</Button></div>}
      <Tabs.Root defaultValue="draft" className="panel-tabs">
        <Tabs.List className="tab-list" aria-label="任务详情">
          <Tabs.Tab value="draft">周报草稿</Tabs.Tab>
          <Tabs.Tab value="steps">步骤成果</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="draft" keepMounted className="panel-scroll draft-view">
          {draft
            ? <DraftEditor key={draft.version} draft={draft} firstDraft={snapshot.drafts[0]} snapshot={snapshot}
                busy={busy} onEdit={onEdit} onSource={onSource} onDecision={onDecision} />
            : <div className="empty-box draft-empty"><FileText size={25} /><p>草稿生成后会显示在这里。</p></div>}
        </Tabs.Panel>
        <Tabs.Panel value="steps" className="panel-scroll step-view">
          <ol>
            {snapshot.steps.map((step) => {
              const Icon = stepIcons[step.status];
              return (
                <li key={step.id} className={`step step-${step.status}`}>
                  <Icon size={19} className={step.status === "running" ? "spin" : undefined} />
                  <div><h3>{stepLabels[step.id]}</h3>
                    {step.id === "retrieve" && step.outputJson && <ul>{step.outputJson.map((item) => <li key={item.id}>{item.title} <button type="button" className="citation" aria-label={`查看原始反馈 ${item.id}`} onClick={() => onSource(item.id)}>{item.id}</button></li>)}</ul>}
                    {step.id === "group" && step.outputJson && <ul>{step.outputJson.map((item) => <li key={item.category}><p>{item.category} · {item.ids.length} 条</p>
                        <div className="step-sources">{item.ids.map((id) => <button type="button" key={id} className="citation"
                          aria-label={`查看原始反馈 ${id}`} onClick={() => onSource(id)}>{id}</button>)}</div>
                      </li>)}</ul>}
                    {step.id === "draft" && step.outputJson && <p>{step.outputJson.title}</p>}
                  </div>
                </li>
              );
            })}
          </ol>
        </Tabs.Panel>
      </Tabs.Root>
    </section>
  );
}

function DraftEditor({
  draft, firstDraft, snapshot, busy, onSource, onEdit, onDecision,
}: Omit<Props, "onRetry"> & { draft: DraftVersion; firstDraft: DraftVersion }) {
  const [mode, setMode] = useState<"preview" | "edit" | "diff">("preview");
  const [title, setTitle] = useState(draft.title);
  const [markdown, setMarkdown] = useState(draft.markdown);
  const pending = snapshot.approval?.status === "pending";
  const canEdit = pending && mode !== "edit";
  const changes = mode === "diff"
    ? diffLines(`# ${firstDraft.title}\n\n${firstDraft.markdown}`, `# ${draft.title}\n\n${draft.markdown}`)
    : [];

  return (
    <>
      <div className="draft-header">
        <div><span className="version mono">v{draft.version}</span><h3>{draft.title}</h3></div>
        <div className="draft-actions">
          {canEdit && <Button disabled={busy} onClick={() => { setTitle(draft.title); setMarkdown(draft.markdown); setMode("edit"); }}><Pencil size={15} />编辑</Button>}
          {draft.version > 1 && mode !== "edit" && <Button onClick={() => setMode(mode === "diff" ? "preview" : "diff")}>{mode === "diff" ? "草稿预览" : "与 v1 对比"}</Button>}
        </div>
      </div>
      {mode === "edit" && pending ? (
        <form className="draft-form" onSubmit={(event) => {
          event.preventDefault();
          void onEdit(draft.version, { title, markdown }).then((saved) => { if (saved) setMode("preview"); });
        }}>
          <label>周报标题<input value={title} maxLength={200} required onChange={(event) => setTitle(event.target.value)} /></label>
          <label>Markdown 正文<textarea value={markdown} maxLength={80000} required rows={12} onChange={(event) => setMarkdown(event.target.value)} /></label>
          <div className="draft-actions"><Button type="button" disabled={busy} onClick={() => setMode("preview")}>取消</Button><Button type="submit" variant="primary" disabled={busy || !title.trim() || !markdown.trim()}>保存编辑</Button></div>
        </form>
      ) : mode === "diff" ? (
        <div className="line-diff" aria-label="草稿行级对比">
          {changes.map((change, index) => change.value.replace(/\n$/, "").split("\n").map((line, row) => (
            <div key={`${index}-${row}`} className={change.added ? "added" : change.removed ? "removed" : ""}>
              <span aria-hidden>{change.added ? "+" : change.removed ? "−" : " "}</span>{line}
            </div>
          )))}
        </div>
      ) : <Markdown onSource={onSource}>{draft.markdown}</Markdown>}
      {pending && mode !== "edit" && (
        <div className="approval-card">
          <div><strong>待审批</strong><p>确认保存当前草稿 v{draft.version} 到项目资料库。</p></div>
          <div className="draft-actions">
            <Button disabled={busy} onClick={() => onDecision("reject")}><X size={16} />拒绝</Button>
            <Button disabled={busy} variant="primary" onClick={() => onDecision("approve")}><Check size={16} />确认保存</Button>
          </div>
        </div>
      )}
      {snapshot.document && <div className="approval-card approved"><Check size={18} /><strong>已保存到资料库</strong><Link href="/library">查看资料库</Link></div>}
      {snapshot.approval?.status === "rejected" && <div className="approval-card"><ListChecks size={18} /><strong>已拒绝审批</strong><Link href="/">新建任务</Link></div>}
    </>
  );
}
