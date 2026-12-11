import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";

test("filters the sidebar to flat matching branches and restores the tree when cleared", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const sidebar = page.getByRole("complementary", { name: "会话侧边栏" });
  const search = sidebar.getByRole("searchbox", { name: "搜索会话" });
  const parent = sidebar.getByRole("link", { name: "Search tree root", exact: true });
  await composer.fill("Search tree root");
  await composer.press("Enter");
  await expect(page.getByText("已收到：Search tree root")).toBeVisible();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await page.getByRole("textbox", { name: "编辑消息" }).fill("Search tree branch");
  await page.getByRole("button", { name: "发送为新分支" }).click();
  await expect(page.getByText("已收到：Search tree branch")).toBeVisible();
  await composer.fill("A unique sidebar snippet");
  await composer.press("Enter");
  await expect(page.getByText("已收到：A unique sidebar snippet")).toBeVisible();
  const child = sidebar.getByRole("link", { name: "Search tree branch", exact: true });
  await expect(child).toBeVisible();
  const parentX = (await parent.boundingBox())!.x;
  expect((await child.boundingBox())!.x).toBeGreaterThan(parentX);

  await search.fill("SEARCH TREE");
  await expect(child.getByRole("img", { name: "分支会话" })).toBeVisible();
  await expect(child).toHaveAccessibleDescription(/分支会话/);
  await expect.poll(async () => (await child.boundingBox())?.x).toBe(parentX);
  await search.fill("unique sidebar snippet");
  await expect(child.getByText("A unique sidebar snippet")).toBeVisible();
  await expect(parent).toHaveCount(0);
  await search.fill("no-match-xyz-4122");
  await expect(sidebar.getByText("没有匹配的会话")).toBeVisible();
  await sidebar.getByRole("button", { name: "清除会话搜索" }).click();
  await expect(search).toHaveValue("");
  await expect(parent).toBeVisible();
  await expect(child.getByRole("img", { name: "分支会话" })).toHaveCount(0);
  expect((await child.boundingBox())!.x).toBeGreaterThan(parentX);
});

test("downloads conversation Markdown from the heading without leaving the workbench", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("中文导出会话");
  await composer.press("Enter");
  await expect(page.getByText("已收到：中文导出会话")).toBeVisible();
  const url = page.url();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出 Markdown" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("中文导出会话.md");
  const markdown = await readFile(await file.path(), "utf8");
  expect(markdown).toMatch(/^# 中文导出会话\n/);
  expect(markdown).toContain("## 用户\n\n中文导出会话");
  expect(markdown).toContain("## 助手\n\n已收到：中文导出会话");
  await expect(page).toHaveURL(url);
});
