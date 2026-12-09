import { Workbench } from "@/components/conversations/workbench";
import { hasModelConfiguration, modelConfigurationHint } from "@/lib/conversations/model";

export const dynamic = "force-dynamic";

export default async function ConversationPage({ params }: { params: Promise<{ conversationId: string }> }) {
  return <Workbench id={(await params).conversationId} configurationHint={hasModelConfiguration() ? undefined : modelConfigurationHint} />;
}
