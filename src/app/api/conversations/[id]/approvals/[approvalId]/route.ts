import { approvalDecision } from "@/lib/conversations/contracts";
import { handle, readBody } from "@/lib/conversations/http";
import { getService } from "@/lib/conversations/runtime";

type Route = { params: Promise<{ id: string; approvalId: string }> };

export function POST(request: Request, { params }: Route) {
  return handle(async () => {
    const { id, approvalId } = await params;
    const input = await readBody(request, approvalDecision);
    return Response.json(await getService().decide(id, approvalId, input));
  });
}
