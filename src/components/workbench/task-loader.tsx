"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import type { TaskRecovery } from "@/lib/task";
import { requestJson } from "./client-api";
import { Workbench } from "./workbench";

export function TaskLoader({ id, autoStart }: { id: string; autoStart: boolean }) {
  const [recovery, setRecovery] = useState<TaskRecovery>();
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    requestJson<TaskRecovery>(`/api/tasks/${id}`, { signal: controller.signal }).then(
      setRecovery,
      (cause) => { if (!controller.signal.aborted) setError(cause.message); },
    );
    return () => controller.abort();
  }, [id, attempt]);

  if (recovery?.snapshot.id === id) return <Workbench key={id} initial={recovery} autoStart={autoStart} />;
  return (
    <main className="center-state">
      {error ? <><p role="alert">{error}</p><Button onClick={() => { setError(""); setAttempt((value) => value + 1); }}>重新加载</Button></> : <p role="status">正在加载任务…</p>}
    </main>
  );
}
