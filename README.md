# Agent in View

本地优先的多会话 Agent 工作台，也是一个可追踪、可审批、可恢复的 Agent 前端参考项目。每个会话有独立的消息和执行轮次，一份会话可以管理多份 Markdown 或代码产物。

## 本地运行

需要 Node.js 24 和 pnpm。安装依赖后，在服务端环境配置 `OPENAI_API_KEY`、`OPENAI_BASE_URL` 和 `OPENAI_MODEL`，然后启动开发服务。模型端点须支持 OpenAI 兼容的 Chat Completions 和工具调用。

```sh
pnpm install
pnpm dev
```

打开开发服务器显示的地址。进入首页即可发送首条消息。服务端没有配置模型时，页面会显示配置提示，已有会话和资料库仍可查看。

SQLite 默认位于 `data/agent-in-view.db`，可用 `AGENT_IN_VIEW_DB` 指定其他路径。**从反馈整理版本升级时，请先备份需要保留的旧数据库。** 工作台首次打开旧数据库时，会移除反馈任务、草稿和旧资料库表。旧业务数据不会转换为通用会话。

## 工作台

- `/` 打开空白工作台，发送消息后进入 `/c/[conversationId]`。可从侧边栏切换、重命名或删除会话，并看到后台执行的会话。
- 点击 Agent 的产物卡片，在右侧查看、编辑并另存为新版本。可比较历史版本和初始版本。收起面板后未保存的编辑仍保留在当前浏览器页面。
- 发布产物时，在右侧核对指定版本后审批。发布审批期间可以继续对话和保存编辑。资料库删除在对话中内联审批，并暂停发起它的轮次。
- `/library` 可检索已发布的条目并回到来源会话。Agent 也能用只读工具检索并引用条目。删除来源会话会保留已发布条目。

## 实现与校验

服务端使用统一的 AI SDK 多步引擎和 SQLite。前端由 `useChat` 管理流式消息，TanStack Query 管理服务端缓存，Zustand 管理跨面板的界面状态。详见[会话、审批和流恢复](docs/conversation-lifecycle.md)。

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
```

自动化测试用隔离 SQLite 与确定性模型，无需外部 API Key。应用采用单进程本地部署。浏览器断线或切换会话时轮次继续运行。服务进程退出后会保留已落盘结果，重新打开会话时可以显式重试。
