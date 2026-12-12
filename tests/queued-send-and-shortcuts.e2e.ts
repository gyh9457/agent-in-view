import { expect, test, type Page } from "@playwright/test";

function transcript(page: Page) {
  return page.getByRole("region", { name: "会话消息" });
}

function composer(page: Page) {
  return page.getByRole("textbox", { name: "输入消息" });
}

function liveRegion(page: Page) {
  return page.locator('[data-live-region="conversation"]');
}

async function submit(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function createConversation(page: Page, firstMessage: string) {
  await page.goto("/");
  await submit(page, firstMessage);
  await expect(page).toHaveURL(/\/c\//);
  await expect(transcript(page).getByText(`已收到：${firstMessage}`)).toBeVisible();
  await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
}

test("queues a follow-up message while streaming and auto-sends it after completion", async ({ page }) => {
  await createConversation(page, "Queue baseline");

  await submit(page, "slow first turn");
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "排队发送" })).toBeVisible();

  await submit(page, "Queued follow-up");
  const queue = page.getByRole("region", { name: "待发送队列" });
  await expect(queue).toBeVisible();
  await expect(queue.getByText("Queued follow-up")).toBeVisible();
  await expect(composer(page)).toHaveValue("");
  await expect(liveRegion(page)).toHaveText("消息已加入发送队列");

  await expect(transcript(page).getByText(/已收到：slow first turn/)).toBeVisible();
  await expect(transcript(page).getByText("已收到：Queued follow-up")).toBeVisible();
  await expect(queue).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
});

test("stops generation with Escape, pauses the queue, and allows manual send or cancel", async ({ page }) => {
  await createConversation(page, "Escape stop baseline");

  await submit(page, "slow stop with escape");
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();

  await submit(page, "Paused after stop");
  const queue = page.getByRole("region", { name: "待发送队列" });
  await expect(queue.getByText("Paused after stop")).toBeVisible();

  await composer(page).press("Escape");
  await expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await expect(queue.getByText("当前回复已停止，排队消息已暂停")).toBeVisible();
  await expect(transcript(page).getByText("已收到：Paused after stop")).toHaveCount(0);

  await queue.getByRole("button", { name: "立即发送排队消息" }).click();
  await expect(transcript(page).getByText("已收到：Paused after stop")).toBeVisible();
  await expect(queue).toHaveCount(0);

  await submit(page, "slow cancel queued");
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();
  await submit(page, "Cancel me before finish");
  await expect(queue.getByText("Cancel me before finish")).toBeVisible();
  await queue.getByRole("button", { name: "取消排队消息" }).click();
  await expect(queue).toHaveCount(0);
  await expect(transcript(page).getByText(/已收到：slow cancel queued/)).toBeVisible();
  await expect(transcript(page).getByText("已收到：Cancel me before finish")).toHaveCount(0);
});

test("announces tool execution and approval via aria-live region", async ({ page }) => {
  await createConversation(page, "Live region baseline");

  await submit(page, "publish plan");
  await expect(page.getByRole("button", { name: "确认发布" })).toBeVisible();
  await expect(liveRegion(page)).toContainText(/需要审批：发布产物到资料库|工具执行完成|回复已生成/);
});

test("opens command palette with Ctrl+K to switch and create conversations without cancelling active runs on Esc", async ({ page }) => {
  await createConversation(page, "Alpha Switch Target");
  const alphaUrl = page.url();

  await createConversation(page, "Beta Active Conversation");
  const betaUrl = page.url();
  expect(betaUrl).not.toBe(alphaUrl);

  await submit(page, "slow palette escape check");
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "快捷切换与新建会话" });
  await expect(palette).toBeVisible();

  // Pressing Escape closes the dialog without stopping the running generation.
  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();
  await expect(transcript(page).getByText(/已收到：slow palette escape check/)).toBeVisible();

  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  const input = palette.getByRole("combobox", { name: "搜索会话或操作" });
  await input.fill("Alpha Switch Target");
  await input.press("Enter");
  await expect(page).toHaveURL(alphaUrl);
  await expect(transcript(page).getByText("已收到：Alpha Switch Target")).toBeVisible();

  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await input.fill("新建会话");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("heading", { name: "新会话" })).toBeVisible();
});
