import { libraryQuery } from "@/lib/conversations/contracts";
import { handle, RequestError } from "@/lib/conversations/http";
import { getStore } from "@/lib/conversations/runtime";

export function GET(request: Request) {
  return handle(() => {
    const parsed = libraryQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) throw new RequestError(400, "检索参数无效。");
    return Response.json(getStore().listLibrary(parsed.data.query ?? ""));
  });
}
