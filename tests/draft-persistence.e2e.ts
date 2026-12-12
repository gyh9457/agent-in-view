import { expect, test, type Page } from "@playwright/test";
import { draftStorageKey } from "@/components/conversations/draft-storage";
import type { ConversationSnapshot } from "@/lib/conversations/contracts";

async function startArtifactConversation(page: Page) {
  await page.goto("/");
  await page.getByRole("textbox", { name: "输入消息" }).fill("create artifacts");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page).toHaveURL(/\/c\//);
  await page.getByRole("button", { name: "计划 · v1", exact: true }).click();
  const id = page.url().split("/").at(-1)!;
  const response = await page.request.get("/api/conversations/" + id);
  expect(response.ok()).toBe(true);
  const snapshot: ConversationSnapshot = await response.json();
  const artifact = snapshot.artifacts.find(({ title }) => title === "计划")!;
  return { id, artifact };
}

test("restores composer text, ready attachments, and artifact edits on reload and forgets a deleted conversation", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && /hydrat/i.test(message.text())) errors.push(message.text());
  });

  const { id } = await startArtifactConversation(page);
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const title = page.getByRole("textbox", { name: "产物标题" });
  const content = page.getByRole("textbox", { name: "产物内容" });
  const ready = page.getByRole("list", { name: "待发送附件" }).getByText("已就绪", { exact: true });
  await composer.fill("Existing conversation input");
  await page.getByLabel("选择附件").setInputFiles({
    name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Unsaved attachment"),
  });
  await expect(ready).toBeVisible();
  await title.fill("Local artifact title");
  await content.fill("# Local artifact content");

  await page.getByRole("link", { name: "新会话" }).click();
  await expect(page).toHaveURL("/");
  await expect(composer).toBeEmpty();
  await composer.fill("New conversation input");
  await page.reload();
  await expect(composer).toHaveValue("New conversation input");
  await expect(ready).toHaveCount(0);

  const conversation = page.getByRole("link", { name: "create artifacts", exact: true })
    .and(page.locator(`a[href="/c/${id}"]`));
  await conversation.click();
  await expect(page).toHaveURL("/c/" + id);
  await page.reload();
  await expect(composer).toHaveValue("Existing conversation input");
  await expect(ready).toBeVisible();
  await expect(page.getByRole("button", { name: "预览 notes.txt" })).toBeVisible();
  await page.getByRole("button", { name: "计划 · v1", exact: true }).click();
  await expect(title).toHaveValue("Local artifact title");
  await expect(content).toHaveValue("# Local artifact content");
  expect(errors).toEqual([]);

  await page.getByRole("link", { name: "新会话" }).click();
  await expect(page).toHaveURL("/");
  await page.reload();
  await expect(composer).toHaveValue("New conversation input");
  // Delete from the home page after reloading so the conversation snapshot is outside the query cache.
  await page.locator(".conversation-row").filter({ has: conversation })
    .getByRole("button", { name: "删除 create artifacts", exact: true }).click();
  const deletion = page.getByRole("dialog", { name: "删除会话" });
  await deletion.getByRole("button", { name: "确认删除", exact: true }).click();
  await expect(deletion).toHaveCount(0);
  await expect(conversation).toHaveCount(0);
  await page.reload();
  await expect(composer).toHaveValue("New conversation input");
  const entries = await page.evaluate((storageKey) =>
    JSON.parse(localStorage.getItem(storageKey)!).entries as { key: string }[], draftStorageKey);
  expect(entries.map(({ key }) => key)).toEqual(["__new__"]);
});

test("recovers stale artifact edits by discarding or explicitly overwriting the latest version", async ({ page }) => {
  const { id, artifact } = await startArtifactConversation(page);
  const path = "/api/conversations/" + id + "/artifacts/" + artifact.id;
  const title = page.getByRole("textbox", { name: "产物标题" });
  const content = page.getByRole("textbox", { name: "产物内容" });
  const discard = page.getByRole("button", { name: "放弃本地编辑（加载最新版）" });
  const overwrite = page.getByRole("button", { name: "以当前内容覆盖保存为新版" });
  async function updateServer(expectedVersion: number) {
    const response = await page.request.patch(path, {
      data: { title: "Server artifact " + (expectedVersion + 1), content: "Server content", expectedVersion },
    });
    expect(response.ok()).toBe(true);
  }
  async function reopen() {
    await page.reload();
    await page.getByRole("button", { name: "计划 · v1", exact: true }).click();
  }

  await title.fill("Abandoned local title");
  await content.fill("Abandoned local content");
  await updateServer(1);
  await reopen();
  await expect(page.getByRole("alert").filter({ hasText: "本地编辑基于 v1，最新保存版本为 v2。" })).toBeVisible();
  await expect(title).toHaveValue("Abandoned local title");
  await expect(content).toHaveValue("Abandoned local content");
  await expect(page.getByRole("button", { name: "保存新版本" })).toBeDisabled();
  await discard.click();
  await expect(title).toHaveValue("Server artifact 2");
  await expect(content).toHaveValue("Server content");
  await reopen();
  await expect(title).toHaveValue("Server artifact 2");
  await expect(discard).toHaveCount(0);

  await title.fill("Recovered local title");
  await content.fill("Recovered local content");
  await updateServer(2);
  await reopen();
  await expect(page.getByRole("alert").filter({ hasText: "本地编辑基于 v2，最新保存版本为 v3。" })).toBeVisible();
  await expect(title).toHaveValue("Recovered local title");
  await expect(content).toHaveValue("Recovered local content");
  await updateServer(3);
  await overwrite.click();
  await expect(page.getByRole("alert").filter({ hasText: "本地编辑基于 v2，最新保存版本为 v4。" })).toBeVisible();
  await expect(content).toHaveValue("Recovered local content");
  await overwrite.click();
  await expect(overwrite).toHaveCount(0);
  expect(await (await page.request.get(path)).json()).toMatchObject({
    currentVersion: 5,
    versions: expect.arrayContaining([expect.objectContaining({
      version: 5, title: "Recovered local title", content: "Recovered local content",
    })]),
  });
  await reopen();
  await expect(title).toHaveValue("Recovered local title");
  await expect(overwrite).toHaveCount(0);
  await expect(page.getByRole("button", { name: "保存新版本" })).toBeDisabled();
});
