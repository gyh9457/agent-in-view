import { handle } from "@/lib/conversations/http";
import { publicModelCatalog } from "@/lib/conversations/model-profiles";

export function GET() {
  return handle(() => Response.json(publicModelCatalog()));
}
