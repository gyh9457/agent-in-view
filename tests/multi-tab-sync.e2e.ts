import { expect, test, type Page } from "@playwright/test";
import { draftStorageKey } from "@/components/conversations/draft-storage";

const composer = (page: Page) => page.getByRole("textbox", { name: "输入消息" });
const transcript = (page: Page) => page.getByRole("region", { name: "会话消息" });
const approval = (page: Page) => page.getByRole("region", { name: "MCP 工具审批" });

async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await page.getByRole("button", { name: "发送", exact: true }).click();
}

async function openConversation(first: Page, second: Page, message: string) {
  await first.goto("/");
  await send(first, message);
  await expect(first).toHaveURL(/\/c\//);
  await expect(first.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  await second.addInitScript(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  });
  await second.goto(first.url());
  await expect(second.getByRole("button", { name: "发送", exact: true })).toBeVisible();
  return new URL(first.url()).pathname.split("/").at(-1)!;
}

function trackStreams(page: Page) {
  const streams: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/stream")) streams.push(url);
  });
  return streams;
}

test("a visible tab follows the active run and receives its approval decision", async ({ page, context }) => {
  const second = await context.newPage();
  await openConversation(page, second, "visible tab baseline");
  const streams = trackStreams(second);
  await send(page, "mcp write visible sync");
  await expect(approval(second)).toContainText('"text": "visible sync"');
  await expect(transcript(second).getByText("mcp write visible sync", { exact: true })).toHaveCount(1);
  expect(streams).toHaveLength(1);
  await approval(page).getByRole("button", { name: "拒绝" }).click();
  await expect(transcript(second).getByText(/^MCP rejected:/)).toHaveCount(1);
  await expect(approval(second).getByRole("button", { name: "拒绝" })).toHaveCount(0);
  expect(streams).toHaveLength(1);
});

test("a hidden tab waits for visibility and follows the active run once", async ({ page, context }) => {
  const second = await context.newPage();
  const id = await openConversation(page, second, "hidden tab baseline");
  const streams = trackStreams(second);
  const snapshots: string[] = [];
  second.on("request", (request) => {
    if (new URL(request.url()).pathname === `/api/conversations/${id}`) snapshots.push(request.url());
  });
  await second.evaluate((conversationId) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    const channel = new BroadcastChannel("agent-in-view:tab-sync");
    channel.addEventListener("message", ({ data }) => {
      if (data.conversationId === conversationId && data.type === "run_started") {
        document.body.dataset.runStarted = "true";
        channel.close();
      }
    });
  }, id);
  await send(page, "mcp write hidden sync");
  await expect(approval(page)).toContainText('"text": "hidden sync"');
  await expect(second.locator("body")).toHaveAttribute("data-run-started", "true");
  await expect(transcript(second).getByText("mcp write hidden sync", { exact: true })).toHaveCount(0);
  expect(streams).toHaveLength(0);
  expect(snapshots).toHaveLength(0);

  await second.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(approval(second)).toContainText('"text": "hidden sync"');
  expect(streams).toHaveLength(1);
  expect(Number(streams[0].searchParams.get("afterSeq"))).toBeGreaterThan(0);
  await approval(second).getByRole("button", { name: "拒绝" }).click();
  await expect(transcript(page).getByText(/^MCP rejected:/)).toBeVisible();
});

test("a concurrent send aligns after 409 and preserves the rejected text and attachment", async ({ page, context }) => {
  const second = await context.newPage();
  const id = await openConversation(page, second, "concurrent tab baseline");
  let release!: () => void;
  const firstRunStarted = new Promise<void>((resolve) => { release = resolve; });
  await second.route(`**/api/conversations/${id}/chat`, async (route) => {
    await firstRunStarted;
    await route.continue();
  });
  await second.getByLabel("选择附件").setInputFiles({
    name: "unsent.txt", mimeType: "text/plain", buffer: Buffer.from("Unsent draft attachment"),
  });
  await expect(second.getByRole("list", { name: "待发送附件" }).getByText("已就绪")).toBeVisible();
  const rejected = second.waitForResponse((response) => response.url().endsWith("/chat") && response.status() === 409);
  await send(second, "unsent draft text");
  await send(page, "mcp write concurrent winner");
  await expect(approval(page)).toContainText('"text": "concurrent winner"');
  release();
  await rejected;

  await expect(second.getByText("该会话已在其他标签页更新")).toHaveAttribute("aria-live", "polite");
  await expect(approval(second)).toContainText('"text": "concurrent winner"');
  await expect(composer(second)).toHaveValue("unsent draft text");
  await expect(second.getByRole("list", { name: "待发送附件" }).getByRole("button", { name: "预览 unsent.txt" })).toBeVisible();
  await expect(transcript(second).getByText("unsent draft text", { exact: true })).toHaveCount(0);
  await approval(page).getByRole("button", { name: "拒绝" }).click();
  await expect(transcript(second).getByText(/^MCP rejected:/)).toBeVisible();
  await second.reload();
  await expect(composer(second)).toHaveValue("unsent draft text");
  await expect(second.getByRole("list", { name: "待发送附件" }).getByRole("button", { name: "预览 unsent.txt" })).toBeVisible();
});

test("a conflicting approval refreshes the decision and preserves the composer", async ({ page, context }) => {
  const second = await context.newPage();
  const id = await openConversation(page, second, "approval conflict baseline");
  await send(page, "mcp write approval conflict");
  await expect(approval(second)).toContainText('"text": "approval conflict"');
  await composer(second).fill("Keep this text after approval");

  let release!: () => void;
  const decided = new Promise<void>((resolve) => { release = resolve; });
  await second.route(`**/api/conversations/${id}/approvals/*`, async (route) => {
    await decided;
    await route.continue();
  });
  const rejected = second.waitForResponse((response) => response.url().includes("/approvals/") && response.status() === 409);
  await approval(second).getByRole("button", { name: "批准执行" }).click();
  await approval(page).getByRole("button", { name: "拒绝" }).click();
  await expect(transcript(page).getByText(/^MCP rejected:/)).toBeVisible();
  release();
  await rejected;

  await expect(second.getByText("该会话已在其他标签页更新")).toHaveAttribute("aria-live", "polite");
  await expect(transcript(second).getByText(/^MCP rejected:/)).toHaveCount(1);
  await expect(composer(second)).toHaveValue("Keep this text after approval");
});

test("artifact saves preserve another tab's local edit and deletion removes its drafts", async ({ page, context }) => {
  const second = await context.newPage();
  const id = await openConversation(page, second, "create artifacts");
  for (const tab of [page, second]) await tab.getByRole("button", { name: "计划 · v1", exact: true }).click();
  const content = (tab: Page) => tab.getByRole("textbox", { name: "产物内容" });
  await content(second).fill("# Other tab draft");
  await content(page).fill("# Saved in first tab");
  await page.getByRole("button", { name: "保存新版本" }).click();
  await expect(second.getByText("本地编辑基于 v1，最新保存版本为 v2。")).toBeVisible();
  await expect(content(second)).toHaveValue("# Other tab draft");
  await content(second).fill("# Draft to delete");
  await composer(second).fill("Composer to delete");
  await second.clock.install();
  await second.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await page.locator(".conversation-row").filter({ has: page.locator(`a[href="/c/${id}"]`) })
    .getByRole("button", { name: "删除 create artifacts" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(second).toHaveURL("/");
  const notice = second.getByText("会话已在其他标签页删除");
  await expect(notice).toHaveAttribute("aria-live", "polite");
  await second.clock.fastForward(5_000);
  await second.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(notice).toBeVisible();
  await second.clock.fastForward(4_000);
  await expect(notice).toHaveCount(0);
  const entries = await second.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{"entries":[]}').entries, draftStorageKey);
  expect(entries.every((entry: { key: string; conversationId?: string }) =>
    entry.key !== id && entry.conversationId !== id)).toBe(true);
});

test("a snapshot 404 redirects and clears local drafts without a broadcast", async ({ page, context }) => {
  const second = await context.newPage();
  const id = await openConversation(page, second, "missing conversation baseline");
  await composer(second).fill("Draft for missing conversation");
  const path = `/api/conversations/${id}`;
  expect((await page.request.delete(path)).status()).toBe(204);

  await second.reload();
  await expect(second).toHaveURL("/");
  await expect(second.getByText("会话已在其他标签页删除")).toBeVisible();
  const entries = await second.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{"entries":[]}').entries, draftStorageKey);
  expect(entries).toHaveLength(0);
});
