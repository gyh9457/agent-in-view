import { renameConversation } from "@/lib/conversations/contracts";
import { handle, readBody, type ConversationRoute } from "@/lib/conversations/http";
import { getService, getStore } from "@/lib/conversations/runtime";

export function GET(_request: Request, { params }: ConversationRoute) {
  return handle(async () => Response.json(await getService().recover((await params).id)));
}

export function PATCH(request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const { title } = await readBody(request, renameConversation);
    return Response.json(getStore().rename((await params).id, title));
  });
}

export function DELETE(_request: Request, { params }: ConversationRoute) {
  return handle(async () => {
    const id = (await params).id;
    await getService().reconcile(id);
    getStore().remove(id);
    return new Response(null, { status: 204 });
  });
}
