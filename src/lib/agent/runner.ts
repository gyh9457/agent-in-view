import type { DraftContent, Feedback, FeedbackGroup } from "@/lib/task";

export type DraftInput = { feedback: Feedback[]; groups: FeedbackGroup[]; prompt: string };
export interface AgentRunner {
  compose(input: DraftInput): Promise<DraftContent>;
}
