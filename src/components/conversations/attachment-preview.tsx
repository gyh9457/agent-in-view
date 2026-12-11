"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useQuery } from "@tanstack/react-query";
import { Download, ExternalLink, FileText, ImageOff, X } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { AttachmentReference } from "@/lib/conversations/contracts";
import { ATTACHMENT_PREVIEW_CHARS, ATTACHMENT_PREVIEW_LINES, slicePreviewText } from "./payload-preview";

function formatSize(bytes: number) {
  const format = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
  if (bytes < 1024) return format.format(bytes) + " B";
  if (bytes < 1024 * 1024) return format.format(bytes / 1024) + " KiB";
  return format.format(bytes / (1024 * 1024)) + " MiB";
}

export function AttachmentCard({ attachment, compact = false }: { attachment: AttachmentReference; compact?: boolean }) {
  const { filename, kind, url, sizeBytes } = attachment;
  const [imageUnavailable, setImageUnavailable] = useState(false);
  const [dimensions, setDimensions] = useState("");
  const image = kind === "image";

  return <Dialog.Root>
    <Dialog.Trigger className="attachment-card" data-thumbnail={image && !compact} aria-label={"预览 " + filename}>
      {image && !compact && (imageUnavailable
        ? <span className="attachment-image-unavailable"><ImageOff size={18} />图片不可用</span>
        // eslint-disable-next-line @next/next/no-img-element -- Load the original from the local attachment API.
        : <img className="attachment-thumbnail" src={url} alt={filename} loading="lazy"
          onLoad={({ currentTarget }) => setDimensions(currentTarget.naturalWidth + " × " + currentTarget.naturalHeight)}
          onError={() => setImageUnavailable(true)} />)}
      <span className="attachment-card-label">
        {(!image || compact) && <FileText size={17} aria-hidden="true" />}
        <span className="attachment-filename" title={filename}>{filename}</span>
        <span className="attachment-meta">{formatSize(sizeBytes)}{dimensions && " · " + dimensions}</span>
      </span>
    </Dialog.Trigger>
    <Dialog.Portal>
      <Dialog.Backdrop className="modal-backdrop" />
      <Dialog.Popup className="modal attachment-preview">
        <header className="attachment-preview-heading">
          <div>
            <Dialog.Title>{filename}</Dialog.Title>
            <Dialog.Description>{formatSize(sizeBytes)}</Dialog.Description>
          </div>
          <Dialog.Close render={<Button variant="ghost" aria-label="关闭预览" />}><X size={18} /></Dialog.Close>
        </header>
        {image ? <ImagePreview attachment={attachment} /> : <TextPreview attachment={attachment} />}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>;
}

function DownloadLink({ attachment }: { attachment: AttachmentReference }) {
  return <a className="button button-secondary" href={attachment.url} download={attachment.filename}>
    <Download size={15} />下载
  </a>;
}

function ImagePreview({ attachment }: { attachment: AttachmentReference }) {
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  return <>
    {state === "loading" && <p role="status">正在加载图片…</p>}
    {state === "failed" && <p role="alert">图片不可用。</p>}
    {/* eslint-disable-next-line @next/next/no-img-element -- The lightbox displays the original file. */}
    {state !== "failed" && <img className="attachment-original" src={attachment.url} alt={attachment.filename}
      onLoad={() => setState("ready")} onError={() => setState("failed")} />}
    <div className="actions">
      <a className="button button-secondary" href={attachment.url} target="_blank" rel="noreferrer">
        <ExternalLink size={15} />在新标签页打开
      </a>
      <DownloadLink attachment={attachment} />
    </div>
  </>;
}

function TextPreview({ attachment }: { attachment: AttachmentReference }) {
  const { data, isPending, isError } = useQuery({
    queryKey: ["attachment-text", attachment.url],
    queryFn: async ({ signal }) => {
      const response = await fetch(attachment.url, { signal });
      if (!response.ok) throw new Error("无法读取附件。");
      return response.text();
    },
    staleTime: Infinity,
    retry: false,
  });
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const [limit, setLimit] = useState<number>();
  const preview = data === undefined ? undefined : slicePreviewText(
    data,
    limit ?? ATTACHMENT_PREVIEW_CHARS,
    limit === undefined ? ATTACHMENT_PREVIEW_LINES : undefined,
  );

  async function copy() {
    if (data === undefined) return;
    try {
      await navigator.clipboard.writeText(data);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }

  return <>
    {isPending && <p role="status">正在加载附件…</p>}
    {isError && <p role="alert">附件不可用，无法预览。</p>}
    <div className="actions">
      {copyStatus === "copied" && <span role="status">已复制</span>}
      {copyStatus === "failed" && <span role="alert">复制失败，请选中文本后手动复制。</span>}
      <Button disabled={data === undefined} onClick={() => void copy()}>复制全文</Button>
      <DownloadLink attachment={attachment} />
    </div>
    {preview && <pre><code>{preview.visibleText}</code></pre>}
    {preview?.truncated && <div className="actions payload-preview-actions">
      <span>已显示 {preview.visibleChars} / {preview.totalChars} 字符</span>
      <Button variant="ghost" onClick={() => setLimit((current) => (current ?? preview.visibleChars) + ATTACHMENT_PREVIEW_CHARS)}>加载更多</Button>
    </div>}
  </>;
}
