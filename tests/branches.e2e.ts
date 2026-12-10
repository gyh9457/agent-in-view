import { expect, test } from "@playwright/test";

test("edits a saved user message and recovers the new branch after refresh", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("Branch context");
  await composer.press("Enter");
  await expect(page.getByText("已收到：Branch context")).toBeVisible();
  const original = page.url();
  await composer.fill("Original question");
  await composer.press("Enter");
  await expect(page.getByText("已收到：Original question")).toBeVisible();

  const edit = page.locator('article[data-role="user"]').filter({ hasText: "Original question" })
    .getByRole("button", { name: "编辑", exact: true });
  await edit.click();
  await page.getByRole("textbox", { name: "编辑消息" }).fill("  ");
  const submit = page.getByRole("button", { name: "发送为新分支" });
  await expect(submit).toBeDisabled();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page).toHaveURL(original);
  await expect(submit).toHaveCount(0);

  await edit.click();
  await page.getByRole("textbox", { name: "编辑消息" }).fill("slow edited direction");
  await submit.click();
  await expect(page.getByRole("heading", { name: "slow edited direction" })).toBeVisible();
  expect(page.url()).not.toBe(original);
  await expect(page.getByText("前缀。")).toBeVisible();
  await page.reload();
  await expect(page.getByText(/已收到：slow edited direction/)).toBeVisible();
  await expect(page.getByText("已收到：Branch context")).toBeVisible();
  await expect(page.getByText("已收到：Original question")).toHaveCount(0);
  await page.goto(original);
  await expect(page.getByText("已收到：Original question")).toBeVisible();
});

test("regenerates only saved assistant replies, including a stopped reply", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("slow assistant branch");
  await composer.press("Enter");
  const originalReply = page.locator('article[data-role="assistant"]');
  const regenerate = page.getByRole("button", { name: "重新生成", exact: true });
  await expect(originalReply).toContainText("前缀。");
  await expect(regenerate).toHaveCount(0);
  const original = page.url();
  await page.getByRole("button", { name: "停止" }).click();
  await expect(page.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await regenerate.click();
  await expect(page).not.toHaveURL(original);
  await expect(originalReply).toContainText("已收到：slow assistant branch");
  await expect(originalReply).toHaveCount(1);
  await page.goto(original);
  await expect(originalReply).toContainText("前缀。");
  await expect(page.getByText(/已收到：slow assistant branch/)).toHaveCount(0);
});

test("navigates both directions in a branch tree and promotes children when a parent is deleted", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const sidebar = page.getByRole("complementary", { name: "会话侧边栏" });
  const titles = ["Navigation root", "Branch one", "Branch two", "Branch three", "Branch four"];
  const row = (index: number) => sidebar.getByRole("link", { name: titles[index], exact: true });
  await composer.fill(titles[0]);
  await composer.press("Enter");
  await expect(page.getByText("已收到：" + titles[0])).toBeVisible();
  const root = page.url();
  for (const title of titles.slice(1)) {
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await page.getByRole("textbox", { name: "编辑消息" }).fill(title);
    await page.getByRole("button", { name: "发送为新分支" }).click();
    await expect(page.getByText("已收到：" + title)).toBeVisible();
  }
  const positions = await Promise.all(titles.map(async (_, index) => {
    await expect(row(index)).toBeVisible();
    return (await row(index).boundingBox())!;
  }));
  expect(positions.map(({ y }) => y)).toEqual(positions.map(({ y }) => y).sort((a, b) => a - b));
  expect(positions[1].x).toBeGreaterThan(positions[0].x);
  expect(positions[2].x).toBeGreaterThan(positions[1].x);
  expect(positions[3].x).toBeGreaterThan(positions[2].x);
  expect(positions[4].x).toBe(positions[3].x);

  await page.getByRole("link", { name: "分支自 Branch three" }).click();
  await expect(page.getByRole("heading", { name: "Branch three", exact: true })).toBeVisible();
  await row(1).click();
  await expect(page.getByRole("heading", { name: "Branch one", exact: true })).toBeVisible();
  const firstBranch = page.url();
  await page.getByRole("link", { name: "分支自 Navigation root" }).click();
  await expect(page).toHaveURL(root);
  const sourceMessage = page.locator('article[data-role="user"]').filter({ hasText: "Navigation root" });
  await sourceMessage.getByText("1 个分支", { exact: true }).click();
  await sourceMessage.getByRole("link", { name: "Branch one", exact: true }).click();
  await expect(page).toHaveURL(firstBranch);

  await page.getByRole("button", { name: "删除 Navigation root" }).click();
  await page.getByRole("button", { name: "确认删除" }).click();
  await expect(row(0)).toHaveCount(0);
  await expect(page.getByRole("link", { name: "分支自 Navigation root" })).toHaveCount(0);
  await expect.poll(async () => (await row(1).boundingBox())?.x).toBe(positions[0].x);
  await expect(page.getByText("已收到：Branch one")).toBeVisible();
});

test("regenerates a historical assistant reply while the parent continues a later turn", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("Historical context");
  await composer.press("Enter");
  await expect(page.getByText("已收到：Historical context")).toBeVisible();
  await composer.fill("Historical reply");
  await composer.press("Enter");
  await expect(page.getByText("已收到：Historical reply")).toBeVisible();
  const original = page.url();
  await composer.fill("slow later turn");
  await composer.press("Enter");
  const later = page.locator('article[data-role="user"]').filter({ hasText: "slow later turn" });
  await expect(later.getByRole("button", { name: "编辑", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "停止", exact: true })).toBeVisible();

  await page.locator('article[data-role="assistant"]').filter({ hasText: "已收到：Historical reply" })
    .getByRole("button", { name: "重新生成", exact: true }).click();
  await expect(page).not.toHaveURL(original);
  await expect(page.getByText("已收到：Historical context")).toBeVisible();
  await expect(page.getByText("已收到：Historical reply")).toBeVisible();
  await expect(later).toHaveCount(0);
  await page.goto(original);
  await expect(page.getByText(/已收到：slow later turn/)).toBeVisible();
});
