# AGENTS.md

**Agent in View**（`agent-in-view`）项目级开发说明与工程约定。

> 英文副标题：*A frontend reference for agents you can follow, steer, and resume.*

---

## 1. 项目目标与 v0.1 范围

**Agent in View** 是一个本地优先、开源的 Agent 前端参考应用，面向正在构建 Agent 产品的前端和全栈开发者。它通过一条完整的任务链路，展示用户如何观察 Agent 进度、溯源原始信息、编辑生成产物、在关键节点审批介入，以及在页面刷新、断网或工具失败后平滑恢复任务。

### 首个场景（v0.1）：反馈整理 Agent
1. 用户要求 Agent 整理本周的产品反馈，生成带来源引用（`[FB-xxx]`）的周报，并保存到项目资料库。
2. Agent 从固定的产品反馈数据集检索与归类，生成带引用的 Markdown 草稿（`v1`），随后停在待审批节点。
3. 用户通过引用角标查看原始反馈、编辑草稿（生成 `v2`、`v3`……，并可与 `v1` 做行级变更对比），再决定确认保存或拒绝。
4. 保存动作必须确定性地绑定用户确认的草稿版本与内容哈希，绝不盲存旧版或重复写入。

### v0.1 明确不做（Out of Scope）
- 登录鉴权、多租户或云端/Serverless 数据库适配层（本 Demo 专注本地运行）。
- AI Gateway、多模型路由或外部真实 SaaS 集成。
- Vercel Workflow / 跨进程持久化执行（留作 v0.2 示例，但 v0.1 需保持 Runner 与 Store 边界清晰以便后续演进）。
- 重型富文本编辑器（TipTap / ProseMirror）及 `streamdown`。

---

## 2. 已锁定的技术栈

- **框架与运行时**：Next.js（App Router）、React 19、TypeScript（`strict: true`）、`pnpm`。
- **样式与视觉**：Tailwind CSS v4、`lucide-react`，Vercel / Linear 极简中性灰风格 + 高对比语义状态色，默认浅色主题。
- **UI 原语层**：`shadcn/ui` 使用 **Base UI**（`@base-ui/react`）底座——**禁止混入** Radix UI 原语或 Radix `asChild` 写法，统一遵循 Base UI 的 `render` prop 规范。
- **AI 交互组件**：左侧会话区对齐 `ui.shadcn.com/docs/ai-elements/base/*`（`Message`、`Bubble`、`Prompt Input`、`Trace` / `Tool`、`Sources`、`Confirmation`）；右侧任务面板使用 Base UI 版 `shadcn/ui` 基础组件组装（`Tabs`、`Card`、`Badge`、`Textarea`、`Sheet`、`Alert`、`Collapsible`、`ScrollArea`、`Select`、`Separator`、`Tooltip`、`Sonner`、`Resizable`）。
- **Markdown 与 Diff**：
  - 会话回复与周报草稿预览统一使用 `react-markdown` + `remark-gfm`（自定义 `[FB-xxx]` 可点击引用角标）。
  - 使用轻量 `diff` 库实现初始草稿 `v1` 与当前编辑版本的行级变更对比。
- **页面布局**：桌面端采用 `react-resizable-panels`（shadcn `Resizable`）实现「会话区 + 任务面板」可拖拽双栏，窄屏自动切换为 Tab 视图。
- **AI SDK 与模型接入**：
  - Vercel AI SDK（`useChat`、`UIMessage.parts`、`createUIMessageStream`）。
  - Live 模式通过 `@ai-sdk/openai-compatible`（或显式 `.chat()` Chat Completions 接口，不要默认假设 OpenAI Responses API）在服务端直连兼容 OpenAI 协议的模型端点（对接火山引擎 Ark / Agent Plan）。
  - API Key 与端点配置严格保留在服务端环境变量（`OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL`）。
- **持久化**：本地 SQLite（`better-sqlite3`）+ Drizzle ORM。数据库文件统一放 `data/` 目录并加入 `.gitignore`。

---

## 3. 核心架构不变量（不可破坏）

任何针对后端编排、持久化层或前端状态管理的新增与重构，都必须守住以下 4 条不变量：

1. **双层状态架构（`UIMessage.parts` + `TaskSnapshot`）**：
   - `UIMessage.parts` 负责驱动左侧会话区的流式对话、工具调用摘要与内联审批提示。
   - 服务端 SQLite 持久化的 `TaskSnapshot` 是任务状态、步骤检查点、草稿版本、待审批单及已入库文档的**唯一事实来源（SSOT）**。
   - 在 `/tasks/[taskId]` 刷新页面时，必须从 `GET /api/tasks/[id]` 同时恢复 `useChat` 的初始消息与右侧任务面板状态。

2. **Live 与 Replay 全链路同构**：
   - Live 模式与 Replay 模式必须共用同一套 UI 组件、同一套 `useChat` + `UIMessageStream` 流协议（含带单调递增 `seq` 的自定义 `data-*` 分片）、同一个 SQLite `TaskStore`，以及同一套草稿编辑与审批接口。
   - **禁止**只在前端内存里模拟假重放。Replay 脚本必须经由服务端 `ReplayRunner` 执行并真实写入 SQLite，确保零 API Key 下也能完整验证刷新恢复、草稿改版、`409` 版本冲突与幂等审批。
   - 必须内置 4 个确定性重放场景：`happy-path`（正常完成）、`user-reject`（用户拒绝）、`tool-failure`（工具失败保留成果）、`disconnect-resume`（断网重连恢复）。

3. **确定性、版本绑定与事务级幂等审批**：
   - LLM Agent **绝不直接执行**最终写入资料库的工具；它只负责生成草稿并创建 `pending` 状态的 `ApprovalRequest`。
   - 用户每次保存草稿编辑，都会生成不可变的新 `DraftVersion`（`version + 1`）并重算 `contentHash`（基于 title + markdown 的 SHA-256）。
   - `POST /api/tasks/[id]/approvals/[approvalId]` 必须要求提交 `{ decision, draftVersion, contentHash, idempotencyKey }`：
     - 校验目标 `draftVersion` 存在且 `contentHash` 与库中一致，不匹配必须返回 `409 Conflict`。
     - 在同一个 SQLite 事务内完成审批状态更新与 `library_documents` 插入。
     - `library_documents.approval_id` 必须设置 `UNIQUE` 约束。重复点击或并发提交同一审批，只能落盘 **1 份**周报，并返回幂等成功响应。

4. **步骤级检查点与重连防重复启动**：
   - 每个 `TaskStep` 执行完成后必须立即将结构化结果（`outputJson`）落库 SQLite。
   - 工具失败时必须保留所有已完成的前置步骤成果，重试时只从失败步骤继续，不清空或重跑前序已完成步骤。
   - 任务维护 `activeRunId` 锁与按 `seq` 递增的事件序号，流式运行中断网或刷新重连时通过 `afterSeq` 续接当前 Run，避免重复启动新执行。

---

## 4. 目录结构约定

```text
docs/                         # v0.1 规划与核心架构文档（状态来源、恢复机制、防重复写入）
data/                         # 本地 SQLite 数据库文件（已加入 .gitignore）
src/
  app/
    page.tsx                  # 工作台入口与场景选择页
    tasks/[taskId]/page.tsx   # 核心可拖拽双栏工作台（URL 可刷新恢复）
    api/
      tasks/                  # 任务 CRUD、chat 流、重连 stream、草稿更新、审批、失败重试
      library/                # 已保存项目资料库查询接口
      feedback/               # 固定原始反馈条目溯源查询接口
  components/
    ui/                       # shadcn/ui（Base UI 底座）基础组件
    ai-elements/              # Base UI 版 AI Elements 组件（message、bubble、trace/tool 等）
    workbench/                # 业务组件（会话区、任务面板、草稿编辑器、行级 Diff、引用溯源抽屉）
  lib/
    db/                       # Drizzle schema、SQLite 连接、TaskStore 仓储层
    agent/                    # AgentRunner 抽象、LiveRunner、ReplayRunner、模型工厂、工具定义
    scenarios/                # 固定反馈数据集与 4 个确定性重放脚本
    stream/                   # UIMessageStream 封装、data-* 事件协议、进程内 Run 事件缓冲
```

---

## 5. 开发命令与验收标准

`package.json` 需维护以下标准脚本：
- `pnpm dev` — 启动 Next.js 开发服务（无 API Key 时 Replay 模式必须开箱即用）。
- `pnpm typecheck` — `tsc --noEmit` 类型检查。
- `pnpm lint` — ESLint / Next lint 检查。
- `pnpm test` — Vitest 单元与接口集成测试（覆盖 `TaskStore`、`409` 版本冲突、事务幂等与流续接）。
- `pnpm test:e2e` — Playwright 端到端验收测试。

### 必过验收项
每完成一个里程碑或核心状态流重构，都需验证相关验收项通过：
1. **待审批时刷新恢复**：在 `awaiting_approval` 阶段刷新 `/tasks/[taskId]`，同一份草稿（含用户编辑版本）与待审批控件完整恢复。
2. **双击/并发确认幂等**：连续两次或并发提交确认审批，资料库最终只保存 **1 份**周报。
3. **版本哈希绑定**：提交过期 `draftVersion` 或不匹配的 `contentHash` 必须返回 `409 Conflict`，绝不覆盖写入旧草稿。
4. **工具失败保留成果**：在 `tool-failure` 场景下，前序检索与归类结果保持可见，点击重试从失败步骤续跑。
5. **断网重连不重复启动**：在 `disconnect-resume` 场景下，重连续接原任务与原 Run，不触发第二次 Agent 执行。
6. **零 Key 公开重放**：未设置 `OPENAI_API_KEY` 时，4 个 Replay 场景全部正常运行。

---

## 6. 编码、文档与 Git 规范

- **语言约定**：代码标识符、TypeScript 类型、API 契约、测试代码与 Commit Message 使用英文；项目文档（`README.md`、`docs/`）与沟通使用简体中文。
- **可读性优先**：本项目是给开发者阅读的参考仓库，优先写清晰直观的状态机、小而专注的模块和明确的类型定义，避免过度抽象。
- **文档同步**：修改任务状态流转、流事件协议、恢复路径或幂等逻辑时，同步更新 `README.md` 与 `docs/` 对应说明。
- **Git 规范**：
  - 分支命名：`<type>/<short-kebab-description>`（如 `feat/m1-sqlite-store`、`docs/v0.1-plan`）。
  - Commit 遵循 Conventional Commits：`<type>: <英文祈使句 subject>`（结尾不加句号，不加 `Co-Authored-By` 尾注）。
  - 严禁提交 `.env*`、密钥或 `data/*.db*` 本地数据库文件。
  - 执行 `git commit` 或 `git push` 前必须先征得用户同意。

## Agent skills

- Issue 跟踪使用 `gyh9457/agent-in-view` 的 GitHub Issues。读写 spec、票据或依赖前，参见 `docs/agents/issue-tracker.md`。
- 应用或变更分诊标签前，参见 `docs/agents/triage-labels.md`。
- 本仓库采用单一领域上下文。查阅术语或架构决策时，参见 `docs/agents/domain.md`。
