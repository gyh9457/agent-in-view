import { conversationQuery, createConversation } from "@/lib/conversations/contracts";
import { handle, handleMutation, readBody, RequestError } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { resolveModelProfile } from "@/lib/conversations/model-profiles";
import { getService } from "@/lib/conversations/runtime";

export function GET(request: Request) {
  return handle(async () => {
    const parsed = conversationQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) throw new RequestError(400, "检索参数无效。");
    return Response.json(await getService().list(parsed.data.query));
  });
}

export function POST(request: Request) {
  return handleMutation(request, async () => {
    const { firstMessage, attachmentIds, modelId } = await readBody(request, createConversation);
    const service = getService();
    const attachments = service.store.attachmentParts(attachmentIds);
    const profile = resolveModelProfile(modelId, true);
    const { conversation, run } = service.store.create(firstMessage, attachments, profile);
    service.launch(run, getModel(profile), profile);
    return Response.json(conversation, { status: 201 });
  });
}
