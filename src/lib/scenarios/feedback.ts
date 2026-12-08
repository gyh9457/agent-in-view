import type { Feedback, FeedbackGroup } from "@/lib/task";

export const reportingPeriod = "2026-05-11 至 2026-05-17";

export const feedback: Feedback[] = [
  { id: "FB-001", title: "任务刷新后恢复上下文", body: "刷新后需要看到刚运行的步骤和已经编辑的草稿，避免重新整理。", date: "2026-05-11", category: "任务恢复", channel: "产品访谈" },
  { id: "FB-002", title: "生成周报需要原始引用", body: "看到总结时希望直接点到原始反馈，判断哪些结论来自相同问题。", date: "2026-05-12", category: "来源溯源", channel: "社区讨论" },
  { id: "FB-003", title: "双击保存只需要一份", body: "点击确认后没有即时反馈，有时会再点一次，资料库应该只出现一份。", date: "2026-05-13", category: "审批体验", channel: "支持工单" },
  { id: "FB-004", title: "断线后继续原任务", body: "在通勤中切换网络时，希望任务能继续运行并接上已经看到的消息。", date: "2026-05-14", category: "任务恢复", channel: "产品访谈" },
  { id: "FB-005", title: "确认前能对比草稿修改", body: "审阅时会改标题和措辞，希望一眼看到与初稿相比改了什么。", date: "2026-05-15", category: "审批体验", channel: "社区讨论" },
  { id: "FB-006", title: "来源需要显示时间与渠道", body: "同一个建议可能来自不同场景，打开引用时希望知道反馈日期和渠道。", date: "2026-05-16", category: "来源溯源", channel: "产品访谈" },
];

export function groupFeedback(items: Feedback[]): FeedbackGroup[] {
  const groups = Map.groupBy(items, (item) => item.category);
  return [...groups.entries()].map(([category, entries]) => ({ category, ids: entries.map((item) => item.id) }));
}
