import { handle, RequestError } from "@/lib/conversations/http";
import { getStore } from "@/lib/conversations/runtime";

export function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const { id } = await params;
    const { attachments } = getStore();
    const attachment = attachments.get(id);
    const bytes = attachment && await attachments.read(attachment.sha256);
    if (!bytes) throw new RequestError(404, "找不到此附件。");
    return new Response(bytes, {
      headers: {
        "Content-Type": attachment.kind === "image" ? attachment.mediaType : "text/plain; charset=utf-8",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, max-age=31536000, immutable",
      },
    });
  });
}
