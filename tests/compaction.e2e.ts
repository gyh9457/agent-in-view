import { expect, test, type Page } from "@playwright/test";

async function send(page: Page, text: string) {
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill(text);
  await composer.press("Enter");
}

const secondMessage = "Second historical message " + "b".repeat(900);

async function fillHistory(page: Page, marker: string) {
  await page.goto("/");
  const firstMessage = marker + " " + "a".repeat(1100);
  await send(page, firstMessage);
  await expect(page.getByText("已收到：" + firstMessage, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "发送" })).toBeVisible();
  await send(page, secondMessage);
  await expect(page.getByText("已收到：" + secondMessage, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "发送" })).toBeVisible();
  return firstMessage;
}

test("replays a running compaction and restores its boundary, occupancy and original messages", async ({ page }) => {
  const firstMessage = await fillHistory(page, "Historical objective slow compaction");
  const original = new URL(page.url());
  const usage = page.getByLabel("上下文占用");
  await expect(usage).toContainText(/\/ 1,200 Token/);
  const before = await usage.innerText();
  await send(page, "Third reply");
  const compressing = page.getByText("正在压缩上下文", { exact: true });
  await expect(compressing).toBeVisible();
  await page.reload();
  await expect(compressing).toBeVisible();

  const boundary = page.locator("article[data-role=user]").filter({ hasText: secondMessage });
  const card = boundary.locator("xpath=following-sibling::*[1]");
  const disclosure = card.getByText("已压缩前 3 条消息", { exact: true });
  const summary = card.getByText("保留对话目标与约束。", { exact: true });
  await expect(disclosure).toBeVisible();
  await expect(summary).toBeHidden();
  await disclosure.click();
  await expect(summary).toBeVisible();
  await expect(page.getByText("已收到：Third reply")).toBeVisible();
  await expect(page.getByRole("button", { name: "发送" })).toBeVisible();
  await expect(usage).not.toHaveText(before);
  const after = await usage.innerText();

  const first = page.locator("article[data-role=user]").filter({ hasText: firstMessage });
  await first.scrollIntoViewIfNeeded();
  await expect(first.getByRole("button", { name: "编辑" })).toBeVisible();
  await expect(page.getByText("已收到：" + firstMessage, { exact: true })).toBeVisible();

  await page.reload();
  await expect(disclosure).toBeVisible();
  await expect(summary).toBeHidden();
  await expect(usage).toHaveText(after);

  await page.getByRole("link", { name: "新会话" }).click();
  await expect(page).toHaveURL(/\/$/);
  await send(page, "Other conversation");
  await expect(page.getByText("已收到：Other conversation")).toBeVisible();
  await expect(page).not.toHaveURL(original.href);
  await page.locator(`aside a[href="${original.pathname}"]`).click();
  await expect(page).toHaveURL(original.href);
  await expect(disclosure).toBeVisible();
  await expect(usage).toHaveText(after);
});

test("shows a non-blocking fallback when compaction fails", async ({ page }) => {
  await fillHistory(page, "Historical objective fail compaction");
  await send(page, "Reply after fallback");
  await expect(page.getByText("上下文压缩失败，已按预算保留近期消息并继续回复。")).toBeVisible();
  await expect(page.getByText("已收到：Reply after fallback")).toBeVisible();
  await expect(page.getByText(/已压缩前 .* 条消息/)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "发送" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("上下文压缩失败，已按预算保留近期消息并继续回复。")).toBeVisible();
});
