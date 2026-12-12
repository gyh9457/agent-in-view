import { expect, type Page } from "@playwright/test";

export function transcript(page: Page) {
  return page.getByRole("region", { name: "会话消息" });
}

export function composer(page: Page) {
  return page.getByRole("textbox", { name: "输入消息" });
}

export function stopButton(page: Page) {
  return page.getByRole("button", { name: "停止", exact: true });
}

export function liveRegion(page: Page) {
  return page.locator('[data-live-region="conversation"]');
}

export async function submit(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

export async function createConversation(page: Page, firstMessage: string) {
  await page.goto("/");
  await submit(page, firstMessage);
  await expect(page).toHaveURL(/\/c\//);
  await expect(transcript(page).getByText(`已收到：${firstMessage}`)).toBeVisible();
  await expect(stopButton(page)).toHaveCount(0);
}
