import { expect, test, type Page } from "@playwright/test";

const modelPicker = (page: Page) => page.getByRole("combobox", { name: "选择模型" });
const composer = (page: Page) => page.getByRole("textbox", { name: "输入消息" });

async function selectModel(page: Page, model: string) {
  await modelPicker(page).click();
  await page.getByRole("option", { name: new RegExp(model) }).click();
  await expect(modelPicker(page)).toContainText(model);
}

test("selects a model before the first run and lazily opens the collapsed trace", async ({ page }) => {
  const traceRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/trace")) traceRequests.push(request.url());
  });
  await page.goto("/");
  await selectModel(page, "测试备用模型");
  await composer(page).fill("slow model selection");
  await composer(page).press("Enter");
  await expect(page).toHaveURL(/\/c\//);
  await expect(modelPicker(page)).toBeDisabled();
  await expect(page.getByText(/已收到：slow model selection/)).toBeVisible();
  const trace = page.getByRole("button", { name: /执行轨迹.*测试备用模型/ });
  await expect(trace).toHaveAttribute("aria-expanded", "false");
  expect(traceRequests).toHaveLength(0);
  await trace.click();
  await expect(page.getByText("模型第 1 步")).toBeVisible();
  expect(traceRequests.length).toBeGreaterThan(0);
});

test("persists a model switch and refreshes the calibrated context window", async ({ page }) => {
  await page.goto("/");
  await composer(page).fill("context window");
  await composer(page).press("Enter");
  await expect(page.getByText("已收到：context window")).toBeVisible();
  const meter = page.getByRole("meter", { name: "上下文窗口占用比例" });
  await expect(meter).toHaveAttribute("max", "1200");
  await selectModel(page, "测试小窗口模型");
  await expect(meter).toHaveAttribute("max", "600");
  await expect(page.getByRole("group", { name: "上下文占用" })).toContainText("估算");
  await expect(modelPicker(page)).toBeEnabled();
  await page.reload();
  await expect(modelPicker(page)).toContainText("测试小窗口模型");
  await expect(meter).toHaveAttribute("max", "600");
  await expect(page.getByRole("button", { name: /执行轨迹.*测试视觉模型/ })).toBeVisible();
});

test("preserves the picture after a non-vision failure and shows the earlier model after retry", async ({ page }) => {
  await page.goto("/");
  await selectModel(page, "测试小窗口模型");
  await page.getByLabel("选择附件").setInputFiles({
    name: "vision.png",
    mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/qkQAAAAASUVORK5CYII=", "base64"),
  });
  await expect(page.getByRole("status").filter({ hasText: "当前模型不支持图片输入" })).toBeVisible();
  await composer(page).fill("inspect attachments");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(page.getByRole("alert").filter({ hasText: "当前模型不支持图片输入" })).toBeVisible();
  await expect(page.getByRole("button", { name: /执行轨迹.*测试小窗口模型.*失败.*0 步/ })).toBeVisible();

  await selectModel(page, "测试备用模型");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText(/"kind":"image"/)).toBeVisible();
  const retryTrace = page.getByRole("button", { name: /执行轨迹.*测试备用模型.*已完成.*重试 1 次/ });
  await expect(page.getByRole("button", { name: /执行轨迹.*测试小窗口模型.*失败/ })).toHaveCount(0);
  await retryTrace.click();
  const attempts = page.getByRole("region", { name: "前序尝试" });
  await expect(attempts.getByText(/测试小窗口模型.*失败/)).toBeVisible();
  await attempts.getByText(/测试小窗口模型.*失败/).click();
  await expect(attempts.getByText(/当前模型不支持图片输入/)).toBeVisible();
});

test("updates expanded steps during inline approval and restores tool timings after refresh", async ({ page }) => {
  await page.goto("/");
  await composer(page).fill("publish plan");
  await composer(page).press("Enter");
  const multiStep = page.getByRole("button", { name: /执行轨迹.*已完成.*3 步/ });
  await multiStep.click();
  await expect(page.getByText("模型第 3 步")).toBeVisible();
  await expect(page.getByRole("region", { name: "执行轨迹明细" }).getByText("publishArtifact", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "确认发布" }).click();
  const source = page.url().split("/").at(-1);
  let itemId = "";
  await expect.poll(async () => {
    const items: { id: string; sourceConversationId: string }[] = await (await page.request.get("/api/library")).json();
    itemId = items.find(({ sourceConversationId }) => sourceConversationId === source)?.id ?? "";
    return itemId;
  }).not.toBe("");

  await page.goto("/");
  await composer(page).fill("delete item " + itemId);
  await composer(page).press("Enter");
  const approval = page.getByRole("region", { name: "删除资料库条目审批" });
  await expect(approval).toBeVisible();
  await expect(modelPicker(page)).toBeDisabled();
  await page.getByRole("button", { name: /执行轨迹.*等待审批.*1 步/ }).click();
  await expect(page.getByRole("region", { name: "执行轨迹明细" }).getByText("deleteLibraryItem", { exact: true })).toBeVisible();
  await expect(page.getByText("模型第 1 步")).toBeVisible();
  await approval.getByRole("button", { name: "拒绝" }).click();
  await expect(page.getByRole("button", { name: /执行轨迹.*已完成.*2 步/ })).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("模型第 2 步")).toBeVisible();
  await expect(page.getByText(/审批等待 [\d.]+ (毫秒|秒)/)).toBeVisible();

  await page.reload();
  const finished = page.getByRole("button", { name: /执行轨迹.*已完成.*2 步/ });
  await expect(finished).toHaveAttribute("aria-expanded", "false");
  await finished.click();
  await expect(page.getByText("模型第 2 步")).toBeVisible();
  await expect(page.getByText(/审批等待 [\d.]+ (毫秒|秒)/)).toBeVisible();
});

test("shows step failures for an earlier model after a successful explicit retry", async ({ page }) => {
  await page.goto("/");
  await composer(page).fill("fail model request");
  await composer(page).press("Enter");
  await expect(page.getByRole("button", { name: /执行轨迹.*测试视觉模型.*失败.*1 步/ })).toBeVisible();
  await selectModel(page, "测试备用模型");
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("已收到：fail model request")).toBeVisible();
  await page.getByRole("button", { name: /执行轨迹.*测试备用模型.*已完成.*重试 1 次/ }).click();
  const attempts = page.getByRole("region", { name: "前序尝试" });
  await attempts.getByText(/测试视觉模型.*失败/).click();
  await expect(attempts.getByText("模型第 1 步")).toBeVisible();
  await expect(attempts.getByText(/执行中断/).first()).toBeVisible();
});
