import { expect, test } from "@playwright/test";

test("opens the read-only MCP catalog with the keyboard and refreshes connections", async ({ page }) => {
  await page.goto("/");
  const trigger = page.getByRole("button", { name: /MCP 工具/ });
  await expect(trigger).toContainText("2");
  await trigger.focus();
  await trigger.press("Enter");
  const dialog = page.getByRole("dialog", { name: "MCP 服务" });
  const fixture = dialog.getByRole("region", { name: "测试文档服务" });
  await expect(fixture).toContainText("fixture");
  await expect(fixture).toContainText("已连接");
  await expect(fixture).toContainText("默认需审批");
  await expect(fixture.getByRole("listitem").filter({ hasText: "lookup_doc" })).toContainText("免审批");
  await expect(fixture.getByRole("listitem").filter({ hasText: "write_note" })).toContainText("需审批");
  await expect(fixture).toContainText("Look up a fixture document.");
  await expect(dialog.getByRole("region", { name: "测试停用服务" })).toContainText("已禁用");
  const refreshed = page.waitForResponse((response) => response.url().endsWith("/api/mcp/servers/refresh") && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "刷新连接" }).click();
  expect((await refreshed).ok()).toBe(true);
  await expect(fixture).toContainText("已连接");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("shows the MCP empty state and surfaces a configuration error without disabling chat", async ({ page }) => {
  let invalid = false;
  await page.route("**/api/mcp/servers", (route) => invalid
    ? route.fulfill({ status: 503, json: { error: "MCP_SERVERS 配置无效，请检查服务端 MCP 服务目录。" } })
    : route.fulfill({ json: { servers: [] } }));
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "MCP 工具" });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "MCP 服务" });
  await expect(dialog.getByText(/当前没有 MCP 服务.*MCP_SERVERS/)).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Escape");
  invalid = true;
  await trigger.click();
  await expect(dialog.getByRole("alert")).toContainText("MCP_SERVERS 配置无效");
  await page.keyboard.press("Escape");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("chat with an unavailable MCP catalog");
  await composer.press("Enter");
  await expect(page.getByText("已收到：chat with an unavailable MCP catalog")).toBeVisible();
});

test("restores pending MCP approval after refresh, then persists approve and reject decisions", async ({ page }) => {
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const approval = page.getByRole("region", { name: "MCP 工具审批" });
  await page.goto("/");
  await composer.fill("mcp write accepted note");
  await composer.press("Enter");
  await expect(approval).toContainText("执行 MCP 工具：测试文档服务 / write_note");
  await expect(approval).toContainText('"text": "accepted note"');
  await page.reload();
  const decisionKeys: string[] = [];
  await page.route("**/api/conversations/*/approvals/*", async (route) => {
    decisionKeys.push(route.request().postDataJSON().idempotencyKey);
    if (decisionKeys.length === 1) await route.abort("failed");
    else await route.continue();
  });
  const approve = approval.getByRole("button", { name: "批准执行" });
  await approve.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(approval.getByRole("alert")).toBeVisible();
  expect(decisionKeys).toHaveLength(1);
  await approve.click();
  await expect(approval).toContainText("已批准");
  expect(decisionKeys).toEqual([decisionKeys[0], decisionKeys[0]]);
  await expect(page.getByRole("button", { name: /测试文档服务 \/ write_note.*MCP.*成功/ })).toBeVisible();
  await expect(page.getByText("MCP result: Fixture note 1 recorded.")).toBeVisible();

  await composer.fill("mcp write rejected note");
  await composer.press("Enter");
  const rejected = approval.filter({ hasText: "rejected note" });
  await rejected.getByRole("button", { name: "拒绝" }).click();
  await expect(page.getByText(/^MCP rejected:/)).toBeVisible();
  await page.reload();
  await expect(rejected).toContainText("已拒绝");
  await expect(approval.filter({ hasText: "accepted note" })).toContainText("已批准");
  await page.getByRole("button", { name: /执行轨迹.*已完成/ }).first().click();
  const trace = page.getByRole("region", { name: "执行轨迹明细" });
  await expect(trace.getByText("mcp__fixture__write_note", { exact: true })).toHaveCount(2);
  await expect(trace.getByText(/审批等待 [\d.]+ (毫秒|秒)/)).toBeVisible();
  await expect(trace.getByText(/执行耗时 [\d.]+ (毫秒|秒)/)).toBeVisible();
});

test("shows a soft failure in the MCP tool card and execution trace while the reply continues", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("mcp fail isError");
  await composer.press("Enter");
  const tool = page.getByRole("button", { name: /测试文档服务 \/ fail_tool.*MCP.*失败/ });
  await expect(tool.getByText("失败")).toHaveCSS("color", "rgb(185, 28, 28)");
  await tool.click();
  await expect(page.getByRole("alert").filter({ hasText: "MCP 工具返回错误。" })).toBeVisible();
  await expect(page.getByText("Fixture soft failure.", { exact: true })).toBeVisible();
  await expect(page.getByText("MCP error: Fixture soft failure.")).toBeVisible();
  await page.getByRole("button", { name: /执行轨迹.*已完成/ }).click();
  const span = page.getByRole("region", { name: "执行轨迹明细" }).getByRole("listitem").filter({ hasText: "mcp__fixture__fail_tool" });
  await expect(span.getByText("失败", { exact: true })).toBeVisible();
  await expect(span.getByText(/执行耗时 [\d.]+ (毫秒|秒)/)).toBeVisible();
});

test("labels truncated MCP output and shows the normalized content on expansion", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("mcp large");
  await composer.press("Enter");
  const tool = page.getByRole("button", { name: /测试文档服务 \/ echo_large.*MCP.*输出已截断.*成功/ });
  await tool.click();
  await expect(page.getByText(/Fixture text resource\./).filter({ visible: true })).toBeVisible();
  await expect(page.getByText("MCP result length: 16000")).toBeVisible();
});

test("shows running and stopped states for a cancelled MCP execution", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("mcp fail timeout");
  await composer.press("Enter");
  await expect(page.getByRole("button", { name: /测试文档服务 \/ fail_tool.*MCP.*执行中/ })).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(page.getByRole("button", { name: /测试文档服务 \/ fail_tool.*MCP.*已停止/ })).toBeVisible();
  await page.getByRole("button", { name: /执行轨迹.*已停止/ }).click();
  const span = page.getByRole("region", { name: "执行轨迹明细" }).getByRole("listitem").filter({ hasText: "mcp__fixture__fail_tool" });
  await expect(span.getByText("已停止", { exact: true })).toBeVisible();
  await expect(span.getByText(/执行耗时 [\d.]+ (毫秒|秒)/)).toBeVisible();
});
