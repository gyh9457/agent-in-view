import { expect, test } from "@playwright/test";

test("approves the weekly report in a zero-key replay", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "运行审批入库" }).click();
  await expect(page.getByRole("heading", { name: "产品反馈周报" })).toBeVisible();
  await page.getByRole("button", { name: "确认保存" }).click();
  await expect(page.getByText("已保存到资料库")).toBeVisible();
  await page.getByRole("link", { name: "资料库", exact: true }).click();
  await expect(page.getByRole("heading", { name: "产品反馈周报" })).toBeVisible();
});

test("uses the same approval after editing, comparing and refreshing", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "运行审批入库" }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("textbox", { name: "周报标题" }).fill("已修订的反馈周报");
  await page.getByRole("textbox", { name: "Markdown 正文" }).fill("修改后的正文 [FB-002]");
  await page.getByRole("button", { name: "保存编辑" }).click();
  await page.getByRole("button", { name: "与 v1 对比" }).click();
  await expect(page.getByLabel("草稿行级对比")).toContainText("已修订的反馈周报");
  await page.reload();
  await expect(page.getByRole("heading", { name: "已修订的反馈周报" })).toBeVisible();
  await expect(page.getByRole("article").getByText("整理本周的产品反馈")).toBeVisible();
  await expect(page.getByRole("button", { name: "确认保存" })).toBeEnabled();
});

test("shows feedback sources and preserves them after user rejection", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "运行拒绝审批" }).click();
  await page.getByRole("region", { name: "会话", exact: true }).getByRole("button", { name: "查看原始反馈 FB-001", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("刷新后需要看到刚运行的步骤");
  await page.getByRole("button", { name: "关闭原始反馈" }).click();
  await page.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect(page.getByText("已拒绝审批")).toBeVisible();
  await page.reload();
  await expect(page.getByText("已拒绝审批")).toBeVisible();
  await page.getByRole("region", { name: "任务面板" }).getByRole("listitem").filter({ hasText: "任务刷新后恢复上下文" }).getByRole("button", { name: "查看原始反馈 FB-001", exact: true }).click();
  await expect(page.getByRole("dialog")).toContainText("2026-05-11");
});

test("retains completed tool outputs and retries from the failed step", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "运行工具失败" }).click();
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "步骤成果" }).click();
  await expect(page.getByText("任务恢复 · 2 条")).toBeVisible();
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByRole("tab", { name: "周报草稿" }).click();
  await expect(page.getByRole("button", { name: "确认保存" })).toBeEnabled();
  await expect(page.getByText("找到 6 条反馈", { exact: true })).toHaveCount(1);
});

test("disconnects and requests later events for the same run", async ({ page }) => {
  await page.goto("/");
  const resumed = page.waitForRequest((request) => request.method() === "GET" && request.url().includes("/stream?afterSeq="));
  await page.getByRole("button", { name: "运行断网续接" }).click();
  const resumeUrl = new URL((await resumed).url());
  expect(Number(resumeUrl.searchParams.get("afterSeq"))).toBeGreaterThan(0);
  expect(resumeUrl.searchParams.get("runId")).toBeTruthy();
  await expect(page.getByText("归纳为 3 个主题", { exact: true })).toBeVisible();
  await expect(page.getByRole("article").getByText("检索反馈", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "确认保存" })).toBeEnabled();
  await expect(page.getByText("找到 6 条反馈", { exact: true })).toHaveCount(1);
});

test("resizes desktop panes and keeps mobile approval through tab switches", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "运行审批入库" }).click();
  await expect(page.getByRole("button", { name: "确认保存" })).toBeEnabled();
  const pane = page.getByRole("region", { name: "会话", exact: true });
  const width = (await pane.boundingBox())!.width;
  await page.getByRole("separator", { name: "调整面板宽度" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(width);
  await page.setViewportSize({ width: 390, height: 820 });
  await page.getByRole("tab", { name: "任务", exact: true }).click();
  await expect(page.getByRole("button", { name: "确认保存" })).toBeVisible();
  await page.getByRole("tab", { name: "会话", exact: true }).click();
  await expect(page.getByText("周报已生成", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "任务", exact: true }).click();
  await page.getByRole("button", { name: "确认保存" }).click();
  await expect(page.getByText("已保存到资料库")).toBeVisible();
});

test("recovers the same task after the browser goes offline", async ({ page, context }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "运行审批入库" }).click();
  await expect(page.getByText("检索反馈", { exact: true }).first()).toBeVisible();
  const taskUrl = page.url();
  await context.setOffline(true);
  await expect(page.getByText("网络连接中断。联网后会恢复任务进度。")).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole("button", { name: "确认保存" })).toBeEnabled();
  await expect(page).toHaveURL(taskUrl);
  await expect(page.getByText("周报已生成", { exact: true })).toHaveCount(1);
});

test("retries resume after two failed connection attempts", async ({ page }) => {
  await page.goto("/");
  let attempts = 0;
  await page.route("**/stream?afterSeq=*", async (route) => {
    attempts += 1;
    if (attempts <= 2) await route.abort("connectionfailed");
    else await route.continue();
  });
  await page.getByRole("button", { name: "运行断网续接" }).click();
  await expect(page.getByRole("button", { name: "确认保存" })).toBeEnabled();
  expect(attempts).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole("article").getByText("检索反馈", { exact: true })).toHaveCount(2);
});
