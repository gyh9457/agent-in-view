# AGENTS.md

**Agent in View**（`agent-in-view`）是本地优先、单用户、无登录鉴权的通用多会话 Agent 工作台。它展示如何观察流式执行、审阅和编辑产物、分层审批，以及在刷新、临时断线和失败后恢复协作。领域术语见 `GLOSSARY.md`，产品约束见 GitHub Issue #12 与 `docs/adr/`。

## 技术栈

- Next.js App Router、React 19、TypeScript strict、pnpm。
- Tailwind CSS v4、`lucide-react`、Base UI 底座的 shadcn/ui 原语，统一使用 Base UI `render` 组合方式（ESLint 已强制校验）。
- AI SDK `streamText`、`useChat`、`UIMessage.parts` 和 `UIMessageStream`。模型由服务端使用 `@ai-sdk/openai-compatible` 的 Chat Completions 接入，读取 `OPENAI_API_KEY`、`OPENAI_BASE_URL` 和 `OPENAI_MODEL`。
- SQLite（`better-sqlite3`）和 Drizzle ORM。数据库默认在 `data/`，使用 `AGENT_IN_VIEW_DB` 可指定其他路径。
- Zod 校验 API 请求体和工具入参。`react-markdown` 与 `remark-gfm` 安全渲染 Markdown，`diff` 比较行级变更。

## 架构不变量

1. SQLite 中的会话、消息、轮次、产物、不可变版本、审批和资料库条目是服务端事实来源。使用 `GET /api/conversations/[id]` 恢复历史、活跃轮次、审批、产物和 `lastSeq`。
2. `useChat` 独占当前会话的流式消息和工具分片。TanStack Query 缓存服务端数据，Zustand 只保存跨面板界面信息和未保存的编辑。切换会话隔离 `useChat` 实例。
3. 同一会话最多一个活跃轮次。浏览器断线或切换只终止订阅，服务端继续执行。轮次事件持久化为递增 `seq`，客户端通过 `afterSeq` 续接。显式停止须绑定轮次。功能范围限于单进程，重启后保留部分结果并允许重试。
4. 轮次启动时按预算构建模型上下文，达到阈值时生成不可变压缩检查点。审批恢复沿用本轮基线。运行受步数和单步超时限制。统一引擎同时服务真实模型和自动化测试，确定性模型只用于测试边界。
5. 创建和编辑产物生成不可变版本与标题、内容的 SHA-256。产物发布在右侧确认，提交绑定最新版本与哈希。过期返回 `409`。审批、唯一 `library_items.approval_id` 写入与幂等回执共用事务。同一幂等键不能承载不同参数。
6. 删除资料库条目在对话内联审批。轮次在审批时暂停，允许后在决定事务中执行删除，拒绝后返回拒绝结果，随后继续同一轮次。审批决定保留在会话时间线。

## 目录

- `src/app/` 提供首页、`/c/[conversationId]`、`/library` 和对应 API。
- `src/components/conversations/` 组装侧栏、流式对话、产物面板、审批和资料库，`src/components/ui/` 存放 Base UI 原语。
- `src/lib/conversations/` 定义合约、Drizzle schema、SQLite 仓储、模型边界、工具和流协议。
- `src/lib/mcp/` 管理本地 **MCP 服务** 的静态配置解析、`stdio` 客户端生命周期、工具命名空间桥接与客户端安全展示辅助。
- `tests/` 包含 Vitest HTTP 合约、定向 SQLite 事务测试、Playwright 和确定性模型。

## 开发与 Git

- 运行 `pnpm dev` 开发。验收运行 `pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm test:e2e`。
- 核心测试覆盖会话和后台轮次恢复、停止和失败重试、产物版本、两类审批、发布事务和资料库检索。自动化测试不依赖模型网络。
- 代码标识符、API 契约和测试用英文。README、架构文档和沟通使用简体中文。改变审批、轮次或恢复协议时同步维护 `README.md` 与 `docs/conversation-lifecycle.md`。
- 分支名使用 `<type>/<short-kebab-description>`，提交使用 Conventional Commits 英文祈使句，不附加 `Co-Authored-By`。执行 `git commit` 或 `git push` 前必须征得用户同意。严禁提交 `.env*`、密钥或本地数据库。

## Agent skills

- Issue 跟踪使用 `gyh9457/agent-in-view` 的 GitHub Issues。读写 spec、票据或依赖前，参见 `docs/agents/issue-tracker.md`。
- 应用或变更分诊标签前，参见 `docs/agents/triage-labels.md`。
- 查阅术语和 ADR 的约定见 `docs/agents/domain.md`。
