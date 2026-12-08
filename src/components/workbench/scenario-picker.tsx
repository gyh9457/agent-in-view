"use client";

import { ArrowRight, BookOpenCheck, Cable, ChevronRight, CircleCheck, Cpu, LoaderCircle, ShieldX, Wrench } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { scenarios, type Scenario, type TaskSnapshot } from "@/lib/task";
import { postJson } from "./client-api";

const icons = [CircleCheck, ShieldX, Wrench, Cable];

export function ScenarioPicker({ liveAvailable }: { liveAvailable: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState<Scenario | null>(null);
  const [error, setError] = useState("");

  async function launch(scenario: Scenario) {
    setPending(scenario);
    setError("");
    try {
      const task = await postJson<TaskSnapshot>("/api/tasks", { scenario });
      router.push(`/tasks/${task.id}?start=1`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法创建任务。");
      setPending(null);
    }
  }

  return (
    <main className="home">
      <section className="home-intro">
        <div>
          <div className="section-kicker"><BookOpenCheck size={16} /> 反馈整理 Agent</div>
          <h1>产品反馈工作台</h1>
          <p>跟随 Agent 整理本周反馈，查看结论背后的原文、编辑草稿，再决定是否保存周报。</p>
        </div>
        <div className="workflow-preview" aria-label="任务流程">
          <span>检索与归类</span><ChevronRight size={15} /><span>草稿审阅</span><ChevronRight size={15} /><span>审批入库</span>
        </div>
      </section>
      <section aria-labelledby="replay-title">
        <header className="section-heading"><div><h2 id="replay-title">Replay 场景</h2><p>从任意场景开始。Replay 无需模型 API Key。</p></div></header>
        <div className="scenario-grid">
          {scenarios.map((scenario, index) => {
            const Icon = icons[index];
            return (
              <article className="scenario-card" key={scenario.id}>
                <span className={`scenario-icon scenario-icon-${index}`}><Icon size={23} /></span>
                <h3>{scenario.title}</h3>
                <p>{scenario.description}</p>
                <Button disabled={pending !== null} aria-label={`运行${scenario.title}`} onClick={() => void launch(scenario.id)}>
                  运行场景 {pending === scenario.id ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}
                </Button>
              </article>
            );
          })}
        </div>
      </section>
      <section className="live-card" aria-labelledby="live-title">
        <span className="scenario-icon"><Cpu size={22} /></span>
        <div><h2 id="live-title">Live 模式</h2><p>{liveAvailable ? "使用服务端配置的模型，整理同一批反馈。" : "在服务端配置模型 API Key、端点和模型后即可运行。"}</p></div>
        <Button disabled={!liveAvailable || pending !== null} onClick={() => void launch("live")}>
          运行 Live {pending === "live" ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}
        </Button>
      </section>
      {error && <p className="notice error" role="alert">{error}</p>}
    </main>
  );
}
