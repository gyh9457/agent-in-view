import { handle } from "@/lib/conversations/http";
import { getService } from "@/lib/conversations/runtime";

export function GET(_request: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  return handle(async () => {
    const { id, runId } = await params;
    const service = getService();
    await service.reconcile(id);
    return Response.json(service.store.trace(id, runId));
  });
}
