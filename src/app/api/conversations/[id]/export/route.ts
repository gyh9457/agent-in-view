import { exportConversation } from "@/lib/conversations/conversation-export";
import { handle, type ConversationRoute } from "@/lib/conversations/http";

export function GET(_request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { markdown, disposition } = await exportConversation((await params).id);
    return new Response(markdown, { headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Content-Disposition": disposition,
      "Cache-Control": "no-store",
    } });
  });
}
