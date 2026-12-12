"use client";

import { useDeferredValue, useRef } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { Select } from "@base-ui/react/select";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { diffLines } from "diff";
import { ChevronDown, Download, FileText, X } from "lucide-react";
import type { Approval, ArtifactDetail, ArtifactSummary, ArtifactVersion } from "@/lib/conversations/contracts";
import { Button } from "@/components/ui/button";
import { api, ApiError, artifactKey, conversationKey } from "./api";
import { ApprovalActions, ApprovalStatusLine } from "./approval-actions";
import { broadcastTabSync } from "./tab-sync";
import { ArtifactCodeBlock } from "./artifact-code-block";
import { ArtifactCopyButton } from "./artifact-copy-button";
import { artifactFilename, downloadArtifact } from "./artifact-export";
import { ArtifactPreview } from "./artifact-preview";
import { ErrorBoundary } from "./error-boundary";
import { MarkdownContent } from "./markdown";
import { useWorkbench, type EditDraft } from "./ui-state";

type ArtifactPanelProps = {
  conversationId: string;
  artifacts: ArtifactSummary[];
  approvals: Approval[];
  preferredArtifactId?: string;
};

export function ArtifactDrawer({ open, composerAtEnd, ...props }: ArtifactPanelProps & {
  open: boolean;
  composerAtEnd: () => HTMLTextAreaElement | null;
}) {
  const setPanel = useWorkbench((state) => state.setPanel);
  const quoted = useRef(false);
  return <Dialog.Root open={open} onOpenChange={(next) => setPanel(props.conversationId, { open: next })}>
    <Dialog.Portal>
      <Dialog.Backdrop className="modal-backdrop" />
      <Dialog.Popup className="artifact-drawer" finalFocus={() => {
        if (!quoted.current) return true;
        quoted.current = false;
        return composerAtEnd();
      }}>
        <Dialog.Title className="sr-only">产物面板</Dialog.Title>
        <ArtifactPanel {...props} onQuoted={() => {
          quoted.current = true;
          setPanel(props.conversationId, { open: false });
        }} />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

export function ArtifactPanel({ conversationId, artifacts, approvals, preferredArtifactId, onQuoted }: ArtifactPanelProps & {
  onQuoted: () => void;
}) {
  const panel = useWorkbench((state) => state.panels[conversationId]);
  const setPanel = useWorkbench((state) => state.setPanel);
  const artifactId = panel?.artifactId ?? preferredArtifactId ?? artifacts[0]?.id;
  return <aside className="artifact-panel" aria-label="产物面板">
    <header>
      <FileText size={17} />
      <h2>产物</h2>
      <Button variant="ghost" aria-label="收起产物面板" onClick={() => setPanel(conversationId, { open: false })}><X size={17} /></Button>
    </header>
    {artifacts.length > 0 && <div className="artifact-controls"><Picker
      label="选择产物"
      value={artifactId ?? null}
      items={artifacts.map(({ id, title }) => ({ value: id, label: title }))}
      onChange={(id) => setPanel(conversationId, { artifactId: id, version: undefined, diff: false, diffBase: undefined })}
    /></div>}
    {artifactId && <ArtifactEditor key={artifactId} conversationId={conversationId} artifactId={artifactId} onQuoted={onQuoted}
      approvals={approvals.filter((approval) => approval.kind === "publish_artifact" && approval.artifactId === artifactId)} />}
  </aside>;
}

function ArtifactEditor({ conversationId, artifactId, approvals, onQuoted }: {
  conversationId: string;
  artifactId: string;
  approvals: Approval[];
  onQuoted: () => void;
}) {
  const client = useQueryClient();
  const panel = useWorkbench((state) => state.panels[conversationId]);
  const setPanel = useWorkbench((state) => state.setPanel);
  const draft = useWorkbench((state) => state.drafts[artifactId]);
  const setDraft = useWorkbench((state) => state.setDraft);
  const path = "/api/conversations/" + conversationId + "/artifacts/" + artifactId;
  const artifact = useQuery({ queryKey: artifactKey(conversationId, artifactId), queryFn: () => api<ArtifactDetail>(path) });
  const save = useMutation({
    mutationFn: ({ edit, expectedVersion }: { edit: EditDraft; expectedVersion: number }) => api<ArtifactVersion>(path, "PATCH", {
      title: edit.title, content: edit.content, expectedVersion,
    }),
    onSuccess: async (_, { edit }) => {
      if (useWorkbench.getState().drafts[artifactId] === edit) setDraft(artifactId);
      broadcastTabSync({ type: "artifact_updated", conversationId });
      await Promise.all([
        client.invalidateQueries({ queryKey: artifactKey(conversationId, artifactId) }),
        client.invalidateQueries({ queryKey: conversationKey(conversationId) }),
      ]);
    },
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        return client.invalidateQueries({ queryKey: artifactKey(conversationId, artifactId) });
      }
    },
  });
  const artifactData = artifact.data;
  const visible = artifactData
    ? (artifactData.versions.find((version) => version.version === panel?.version) ?? artifactData.versions[0])
    : undefined;
  const editing = Boolean(artifactData && visible && visible.version === artifactData.currentVersion && !panel?.diff);
  const content = visible ? (editing ? draft?.content ?? visible.content : visible.content) : "";
  const deferredContent = useDeferredValue(content);
  if (!artifactData || !visible) return <p className="artifact-content" role={artifact.isError ? "alert" : "status"}>{artifact.error?.message ?? "正在加载产物…"}</p>;
  const { versions, currentVersion, kind, language } = artifactData;
  const latest = versions[0];
  const compareCandidates = versions.filter((version) => version.version !== visible.version);
  const defaultBase = compareCandidates.find((version) => version.version < visible.version) ?? compareCandidates[0];
  const diffBase = compareCandidates.find((version) => version.version === panel?.diffBase) ?? defaultBase;
  const pending = approvals.find((approval) => approval.status === "pending");
  const stale = draft && draft.baseVersion < currentVersion;
  const title = editing ? draft?.title ?? visible.title : visible.title;
  return <>
    <div className="artifact-controls">
      <Picker label="版本" value={String(visible.version)} items={versions.map((version) => ({
        value: String(version.version), label: "v" + version.version + (version.version === currentVersion ? " · 最新" : ""),
      }))} onChange={(version) => setPanel(conversationId, { version: Number(version) === currentVersion ? undefined : Number(version), diffBase: undefined })} />
      <Button aria-pressed={Boolean(panel?.diff)} disabled={versions.length < 2}
        onClick={() => setPanel(conversationId, { diff: !panel?.diff, diffBase: undefined })}>行级对比</Button>
      {panel?.diff && diffBase && <Picker label="对比基准版本" value={String(diffBase.version)} items={compareCandidates.map((version) => ({
        value: String(version.version), label: "对比 v" + version.version,
      }))} onChange={(version) => setPanel(conversationId, { diffBase: Number(version) })} />}
      <ArtifactCopyButton key={visible.version} label="复制产物" content={content} />
      <Button variant="ghost" className="artifact-action" aria-label="下载产物"
        onClick={() => downloadArtifact(artifactFilename(kind, title, language), content)}><Download size={14} />下载</Button>
    </div>
    <div className="artifact-content">
      {editing && stale && <div className="artifact-conflict">
        <p role="alert">本地编辑基于 v{draft.baseVersion}，最新保存版本为 v{currentVersion}。</p>
        <Button disabled={save.isPending} onClick={() => {
          setDraft(artifactId);
          setPanel(conversationId, { version: undefined, diff: false, diffBase: undefined });
          save.reset();
        }}>放弃本地编辑（加载最新版）</Button>
        <Button disabled={!draft.title.trim() || save.isPending} onClick={() =>
          save.mutate({ edit: draft, expectedVersion: currentVersion })}>以当前内容覆盖保存为新版</Button>
      </div>}
      {panel?.diff && diffBase
        ? <LineDiff visible={visible} base={diffBase} />
        : <>
          {editing ? <input aria-label="产物标题" maxLength={160} value={title} onChange={(event) => setDraft(artifactId, {
            title: event.target.value, content, baseVersion: draft?.baseVersion ?? currentVersion, conversationId,
          })} /> : <h3>{title}</h3>}
          {editing && <textarea className={kind === "code" ? "code-editor" : undefined} spellCheck={kind !== "code"}
            aria-label="产物内容" value={content} maxLength={200_000} onChange={(event) => setDraft(artifactId, {
              title, content: event.target.value, baseVersion: draft?.baseVersion ?? currentVersion, conversationId,
            })} />}
          <ArtifactPreview key={visible.version} conversationId={conversationId} onQuoted={onQuoted}
            source={{ kind, language, title, version: visible.version, draft: editing && Boolean(draft) }}>
            <ErrorBoundary fallbackTitle="产物预览渲染异常" resetKey={`${artifactId}:${visible.version}`}>
              {kind === "markdown" ? <MarkdownContent content={deferredContent} />
                : <ArtifactCodeBlock content={deferredContent} language={language} />}
            </ErrorBoundary>
          </ArtifactPreview>
        </>}
      {save.error && <p role="alert">{save.error.message}</p>}
    </div>
    {pending && <section className="publish-review" aria-label="产物发布审批">
      <h3>发布审批 · v{pending.targetVersion}</h3>
      {(!editing || draft) && <p>请先查看最新版本并保存编辑，再完成审批。</p>}
      <ApprovalActions key={pending.id} approval={pending} reviewed={latest}
        disabled={!editing || Boolean(draft) || pending.targetVersion !== latest.version} />
    </section>}
    {!pending && approvals[0] && <div className="publish-review"><ApprovalStatusLine approval={approvals[0]} /></div>}
    {editing && <footer><Button variant="primary" disabled={!draft || !title.trim() || stale || save.isPending}
      onClick={() => { if (draft) save.mutate({ edit: draft, expectedVersion: draft.baseVersion }); }}>保存新版本</Button></footer>}
  </>;
}

function LineDiff({ visible, base }: { visible: ArtifactVersion; base: ArtifactVersion }) {
  const earlier = visible.version > base.version ? base : visible;
  const later = visible.version > base.version ? visible : base;
  return <section aria-label="行级差异">
    <p>v{earlier.version} → v{later.version}</p>
    <pre className="line-diff">{diffLines(earlier.title + "\n" + earlier.content, later.title + "\n" + later.content).map((part, index) => (
      <span key={index} data-change={part.added ? "added" : part.removed ? "removed" : "same"}>
        {part.value.split(/\n(?!$)/).map((line) => (part.added ? "+ " : part.removed ? "− " : "  ") + line).join("\n")}
      </span>
    ))}</pre>
  </section>;
}

function Picker({ label, value, items, onChange }: {
  label: string; value: string | null; items: { value: string; label: string }[]; onChange: (value: string) => void;
}) {
  return <Select.Root items={items} value={value} onValueChange={(next) => { if (next) onChange(next); }}>
    <Select.Trigger className="button" aria-label={label}><Select.Value /><Select.Icon><ChevronDown size={15} /></Select.Icon></Select.Trigger>
    <Select.Portal><Select.Positioner className="select-positioner" sideOffset={4}>
      <Select.Popup className="select-popup">
        {items.map((item) => <Select.Item className="select-item" key={item.value} value={item.value}><Select.ItemText>{item.label}</Select.ItemText></Select.Item>)}
      </Select.Popup>
    </Select.Positioner></Select.Portal>
  </Select.Root>;
}
