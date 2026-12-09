import { stopRunInput } from "@/lib/conversations/contracts";
import { handle, readBody, type ConversationRoute } from "@/lib/conversations/http";
import { getService } from "@/lib/conversations/runtime";

export function POST(request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { runId } = await readBody(request, stopRunInput);
    await getService().stop((await params).id, runId);
    return new Response(null, { status: 204 });
  });
}
