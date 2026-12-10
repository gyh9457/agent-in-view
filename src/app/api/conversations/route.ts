import { createConversation } from "@/lib/conversations/contracts";
import { handle, readBody } from "@/lib/conversations/http";
import { getModel } from "@/lib/conversations/model";
import { resolveModelProfile } from "@/lib/conversations/model-profiles";
import { getService } from "@/lib/conversations/runtime";

export function GET() {
  return handle(async () => Response.json(await getService().list()));
}

export function POST(request: Request) {
  return handle(async () => {
    const { firstMessage, attachmentIds, modelId } = await readBody(request, createConversation);
    const service = getService();
    const attachments = service.store.attachmentParts(attachmentIds);
    const profile = resolveModelProfile(modelId, true);
    const { conversation, run } = service.store.create(firstMessage, attachments, profile);
    service.launch(run, getModel(profile), profile);
    return Response.json(conversation, { status: 201 });
  });
}
