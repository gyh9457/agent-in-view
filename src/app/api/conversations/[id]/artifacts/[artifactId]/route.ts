import { saveArtifactInput } from "@/lib/conversations/contracts";
import { handle, handleMutation, readBody } from "@/lib/conversations/http";
import { getStore } from "@/lib/conversations/runtime";

type Route = { params: Promise<{ id: string; artifactId: string }> };

export function GET(_request: Request, { params }: Route) {
  return handle(async () => {
    const { id, artifactId } = await params;
    return Response.json(getStore().getArtifact(id, artifactId));
  });
}

export function PATCH(request: Request, { params }: Route) {
  return handleMutation(request, async () => {
    const { id, artifactId } = await params;
    return Response.json(getStore().saveArtifact(id, artifactId, await readBody(request, saveArtifactInput)));
  });
}
