import { TaskLoader } from "@/components/workbench/task-loader";

export default async function TaskPage({
  params, searchParams,
}: {
  params: Promise<{ taskId: string }>;
  searchParams: Promise<{ start?: string }>;
}) {
  const [{ taskId }, { start }] = await Promise.all([params, searchParams]);
  return <TaskLoader id={taskId} autoStart={start === "1"} />;
}
