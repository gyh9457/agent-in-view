import { expect, test } from "@playwright/test";

test("reports a stalled stream and offline state, then resumes the same reply from its cursor", async ({ context, page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    const fetchNormally = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await fetchNormally(input, init);
      if (typeof input !== "string" || !input.endsWith("/chat") || !response.body) return response;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let received = "";
      let stalled = false;
      return new Response(new ReadableStream({
        async pull(controller) {
          if (stalled) return;
          const { value, done } = await reader.read();
          if (done) return controller.close();
          controller.enqueue(value);
          received += decoder.decode(value, { stream: true });
          if (received.includes("前缀。")) {
            stalled = true;
            void reader.cancel();
          }
        },
        cancel: () => reader.cancel(),
      }), { status: response.status, headers: response.headers });
    };
  });
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("connection baseline");
  await composer.press("Enter");
  await expect(page.getByText("已收到：connection baseline")).toBeVisible();

  const subscriptions: URL[] = [];
  let releaseReconnect!: () => void;
  const reconnectAllowed = new Promise<void>((resolve) => { releaseReconnect = resolve; });
  await page.route("**/api/conversations/*/stream?**", async (route) => {
    subscriptions.push(new URL(route.request().url()));
    await reconnectAllowed;
    await route.continue().catch(() => {});
  });
  await composer.fill("slow reconnect");
  await composer.press("Enter");
  const transcript = page.getByRole("region", { name: "会话消息" });
  await expect(transcript.getByText("前缀。", { exact: true })).toBeVisible();
  await page.clock.fastForward(35_000);
  const reconnecting = page.getByText("连接中断，正在重连…");
  await expect(reconnecting).toHaveAttribute("aria-live", "polite");
  await context.setOffline(true);
  const offline = page.getByText("网络已断开，恢复后自动续传");
  await expect(offline).toHaveAttribute("aria-live", "polite");
  const pausedCount = subscriptions.length;
  await page.clock.fastForward(120_000);
  expect(subscriptions).toHaveLength(pausedCount);
  await context.setOffline(false);
  releaseReconnect();

  const reply = transcript.locator('.chat-message[data-role="assistant"]').filter({ hasText: "已收到：slow reconnect" });
  await expect(reply).toHaveCount(1);
  await expect(reply.getByText(/^前缀。\s*已收到：slow reconnect$/)).toBeVisible();
  await expect(transcript.getByText("slow reconnect", { exact: true })).toHaveCount(1);
  await expect(offline).toHaveCount(0);
  await expect(reconnecting).toHaveCount(0);
  const lastSubscription = subscriptions.at(-1)!;
  expect(Number(lastSubscription.searchParams.get("afterSeq"))).toBeGreaterThan(0);
  const id = page.url().split("/").at(-1);
  const snapshot = await (await page.request.get(`/api/conversations/${id}`)).json();
  expect(snapshot.lastRun.id).toBe(lastSubscription.searchParams.get("runId"));
  expect(snapshot.messages).toHaveLength(4);
});

test("recovers an exhausted subscription once when the page becomes visible and the network returns", async ({ page }) => {
  await page.clock.install();
  let available = false;
  let subscriptions = 0;
  await page.route("**/api/conversations/*/stream?**", async (route) => {
    subscriptions++;
    if (available) await route.continue();
    else await route.fulfill({ status: 503, json: { error: "Unavailable" } });
  });
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("mcp write recovered note");
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/c\//);
  await expect.poll(async () => {
    await page.clock.fastForward(15_000);
    return subscriptions;
  }, { intervals: [50, 100], timeout: 10_000 }).toBe(13);
  const transcript = page.getByRole("region", { name: "会话消息" });
  const manual = page.getByRole("button", { name: "恢复连接" });
  await expect(manual).toBeVisible();
  await expect(transcript.getByRole("alert")).toContainText("连接中断，无法自动续传。");
  expect(subscriptions).toBe(13);

  available = true;
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(manual).toBeVisible();
  expect(subscriptions).toBe(13);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("online"));
  });

  const approval = page.getByRole("region", { name: "MCP 工具审批" });
  await expect(approval).toHaveCount(1);
  await expect(approval).toContainText('"text": "recovered note"');
  await expect(manual).toHaveCount(0);
  await approval.getByRole("button", { name: "拒绝" }).click();
  await expect(transcript.getByText(/^MCP rejected:/)).toHaveCount(1);
  await expect(transcript.getByText("mcp write recovered note", { exact: true })).toHaveCount(1);
  await expect(page.getByRole("link", { name: "mcp write recovered note", exact: true })
    .getByRole("img", { name: "执行中" })).toHaveCount(0);
  expect(subscriptions).toBe(14);
});
