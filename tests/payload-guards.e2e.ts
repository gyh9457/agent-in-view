import { readFile } from "node:fs/promises";
import { expect, test, type Locator, type Page } from "@playwright/test";

async function send(page: Page, message: string) {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill(message);
  await composer.press("Enter");
}

async function expectStreamingInput(trigger: Locator, partial: string) {
  const card = trigger.locator("xpath=ancestor::div[contains(@class, 'tool-card')][1]");
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await expect(card.getByLabel("入参", { exact: true })).toHaveCount(0);
  await trigger.click();
  await expect(card.getByText("等待参数流…")).toBeVisible();
  await expect(card.getByLabel("入参", { exact: true })).toContainText(partial);
  await expect(trigger).toHaveText(/生成参数中/);
}

async function expectChunk(preview: Locator, size: number, total: number) {
  await expect.poll(async () => (await preview.locator("pre").textContent())?.length).toBe(size);
  await expect(preview.getByText(`已显示 ${size} / ${total} 字符`, { exact: true })).toBeVisible();
}

async function expectFullCopy(page: Page, preview: Locator, text: string) {
  await preview.getByRole("button", { name: "复制完整内容" }).click();
  await expect(preview.getByRole("status")).toHaveText("已复制");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
}

test("streams built-in tool parameters and expands large JSON in 20,000-character steps", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await send(page, "large artifact input");
  await expectStreamingInput(page.getByRole("button", { name: "createArtifact 生成参数中" }), '"title": "慢速计划"');

  const input = page.getByLabel("入参", { exact: true });
  const full = JSON.stringify({ title: "慢速计划", kind: "markdown", content: "x".repeat(41_000) + "preview-end" }, null, 2);
  await expectChunk(input, 20_000, full.length);
  await expectFullCopy(page, input, full);
  await input.getByRole("button", { name: "展开更多" }).click();
  await expectChunk(input, 40_000, full.length);
  await input.getByRole("button", { name: "展开更多" }).click();
  expect(await input.locator("pre").textContent()).toBe(full);
  await expect(input.getByRole("button", { name: "展开更多" })).toHaveCount(0);
  await expect(input.getByRole("button", { name: "复制完整内容" })).toBeVisible();
});

test("streams MCP tool parameters and chunks the structured result when opened", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await send(page, "mcp streaming payload");
  await expectStreamingInput(page.getByRole("button", { name: /lookup_doc.*生成参数中/ }), '"query": "preview-start"');
  await expect(page.getByRole("button", { name: /lookup_doc.*成功/ })).toBeVisible();

  const query = "preview-start" + "\n".repeat(10_500) + "preview-end";
  const fullInput = JSON.stringify({ query }, null, 2);
  const input = page.getByLabel("入参", { exact: true });
  await expectChunk(input, 20_000, fullInput.length);
  await expectFullCopy(page, input, fullInput);

  const result = page.getByLabel("结构化结果", { exact: true });
  await expect(result.locator("pre")).toHaveCount(0);
  await result.getByText("结构化结果", { exact: true }).click();
  const fullResult = JSON.stringify({
    serverId: "fixture", serverName: "测试文档服务", toolName: "lookup_doc",
    text: "Fixture document: " + query, truncated: false, status: "ok",
  }, null, 2);
  await expectChunk(result, 20_000, fullResult.length);
  await expectFullCopy(page, result, fullResult);
  await result.getByRole("button", { name: "展开更多" }).click();
  expect(await result.locator("pre").textContent()).toBe(fullResult);
  await expect(result.getByRole("button", { name: "展开更多" })).toHaveCount(0);
});

test("shows a stopped MCP run when cancelled while its parameters are streaming", async ({ page }) => {
  await send(page, "mcp streaming payload");
  await expect(page.getByRole("button", { name: /lookup_doc.*生成参数中/ })).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByRole("button", { name: /lookup_doc.*已停止/ })).toBeVisible();
});

test("chunks and copies indented MCP approval parameters with the tool card collapsed", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await send(page, "mcp write structured note");

  const trigger = page.getByRole("button", { name: /write_note.*待审批/ });
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  const approval = page.getByRole("region", { name: "MCP 工具审批" });
  const preview = approval.getByRole("group", { name: "工具参数" });
  const full = JSON.stringify({ text: "structured note", values: Array<number>(4_500).fill(0) }, null, 2);
  await expectChunk(preview, 20_000, full.length);
  await expectFullCopy(page, preview, full);
  await preview.getByRole("button", { name: "展开更多" }).click();
  expect(await preview.locator("pre").textContent()).toBe(full);
  await expect(preview.getByRole("button", { name: "展开更多" })).toHaveCount(0);
  await expect(approval.getByRole("button", { name: "批准执行" })).toBeVisible();
});

for (const { name, text, firstSize } of [
  { name: "many-lines.txt", text: "line\n".repeat(23_000) + "end", firstSize: 2_499 },
  { name: "long-line.txt", text: "x".repeat(1024 * 1024 - 3) + "end", firstSize: 50_000 },
]) {
  test(`chunks the ${name} attachment and copies and downloads the full text`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/");
    await page.getByLabel("选择附件").setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
    await page.getByRole("button", { name: "预览 " + name }).click();
    const preview = page.getByRole("dialog", { name });
    const more = preview.getByRole("button", { name: "加载更多" });
    await expectChunk(preview, firstSize, text.length);
    await preview.getByRole("button", { name: "复制全文" }).click();
    await expect(preview.getByRole("status")).toHaveText("已复制");
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);

    await more.click();
    await expectChunk(preview, firstSize + 50_000, text.length);
    await more.click();
    await expectChunk(preview, firstSize + 100_000, text.length);
    if (firstSize + 150_000 >= text.length) {
      await more.click();
      expect(await preview.locator("pre code").textContent()).toBe(text);
      await expect(more).toHaveCount(0);
    }

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      preview.getByRole("link", { name: "下载" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(name);
    expect(await readFile(await download.path(), "utf8")).toBe(text);
  });
}
