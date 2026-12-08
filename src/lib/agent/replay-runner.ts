import { reportingPeriod } from "@/lib/scenarios/feedback";
import type { AgentRunner, DraftInput } from "./runner";

export class ReplayRunner implements AgentRunner {
  async compose({ feedback, groups }: DraftInput) {
    const sections = groups.map(({ category, ids }) => {
      const rows = feedback.filter((entry) => ids.includes(entry.id));
      return [
        `### ${category}`,
        ...rows.map((entry) => `- **${entry.title}** · ${entry.body} [${entry.id}]`),
      ].join("\n");
    });

    return {
      title: "产品反馈周报",
      markdown: [
        `报告周期：${reportingPeriod}`,
        `本周整理了 ${feedback.length} 条反馈，主要集中在 ${groups.length} 个主题。`,
        ...sections,
        "### 后续关注\n- 优先验证任务恢复和审批入库的一致性。 [FB-001] [FB-003]",
      ].join("\n\n"),
    };
  }
}
