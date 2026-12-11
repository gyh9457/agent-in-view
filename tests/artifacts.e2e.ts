import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";

async function start(page: Page, text: string) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "输入消息" }).fill(text);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page).toHaveURL(/\/c\//);
  return page.url().split("/").at(-1)!;
}

async function snapshot(page: Page, id: string): Promise<ConversationSnapshot> {
  return (await page.request.get("/api/conversations/" + id)).json();
}

test("copies and downloads the displayed Markdown version and downloads edited code", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page, "create artifacts");
  const panel = page.getByRole("complementary", { name: "产物面板" });
  const title = panel.getByRole("textbox", { name: "产物标题" });
  const content = panel.getByRole("textbox", { name: "产物内容" });
  async function expectDownload(filename: string, text: string) {
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      panel.getByRole("button", { name: "下载产物" }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(filename);
    expect(await readFile(await download.path(), "utf8")).toBe(text);
  }

  await page.getByRole("button", { name: "计划 · v1", exact: true }).click();
  await title.fill("计划 v2");
  await content.fill("# 新版本");
  await panel.getByRole("button", { name: "保存新版本" }).click();
  await expect(panel.getByRole("combobox", { name: "版本", exact: true })).toHaveText(/v2/);
  await title.fill("草稿/计划.MD");
  await content.fill("# 未保存的计划");
  await panel.getByRole("button", { name: "复制产物" }).click();
  await expect(panel.getByRole("button", { name: "复制产物" })).toHaveText("已复制");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("# 未保存的计划");
  await expectDownload("草稿 计划.MD", "# 未保存的计划");

  await panel.getByRole("combobox", { name: "版本", exact: true }).click();
  await page.getByRole("option", { name: "v1", exact: true }).click();
  await expectDownload("计划.md", "# 原始计划");

  await page.getByRole("button", { name: "示例代码 · v1", exact: true }).click();
  await title.fill("Answer");
  await content.fill("const answer = 43;");
  await expectDownload("Answer.js", "const answer = 43;");
});

test("highlights and copies code artifacts and Markdown snippets", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page, "create artifacts");
  const preview = page.getByLabel("产物预览");
  const snippetCopy = preview.getByRole("button", { name: "复制代码" });

  await page.getByRole("button", { name: "示例代码 · v1", exact: true }).click();
  await expect(preview.locator('code[data-language="javascript"] .hljs-keyword')).toHaveText("const");
  await snippetCopy.click();
  await expect(snippetCopy).toHaveText("已复制");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("const answer = 42;");

  await page.getByRole("button", { name: "计划 · v1", exact: true }).click();
  await page.getByRole("textbox", { name: "产物内容" }).fill("# 计划\n\n" +
    "Inline `code`\n\n```python\nprint('example')\n```");
  await expect(preview.locator('code[data-language="python"] .hljs-built_in')).toHaveText("print");
  await expect(preview.locator("p > code")).toHaveText("code");
  await snippetCopy.click();
  await expect(snippetCopy).toHaveText("已复制");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("print('example')");
});

async function selectText(locator: Locator) {
  await locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
  });
}

test("quotes only preview selections and appends draft and historical Markdown to the focused composer", async ({ page }) => {
  await start(page, "create artifacts");
  await page.getByRole("button", { name: "计划 · v1", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "产物面板" });
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const title = panel.getByRole("textbox", { name: "产物标题" });
  const content = panel.getByRole("textbox", { name: "产物内容" });
  const version = panel.getByRole("combobox", { name: "版本", exact: true });
  const diff = panel.getByRole("button", { name: "行级对比" });
  const action = panel.getByRole("button", { name: "引用到对话" });
  const preview = panel.getByLabel("产物预览");

  await content.fill("# 已保存的第二版");
  await panel.getByRole("button", { name: "保存新版本" }).click();
  await expect(version).toHaveText(/v2/);
  await composer.fill("已有问题");
  await title.fill("新计划");
  await content.fill("# 需要确认的细节");
  await content.press("ControlOrMeta+a");
  await expect(action).toHaveCount(0);

  await selectText(preview.getByRole("heading", { name: "需要确认的细节" }));
  await action.click();
  const existingQuote = "已有问题\n\n引用产物「新计划」(v2 草稿)：\n> 需要确认的细节\n";
  await expect(composer).toHaveValue(existingQuote);
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd]))
    .toEqual([existingQuote.length, existingQuote.length]);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("");
  await expect(panel).toBeVisible();

  await diff.click();
  await selectText(panel.getByLabel("行级差异").locator("pre"));
  await expect(action).toHaveCount(0);
  await diff.click();
  await version.click();
  await page.getByRole("option", { name: "v1", exact: true }).click();
  await selectText(preview.getByRole("heading", { name: "原始计划" }));
  await action.click();
  await expect(composer).toHaveValue(existingQuote + "\n\n引用产物「计划」(v1)：\n> 原始计划\n");
});

test.describe("touch viewport", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("quotes code from the artifact drawer and returns focus to the composer", async ({ page }) => {
    await start(page, "create artifacts");
    const drawer = page.getByRole("dialog", { name: "产物面板" });
    await drawer.getByRole("combobox", { name: "选择产物" }).tap();
    await page.getByRole("option", { name: "示例代码" }).tap();
    await selectText(drawer.getByLabel("产物预览").locator("pre > code"));
    await drawer.getByRole("button", { name: "引用到对话" }).tap();
    await expect(drawer).toHaveCount(0);
    const composer = page.getByRole("textbox", { name: "输入消息" });
    const quote = "引用产物「示例代码」(v1)：\n```javascript\nconst answer = 42;\n```\n";
    await expect(composer).toHaveValue(quote);
    await expect(composer).toBeFocused();
    expect(await composer.evaluate((element: HTMLTextAreaElement) => element.selectionStart)).toBe(quote.length);
  });
});

test("opens multiple artifacts, preserves unsaved edits, and compares versions", async ({ page }) => {
  await start(page, "create artifacts");
  const panel = page.getByRole("complementary", { name: "产物面板" });
  await expect(panel).toBeVisible();
  await page.getByRole("button", { name: "计划 · v1", exact: true }).click();
  const content = panel.getByRole("textbox", { name: "产物内容" });
  await expect(content).toHaveValue("# 原始计划");
  await content.fill("# 浏览器改版");
  await panel.getByRole("button", { name: "收起产物面板" }).click();
  await expect(panel).toHaveCount(0);
  await page.getByRole("button", { name: "展开产物面板" }).click();
  await expect(content).toHaveValue("# 浏览器改版");
  await panel.getByRole("button", { name: "保存新版本" }).click();
  await panel.getByRole("button", { name: "行级对比" }).click();
  const diff = panel.getByRole("region", { name: "行级差异" });
  await expect(diff).toContainText("原始计划");
  await expect(diff).toContainText("浏览器改版");
  await page.getByRole("button", { name: "示例代码 · v1", exact: true }).click();
  await expect(content).toHaveValue("const answer = 42;");
});

test("restores publish review, refreshes a conflict, and links library search to its source", async ({ page }) => {
  const id = await start(page, "publish plan");
  await expect(page.getByRole("heading", { name: "发布审批 · v1" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "确认发布" })).toBeEnabled();
  await page.getByRole("textbox", { name: "输入消息" }).fill("继续讨论");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("已收到：继续讨论")).toBeVisible();
  const old = await snapshot(page, id);
  const artifact = old.artifacts[0];
  const api = "/api/conversations/" + id;
  const edit = await page.request.patch(api + "/artifacts/" + artifact.id, {
    data: { expectedVersion: 1, title: "计划", content: "跨会话检索关键词" },
  });
  expect(edit.status()).toBe(200);
  await page.getByRole("button", { name: "确认发布" }).click();
  await expect(page.getByRole("region", { name: "产物发布审批" }).getByRole("alert")).toContainText("请核验最新版本");
  await expect(page.getByRole("heading", { name: "发布审批 · v2" })).toBeVisible();
  await page.getByRole("button", { name: "确认发布" }).click();
  await expect(page.getByRole("complementary", { name: "产物面板" }).getByText(/已批准/)).toBeVisible();
  const approved = await snapshot(page, id);
  const retry = {
    data: { decision: "approve", version: 2, contentHash: approved.artifacts[0].contentHash, idempotencyKey: "weak-network-retry" },
  };
  const second = await page.request.post(api + "/approvals/" + approved.approvals[0].id, retry);
  expect(second.status()).toBe(200);
  await page.getByRole("link", { name: "资料库" }).click();
  await page.getByRole("textbox", { name: "检索资料库" }).fill("跨会话检索关键词");
  await expect(page.getByRole("heading", { name: "计划", exact: true })).toHaveCount(1);
  await page.getByRole("link", { name: "返回来源会话" }).click();
  await expect(page).toHaveURL("/c/" + id);
  await start(page, "search library 跨会话检索关键词");
  await expect(page.getByRole("link", { name: "计划", exact: true })).toHaveAttribute("href", /\/library\?item=/);
});

test("keeps inline approval actionable across refresh and resumes the same run", async ({ page }) => {
  const source = await start(page, "publish plan");
  await expect(page.getByRole("button", { name: "确认发布" })).toBeEnabled();
  await page.getByRole("button", { name: "确认发布" }).click();
  await expect(page.getByRole("complementary", { name: "产物面板" }).getByText(/已批准/)).toBeVisible();
  const items = await (await page.request.get("/api/library")).json();
  const item = items.find((entry: { sourceConversationId: string }) => entry.sourceConversationId === source);
  const id = await start(page, "delete item " + item.id);
  const approval = page.getByRole("region", { name: "删除资料库条目审批" });
  await expect(approval).toContainText(item.id);
  const paused = await snapshot(page, id);
  expect(paused.activeRun?.status).toBe("awaiting_approval");
  await page.reload();
  await expect(approval.getByRole("button", { name: "拒绝" })).toBeVisible();
  await approval.getByRole("button", { name: "拒绝" }).click();
  await expect(page.getByText("删除决断：rejected")).toBeVisible();
  expect((await snapshot(page, id)).lastRun?.id).toBe(paused.activeRun?.id);
  expect((await (await page.request.get("/api/library")).json()).some((entry: { id: string }) => entry.id === item.id)).toBe(true);
  await page.reload();
  await expect(approval.getByText(/已拒绝/)).toBeVisible();
});

test("retains an artifact after failure and retries in place with a new run", async ({ page }) => {
  const id = await start(page, "fail after artifact");
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "updateArtifact 失败" })).toBeVisible();
  const failed = await snapshot(page, id);
  expect(failed.artifacts).toHaveLength(1);
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(page.getByText("已从已有产物继续")).toBeVisible();
  const recovered = await snapshot(page, id);
  expect(recovered.lastRun?.id).not.toBe(failed.lastRun?.id);
  expect(recovered.artifacts).toHaveLength(1);
});

test("uses a drawer for artifacts on a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await start(page, "create artifacts");
  const drawer = page.getByRole("dialog", { name: "产物面板" });
  await expect(drawer).toBeVisible();
  await drawer.getByRole("button", { name: "收起产物面板" }).click();
  await expect(drawer).toHaveCount(0);
  await page.getByRole("button", { name: "展开会话侧边栏" }).click();
  await expect(page.getByRole("complementary", { name: "会话侧边栏" })).toBeVisible();
});

test("opens a historical artifact card in a branch and saves an independent version", async ({ page }) => {
  const id = await start(page, "create artifacts");
  const card = page.getByRole("button", { name: "计划 · v1", exact: true });
  await expect(card).toBeVisible();
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const original = (await snapshot(page, id)).artifacts.find(({ title }) => title === "计划")!;
  await composer.fill("update artifact " + original.id);
  await composer.press("Enter");
  await expect(page.getByText("已保存为 v2")).toBeVisible();
  await composer.fill("Artifact branch point");
  await composer.press("Enter");
  await expect(page.getByText("已收到：Artifact branch point")).toBeVisible();

  await page.locator('article[data-role="user"]').filter({ hasText: "Artifact branch point" })
    .getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("textbox", { name: "编辑消息" }).fill("Explore an artifact copy");
  await page.getByRole("button", { name: "发送为新分支" }).click();
  await expect(page.getByRole("heading", { name: "Explore an artifact copy" })).toBeVisible();
  const panel = page.getByRole("complementary", { name: "产物面板" });
  await expect(panel).toBeVisible();
  const historicalReply = page.locator('article[data-role="assistant"]').filter({ hasText: "已保存为 v2" });
  const versionNote = "历史回复沿用来源会话的版本描述";
  await expect(historicalReply.getByText(versionNote)).toBeVisible();
  await historicalReply.getByRole("button", { name: "更新计划 · 分支 v1", exact: true }).click();
  const content = panel.getByRole("textbox", { name: "产物内容" });
  await expect(content).toHaveValue("# Agent 更新");
  await content.fill("# 分支计划");
  await panel.getByRole("button", { name: "保存新版本" }).click();
  await expect.poll(async () => (await snapshot(page, page.url().split("/").at(-1)!))
    .artifacts.find(({ title }) => title === "更新计划")?.version).toBe(2);

  await page.reload();
  await expect(historicalReply.getByText(versionNote)).toBeVisible();
  await page.goto("/c/" + id);
  await expect(historicalReply.getByText(versionNote)).toHaveCount(0);
  await historicalReply.getByRole("button", { name: "更新计划 · v2", exact: true }).click();
  await expect(content).toHaveValue("# Agent 更新");
  expect((await snapshot(page, id)).artifacts.find(({ id }) => id === original.id)?.version).toBe(2);
});

test("replays an in-progress tool call without duplicating its card or opening text", async ({ page }) => {
  const id = await start(page, "slow artifact input");
  const opening = page.getByText("正在准备产物。", { exact: true });
  await expect(opening).toBeVisible();
  await expect(page.getByRole("button", { name: "createArtifact 生成参数中" })).toBeVisible();
  expect((await snapshot(page, id)).activeRun?.status).toBe("running");

  await page.reload();
  await expect(page.getByText(/已收到：slow artifact input/)).toBeVisible({ timeout: 10_000 });
  await expect(opening).toHaveCount(1);
  await expect(page.getByRole("button", { name: "createArtifact 成功" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "createArtifact 生成参数中" })).toHaveCount(0);
  expect((await snapshot(page, id)).artifacts).toHaveLength(1);
});
