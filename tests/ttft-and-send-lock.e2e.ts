import { expect, test, type Page } from "@playwright/test";
import type { ConversationSnapshot } from "../src/lib/conversations/contracts";

function transcript(page: Page) {
  return page.getByRole("region", { name: "会话消息" });
}

function waiting(page: Page) {
  return transcript(page).getByRole("status").filter({ hasText: "正在思考…" });
}

function composer(page: Page) {
  return page.getByRole("textbox", { name: "输入消息" });
}

async function submit(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Enter");
}

async function openConversation(page: Page) {
  await page.goto("/");
  await submit(page, "TTFT baseline");
  await expect(transcript(page).getByText("已收到：TTFT baseline")).toBeVisible();
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);
}

async function snapshot(page: Page): Promise<ConversationSnapshot> {
  const path = new URL(page.url()).pathname.replace(/^\/c\//, "/api/conversations/");
  const response = await page.request.get(path);
  expect(response.ok()).toBeTruthy();
  return response.json();
}

test("waits until the first visible stream part and submits only once for synchronous submits", async ({ page }) => {
  await openConversation(page);
  const before = await snapshot(page);
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/chat")) {
      requests.push(request.postDataJSON().messageId);
    }
  });

  await composer(page).fill("ttft wait");
  await composer(page).evaluate((input: HTMLTextAreaElement) => {
    input.form?.requestSubmit();
    input.form?.requestSubmit();
  });
  await expect(waiting(page)).toBeVisible();
  await expect(composer(page)).toHaveValue("");
  await expect(waiting(page)).toBeVisible();
  await expect(transcript(page).locator('article[data-role="assistant"]')).toHaveCount(1);
  await expect(transcript(page).getByText("首个可见分片。", { exact: true })).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  await expect(transcript(page).getByText(/已收到：ttft wait/)).toBeVisible();
  await expect(page.getByRole("button", { name: "停止" })).toHaveCount(0);

  const after = await snapshot(page);
  expect(requests).toHaveLength(1);
  expect(after.messages.filter(({ role }) => role === "user").map(({ id }) => id))
    .toEqual([...before.messages.filter(({ role }) => role === "user").map(({ id }) => id), ...requests]);
  expect(after.runTraces).toHaveLength(before.runTraces.length + 1);
  expect(after.lastRun?.status).toBe("completed");
  await submit(page, "Send after completion");
  await expect(transcript(page).getByText("已收到：Send after completion")).toBeVisible();
});

test("waits during explicit retry even with an earlier visible assistant reply", async ({ page }) => {
  await openConversation(page);
  await submit(page, "ttft retry");
  await expect(transcript(page).getByText("失败前的回复。")).toBeVisible();
  const retryGate = Promise.withResolvers<void>();
  await page.route("**/api/conversations/*/retry", async (route) => {
    await retryGate.promise;
    await route.continue();
  }, { times: 1 });
  const retry = page.getByRole("button", { name: "重试", exact: true });
  try {
    await retry.click();
    await expect(waiting(page)).toBeVisible();
  } finally {
    retryGate.resolve();
  }
  await expect(transcript(page).getByText("首个可见分片。", { exact: true })).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  await expect(transcript(page).getByText(/已收到：ttft retry/)).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  expect((await snapshot(page)).lastRun?.retry).toBe(true);
});

test("preserves the draft and releases the send lock after an unaccepted submission", async ({ page }) => {
  await openConversation(page);
  await page.route("**/api/conversations/*/chat", (route) => route.fulfill({
    status: 503,
    json: { error: "Fixture request rejected" },
  }), { times: 1 });
  await submit(page, "Retry the saved draft");
  await expect(transcript(page).getByRole("alert")).toHaveText("Fixture request rejected");
  await expect(transcript(page).getByText("Retry the saved draft", { exact: true })).toHaveCount(0);
  await expect(composer(page)).toHaveValue("Retry the saved draft");
  await composer(page).press("Enter");
  await expect(transcript(page).getByText("已收到：Retry the saved draft")).toBeVisible();
  await expect(composer(page)).toHaveValue("");
});
