import { expect, test, type Page } from "@playwright/test";

const firstThought = "先检查已知条件。";
const secondThought = "再比较候选方案。";
const fullReasoning = firstThought + "\n" + secondThought;

async function startReasoning(page: Page) {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("stream reasoning");
  await composer.press("Enter");
}

test("streams reasoning and folds it at completion, then restores it as history", async ({ page }) => {
  await startReasoning(page);
  const thinking = page.getByRole("button", { name: /^思考中 · \d+s$/ });
  const panel = page.getByRole("region", { name: "思考过程正文" });
  await expect(thinking).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toContainText(firstThought);
  await expect(thinking).toHaveText(/^思考中 · [1-9]\d*s$/);
  await expect(panel).toHaveText(fullReasoning);

  const completed = page.getByRole("button", { name: /^已思考 [1-9]\d*s$/ });
  await expect(completed).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await expect(page.getByText("推理完成后的答复。")).toBeVisible();
  await expect(page.getByRole("button", { name: "重新生成" })).toBeEnabled();

  await page.reload();
  const history = page.getByRole("button", { name: "思考过程", exact: true });
  await expect(history).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();
  await history.click();
  await expect(panel).toHaveText(fullReasoning);

  const conversationUrl = page.url();
  await page.getByRole("link", { name: "新会话" }).click();
  await expect(page).toHaveURL(new URL("/", conversationUrl).href);
  await expect(history).toHaveCount(0);
  await page.getByRole("link", { name: "stream reasoning", exact: true }).click();
  await expect(page).toHaveURL(conversationUrl);
  await expect(history).toHaveAttribute("aria-expanded", "false");
});

test("preserves manual reasoning toggles as more text streams and the reply finishes", async ({ page }) => {
  await startReasoning(page);
  const thinking = page.getByRole("button", { name: /^思考中 · \d+s$/ });
  const panel = page.getByRole("region", { name: "思考过程正文" });
  await expect(thinking).toHaveAttribute("aria-expanded", "true");
  await thinking.click();
  await expect(thinking).toHaveAttribute("aria-expanded", "false");
  await expect(thinking).toHaveText(/^思考中 · [1-9]\d*s$/);
  await expect(thinking).toHaveAttribute("aria-expanded", "false");
  await expect(panel).toBeHidden();

  await thinking.click();
  await expect(panel).toHaveText(fullReasoning);
  await expect(page.getByText("推理完成后的答复。")).toBeVisible();
  const completed = page.getByRole("button", { name: /^已思考 [1-9]\d*s$/ });
  await expect(completed).toHaveAttribute("aria-expanded", "true");
  await expect(panel).toHaveText(fullReasoning);
});
