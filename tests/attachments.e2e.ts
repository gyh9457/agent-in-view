import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

const screenshot = {
  name: "screenshot.png",
  mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/qkQAAAAASUVORK5CYII=", "base64"),
};
const notes = {
  name: "notes.md",
  mimeType: "text/markdown",
  buffer: Buffer.from("# Notes\n\n保留完整文本。\n"),
};
const log = { name: "trace.log", mimeType: "text/plain", buffer: Buffer.from("worker started\nworker finished\n") };
const sha256 = (content: Buffer) => createHash("sha256").update(content).digest("hex");

test("previews and removes selected files, then starts a conversation with only an attachment", async ({ page }) => {
  await page.goto("/");
  const choosing = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "添加附件" }).click();
  await (await choosing).setFiles([screenshot, notes]);

  const draft = page.getByRole("list", { name: "待发送附件" });
  const dialog = page.getByRole("dialog");
  await draft.getByRole("button", { name: "预览 screenshot.png" }).click();
  await expect(dialog.getByRole("img", { name: "screenshot.png" })).toBeVisible();
  await expect(dialog.getByRole("link", { name: "下载" })).toHaveAttribute("download", "screenshot.png");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await draft.getByRole("button", { name: "移除 screenshot.png" }).click();
  await expect(draft.getByText("screenshot.png", { exact: true })).toHaveCount(0);

  await draft.getByRole("button", { name: "预览 notes.md" }).click();
  await expect.poll(() => dialog.locator("pre code").textContent()).toBe(notes.buffer.toString());
  await dialog.getByRole("button", { name: "关闭预览" }).click();
  await expect(page.getByRole("textbox", { name: "输入消息" })).toBeEmpty();
  await page.getByRole("button", { name: "发送" }).click();

  await expect(page.getByRole("heading", { name: "notes.md", exact: true })).toBeVisible();
  await expect(page.locator("article[data-role=user]").getByRole("button", { name: "预览 notes.md" })).toBeVisible();
  await expect(page.locator("article[data-role=assistant]")).toContainText(sha256(notes.buffer));
  await page.getByRole("link", { name: "新会话" }).click();
  await expect(draft).toHaveCount(0);
});

test("pastes an image, drops a text file, and restores both previews after reload", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("attachment follow-up");
  await composer.press("Enter");
  await expect(page.locator("article[data-role=assistant]")).toContainText("已收到：attachment follow-up");
  const draft = page.getByRole("list", { name: "待发送附件" });
  const imageTransfer = await page.evaluateHandle(({ name, type, bytes }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], name, { type }));
    return transfer;
  }, { name: screenshot.name, type: screenshot.mimeType, bytes: [...screenshot.buffer] });
  await composer.evaluate((element, clipboardData) => {
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, imageTransfer);
  const textTransfer = await page.evaluateHandle(({ name, type, text }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], name, { type }));
    return transfer;
  }, { name: log.name, type: log.mimeType, text: log.buffer.toString() });
  await composer.dispatchEvent("dragenter", { dataTransfer: textTransfer });
  await expect(page.getByText("松开以上传附件")).toBeVisible();
  await composer.dispatchEvent("drop", { dataTransfer: textTransfer });
  await expect(page.getByText("松开以上传附件")).toHaveCount(0);
  await expect(draft.getByText("已就绪", { exact: true })).toHaveCount(2);

  let finishSending!: () => void;
  const sending = new Promise<void>((resolve) => { finishSending = resolve; });
  await page.route("**/api/conversations/*/chat", async (route) => {
    await sending;
    await route.continue();
  });
  const messages = page.getByRole("region", { name: "会话消息" });
  const image = messages.getByRole("button", { name: "预览 screenshot.png" });
  const text = messages.getByRole("button", { name: "预览 trace.log" });
  await expect(composer).toBeEmpty();
  await expect(page.getByRole("button", { name: "发送" })).toBeEnabled();
  await composer.press("Enter");
  try {
    await expect(image).toBeVisible();
    await expect(text).toBeVisible();
    await expect(draft.getByText("已就绪", { exact: true })).toHaveCount(2);
  } finally {
    finishSending();
  }

  const reply = page.locator("article[data-role=assistant]").last();
  await expect(reply).toContainText(sha256(screenshot.buffer));
  await expect(reply).toContainText('"filename":"trace.log"');
  await expect(draft).toHaveCount(0);

  const dialog = page.getByRole("dialog");
  await expect(image.getByRole("img")).toBeVisible();
  await expect(image).toContainText("1 × 1");
  const thumbnail = await image.boundingBox();
  await image.click();
  const original = dialog.getByRole("img", { name: "screenshot.png" });
  await expect(original).toBeVisible();
  expect((await original.boundingBox())?.width).toBeGreaterThan(thumbnail?.width ?? Infinity);
  await expect(dialog.getByRole("link", { name: "在新标签页打开" })).toHaveAttribute("target", "_blank");
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await text.click();
  await expect.poll(() => dialog.locator("pre code").textContent()).toBe(log.buffer.toString());
  await dialog.getByRole("button", { name: "复制全文" }).click();
  await expect(dialog.getByText("已复制")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(log.buffer.toString());

  await page.reload();
  await expect(image.getByRole("img")).toBeVisible();
  await expect(text).toBeVisible();
  await text.click();
  await expect.poll(() => dialog.locator("pre code").textContent()).toBe(log.buffer.toString());
});

test("isolates pending drafts between new and saved conversations", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  const picker = page.getByLabel("选择附件");
  const draft = page.getByRole("list", { name: "待发送附件" });
  await composer.fill("draft left");
  await composer.press("Enter");
  await expect(page.getByRole("heading", { name: "draft left" })).toBeVisible();
  await picker.setInputFiles(notes);
  await expect(draft.getByRole("button", { name: "预览 notes.md" })).toBeVisible();

  await page.getByRole("link", { name: "新会话" }).click();
  await expect(draft).toHaveCount(0);
  await composer.fill("draft right");
  await composer.press("Enter");
  await expect(page.getByRole("heading", { name: "draft right" })).toBeVisible();
  await picker.setInputFiles(log);
  await expect(draft.getByRole("button", { name: "预览 trace.log" })).toBeVisible();

  await page.getByRole("link", { name: "新会话" }).click();
  await expect(page.getByRole("heading", { name: "新会话" })).toBeVisible();
  await picker.setInputFiles(screenshot);
  await expect(draft.getByRole("button", { name: "预览 screenshot.png" })).toBeVisible();
  await page.getByRole("link", { name: "draft left" }).click();
  await expect(draft.getByRole("button", { name: "预览 notes.md" })).toBeVisible();
  await expect(draft.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("link", { name: "draft right" }).click();
  await expect(draft.getByRole("button", { name: "预览 trace.log" })).toBeVisible();
  await expect(draft.getByRole("listitem")).toHaveCount(1);
  await page.getByRole("link", { name: "新会话" }).click();
  await expect(draft.getByRole("button", { name: "预览 screenshot.png" })).toBeVisible();
  await expect(draft.getByRole("listitem")).toHaveCount(1);
});

test("prevalidates selected, dropped, and pasted attachments and blocks pending or failed ones", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("check validation");
  const picker = page.getByLabel("选择附件");
  const send = page.getByRole("button", { name: "发送" });
  const draft = page.getByRole("list", { name: "待发送附件" });
  let finishUpload!: () => void;
  const uploading = new Promise<void>((resolve) => { finishUpload = resolve; });
  let uploadRequests = 0;
  await page.route("**/api/attachments", async (route) => {
    uploadRequests += 1;
    await uploading;
    await route.continue();
  });
  await picker.setInputFiles({ name: "unsupported.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") });
  await expect(draft.getByRole("alert")).toHaveText("不支持此附件类型。");
  await expect(send).toBeDisabled();
  await draft.getByRole("button", { name: "移除 unsupported.pdf" }).click();

  const oversizedText = await page.evaluateHandle(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["A".repeat(1024 * 1024 + 1)], "large.txt", { type: "text/plain" }));
    return transfer;
  });
  await composer.dispatchEvent("drop", { dataTransfer: oversizedText });
  await expect(draft.getByRole("alert")).toHaveText("附件大小不能超过 1 MB。");
  await draft.getByRole("button", { name: "移除 large.txt" }).click();

  await composer.evaluate((element) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([new Uint8Array(5 * 1024 * 1024 + 1)], "large.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  });
  await expect(draft.getByRole("alert")).toHaveText("附件大小不能超过 5 MB。");
  await draft.getByRole("button", { name: "移除 large.png" }).click();
  await expect(send).toBeEnabled();
  expect(uploadRequests).toBe(0);

  await picker.setInputFiles({ ...notes, name: "invalid.md", buffer: Buffer.from([0xc3, 0x28]) });
  try {
    await expect(draft.getByText("上传中…")).toBeVisible();
    await expect(send).toBeDisabled();
  } finally {
    finishUpload();
  }
  await expect(draft.getByRole("alert")).toHaveText("文本附件必须是有效的 UTF-8 文本。");
  await expect(send).toBeDisabled();
  await draft.getByRole("button", { name: "移除 invalid.md" }).click();
  await expect(send).toBeEnabled();

  await picker.setInputFiles(Array.from({ length: 6 }, (_, index) => ({ ...notes, name: "notes-" + index + ".md" })));
  await expect(page.getByText("单条消息最多添加 5 个附件。", { exact: true })).toBeVisible();
  await expect(draft.getByText("已就绪", { exact: true })).toHaveCount(5);
  expect(uploadRequests).toBe(6);
  await page.route("**/api/attachments/*", (route) => route.fulfill({ status: 404 }));
  await draft.getByRole("button", { name: "预览 notes-0.md" }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("附件不可用，无法预览。");
});

test("reuses the original image reference and lightbox in a regenerated branch", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("branch image context");
  await page.getByLabel("选择附件").setInputFiles(screenshot);
  await expect(page.getByRole("list", { name: "待发送附件" }).getByText("已就绪")).toBeVisible();
  await composer.press("Enter");
  const messages = page.getByRole("region", { name: "会话消息" });
  await expect(messages.locator('article[data-role="assistant"]')).toContainText("已收到：branch image context");
  const image = messages.getByRole("button", { name: "预览 screenshot.png" });
  const thumbnail = image.getByRole("img");
  await expect(thumbnail).toBeVisible();
  const source = await thumbnail.getAttribute("src");
  const parent = page.url();

  await expect(messages.getByRole("button", { name: "重新生成" })).toBeVisible();
  await composer.fill("regenerate after image");
  await composer.press("Enter");
  const reply = messages.locator('article[data-role="assistant"]').filter({ hasText: "已收到：regenerate after image" });
  await reply.getByRole("button", { name: "重新生成" }).click();
  await expect(page).not.toHaveURL(parent);
  await expect(page.getByRole("link", { name: "分支自 branch image context" })).toBeVisible();
  await expect(thumbnail).toHaveAttribute("src", source!);
  await image.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("img", { name: "screenshot.png" })).toHaveAttribute("src", source!);
  await expect(dialog.getByRole("link", { name: "下载" })).toHaveAttribute("download", screenshot.name);
  await expect(dialog.getByText("正在加载图片…")).toBeHidden();
  await expect(dialog.getByRole("img", { name: "screenshot.png" })).toBeVisible();
});

test("edits historical attachments and sends an attachment-only branch without changing the parent", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("original attachments");
  await page.getByLabel("选择附件").setInputFiles([notes, { ...notes, name: "retained.md" }]);
  await expect(page.getByRole("list", { name: "待发送附件" }).getByText("已就绪")).toHaveCount(2);
  await composer.press("Enter");

  const userMessage = page.locator('article[data-role="user"]');
  const edit = userMessage.getByRole("button", { name: "编辑", exact: true });
  const draft = userMessage.getByRole("list", { name: "待发送附件" });
  const dialog = page.getByRole("dialog");
  await expect(edit).toBeVisible();
  const parent = page.url();
  await edit.click();
  const text = userMessage.getByRole("textbox", { name: "编辑消息" });
  await expect(text).toHaveValue("original attachments");
  await draft.getByRole("button", { name: "预览 notes.md" }).click();
  await expect.poll(() => dialog.locator("pre code").textContent()).toBe(notes.buffer.toString());
  await dialog.getByRole("button", { name: "关闭预览" }).click();
  await draft.getByRole("button", { name: "移除 notes.md" }).click();
  await userMessage.getByRole("button", { name: "取消" }).click();

  await edit.click();
  await expect(draft.getByRole("button", { name: "预览 notes.md" })).toBeVisible();
  await draft.getByRole("button", { name: "移除 notes.md" }).click();
  await text.fill("");
  const submit = userMessage.getByRole("button", { name: "发送为新分支" });
  await expect(submit).toBeEnabled();
  let finishUpload!: () => void;
  const uploading = new Promise<void>((resolve) => { finishUpload = resolve; });
  await page.route("**/api/attachments", async (route) => {
    await uploading;
    await route.continue();
  });
  await userMessage.getByLabel("选择附件").setInputFiles(log);
  try {
    await expect(draft.getByText("上传中…")).toBeVisible();
    await expect(submit).toBeDisabled();
  } finally {
    finishUpload();
  }
  await expect(draft.getByText("已就绪")).toHaveCount(2);
  await expect(submit).toBeEnabled();
  await submit.click();

  const parentLink = page.getByRole("link", { name: "分支自 original attachments" });
  await expect(parentLink).toBeVisible();
  await expect(page.getByRole("heading", { name: "retained.md", exact: true })).toBeVisible();
  await expect(userMessage.getByRole("button", { name: "预览 trace.log" })).toBeVisible();
  await expect(userMessage.getByRole("button", { name: "预览 retained.md" })).toBeVisible();
  await expect(userMessage.getByRole("button", { name: "预览 notes.md" })).toHaveCount(0);
  await expect(userMessage).not.toContainText("original attachments");
  await expect(page.locator('article[data-role="assistant"]')).toContainText(sha256(log.buffer));

  await parentLink.click();
  await expect(page).toHaveURL(parent);
  await expect(userMessage).toContainText("original attachments");
  await expect(userMessage.getByRole("button", { name: "预览 notes.md" })).toBeVisible();
  await expect(userMessage.getByRole("button", { name: "预览 retained.md" })).toBeVisible();
  await expect(userMessage.getByRole("button", { name: "预览 trace.log" })).toHaveCount(0);
});

test("shows the actionable vision error in the conversation after sending an image", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "输入消息" });
  await composer.fill("simulate no vision");
  await page.getByLabel("选择附件").setInputFiles(screenshot);
  await expect(page.getByRole("list", { name: "待发送附件" }).getByText("已就绪")).toBeVisible();
  await composer.press("Enter");

  const messages = page.getByRole("region", { name: "会话消息" });
  const alert = messages.getByRole("alert");
  const visionError = "当前模型不支持图片输入，请切换到支持视觉的模型或移除图片后重试。";
  await expect(alert).toHaveText(visionError);
  await expect(alert).toBeInViewport();
  await expect(messages.getByRole("button", { name: "预览 screenshot.png" })).toBeVisible();
  await expect(messages.getByRole("button", { name: "重试", exact: true })).toBeVisible();
  await page.reload();
  await expect(alert).toHaveText(visionError);
});
