import { liveAvailable } from "@/lib/agent/live-runner";
import { ScenarioPicker } from "@/components/workbench/scenario-picker";

export const dynamic = "force-dynamic";

export default function Home() {
  return <ScenarioPicker liveAvailable={liveAvailable()} />;
}
