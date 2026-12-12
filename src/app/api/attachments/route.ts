import { handleMutation, RequestError } from "@/lib/conversations/http";
import { getStore } from "@/lib/conversations/runtime";

export function POST(request: Request) {
  return handleMutation(request, async () => {
    const form = await request.formData().catch(() => null);
    const files = form?.getAll("file");
    const hasExtraFile = form && Array.from(form.entries()).some(([name, value]) => name !== "file" && value instanceof File);
    if (files?.length !== 1 || !(files[0] instanceof File) || hasExtraFile) {
      throw new RequestError(400, "请使用 multipart/form-data 的 file 字段上传一个附件。");
    }
    return Response.json(await getStore().attachments.upload(files[0]), { status: 201 });
  });
}
