import { Workbench } from "@/components/conversations/workbench";

import { hasModelConfiguration, modelConfigurationHint } from "@/lib/conversations/model";

export const dynamic = "force-dynamic";

export default function Home() {
  return <Workbench configurationHint={hasModelConfiguration() ? undefined : modelConfigurationHint} />;
}
