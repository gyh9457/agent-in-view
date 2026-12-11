import { expect, test } from "@playwright/test";

test("creates, renames and switches across conversations while a run continues", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("slow first answer");
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/c\//);
  const first = page.url();
  await expect(page.getByRole("img", { name: "执行中" })).toBeVisible();
  await expect(page.getByRole("link", { name: "slow first answer" })).toHaveAccessibleDescription("执行中");
  await page.getByRole("link", { name: "新会话" }).click();
  await expect(page).toHaveURL(/\/$/);
  await composer.fill("slow second answer");
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/c\//);
  expect(page.url()).not.toBe(first);
  await page.getByRole("link", { name: "slow first answer" }).click();
  await expect(page).toHaveURL(first);
  await expect(page.getByText(/已收到：slow first answer/)).toBeVisible();
  await page.getByRole("button", { name: "重命名 slow first answer" }).click();
  await page.getByRole("textbox", { name: "会话标题" }).fill("工作计划");
  await page.getByRole("button", { name: "保存标题" }).click();
  await expect(page.getByRole("heading", { name: "工作计划" })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/已收到：slow first answer/)).toBeVisible();
  await page.getByRole("button", { name: "删除 工作计划" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole("link", { name: "工作计划" })).toHaveCount(0);
});

test("reconnects a dropped SSE subscription from its cursor and does not resend the message", async ({ page }) => {
  await page.addInitScript(() => {
    const fetchNormally = window.fetch.bind(window);
    let interrupted = false;
    window.fetch = async (input, init) => {
      const response = await fetchNormally(input, init);
      const url = typeof input === "string" ? input : input.toString();
      if (interrupted || !url.includes("/stream?") || !response.body) return response;
      interrupted = true;
      const reader = response.body.getReader();
      const { value } = await reader.read();
      return new Response(new ReadableStream({
        start(controller) { if (value) controller.enqueue(value); },
        pull(controller) {
          void reader.cancel();
          controller.error(new TypeError("Test network interruption"));
        },
      }), { status: response.status, headers: response.headers });
    };
  });
  await page.goto("/");
  const subscriptions: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith("/stream")) subscriptions.push(url);
  });
  await page.getByRole("textbox", { name: "输入消息" }).fill("slow reconnect");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page).toHaveURL(/\/c\//);
  await expect.poll(() => subscriptions.length).toBeGreaterThanOrEqual(2);
  const [firstStream, resumedStream] = subscriptions;
  const runId = firstStream.searchParams.get("runId");
  expect(resumedStream.searchParams.get("runId")).toBe(runId);
  expect(Number(resumedStream.searchParams.get("afterSeq"))).toBeGreaterThanOrEqual(Number(firstStream.searchParams.get("afterSeq")));
  await expect(page.getByText(/已收到：slow reconnect/)).toBeVisible();
  const id = page.url().split("/").at(-1);
  const recovered = await (await page.request.get("/api/conversations/" + id)).json();
  expect(recovered.lastRun.id).toBe(runId);
  expect(recovered.messages.filter((message: { role: string }) => message.role === "user")).toHaveLength(1);
});

test("IME Enter preserves composition and Stop keeps the streamed prefix", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("slow 正在输入中文");
  await composer.dispatchEvent("compositionstart", { data: "中文" });
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/$/);
  await composer.dispatchEvent("compositionend", { data: "中文" });
  await composer.press("Enter");
  await expect(page.getByText(/前缀。/)).toBeVisible();
  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/前缀。/)).toBeVisible();
  await expect(page.getByText(/已收到：/)).toHaveCount(0);
  const id = page.url().split("/").at(-1);
  const recovered = await (await page.request.get("/api/conversations/" + id)).json();
  expect(recovered.lastRun.status).toBe("stopped");
});

test("leaves an upward-scrolled transcript in place while a reply streams", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("long transcript");
  await composer.press("Enter");
  await expect(page.getByText("第 80 段")).toBeVisible();
  await composer.fill("slow scroll");
  await composer.press("Enter");
  await expect(page.getByText("前缀。")).toBeVisible();
  const transcript = page.getByRole("region", { name: "会话消息" });
  await transcript.evaluate((element) => { element.scrollTop = 0; });
  const bottom = page.getByRole("button", { name: "回到底部" });
  await expect(bottom).toBeVisible();
  await expect(page.getByText(/已收到：slow scroll/)).toBeAttached();
  expect(await transcript.evaluate((element) => element.scrollTop)).toBeLessThan(32);
  await bottom.click();
  await expect(bottom).toHaveCount(0);
});

test("renders message code blocks with highlighting, safe external links and 404 fallback", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("请看 [官方文档](https://example.com/docs)\n\n```ts\nconst answer = 42;\n```");
  await composer.press("Enter");
  await expect(page).toHaveURL(/\/c\//);

  const transcript = page.getByRole("region", { name: "会话消息" });
  const link = transcript.getByRole("link", { name: "官方文档" }).first();
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(link).toHaveAttribute("rel", "noopener noreferrer");

  const codeBlock = transcript.locator(".chat-message .artifact-code-block").first();
  await expect(codeBlock).toBeVisible();
  await expect(codeBlock.getByRole("button", { name: "复制代码" })).toBeVisible();
  await expect(codeBlock.locator(".hljs-keyword").first()).toHaveText("const");

  await page.goto("/does-not-exist");
  await expect(page.getByRole("heading", { name: "页面不存在" })).toBeVisible();
  await expect(page.getByRole("link", { name: "返回首页" })).toBeVisible();
});
