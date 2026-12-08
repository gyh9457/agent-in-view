# Agent in View

*A frontend reference for agents you can follow, steer, and resume.*

Agent in View 是本地优先的 Agent 前端参考应用。v0.1 用反馈周报演示一条完整流程：跟随流式进度、查阅原始反馈、编辑并比较草稿、审批入库，以及在任务中断后恢复。

## 本地运行

使用 Node.js 24 和 pnpm 11。项目使用原生 SQLite 依赖，如果安装时需要从源码编译，请安装本地 C/C++ 编译工具。

```sh
pnpm install
pnpm dev
```

打开开发服务器打印的地址。Replay 无需模型 API Key，四个场景都由服务端执行并写入 SQLite。数据库默认位于 `data/agent-in-view.db`，可通过 `AGENT_IN_VIEW_DB` 指定其他路径。

| Replay 场景 | 操作与结果 |
| --- | --- |
| 审批入库 | 生成周报后，可打开引用、编辑草稿、与初稿对比。刷新后可继续审批，确认后资料库只保存一份。 |
| 拒绝审批 | 用户选择拒绝后任务结束，原任务仍可查看草稿和来源，资料库无新增。 |
| 工具失败 | 草稿生成步骤首次失败。检索与归类成果保留，点「重试」可从失败步骤继续。 |
| 断网续接 | 首条流连接提前结束。工作台读取任务快照并续接原 Run。 |

## Live 模式

在本地服务端环境中设置以下变量后重启开发服务，首页会显示可用的 Live 入口。

```dotenv
OPENAI_API_KEY=<你的模型密钥>
OPENAI_BASE_URL=<OpenAI 兼容 Chat Completions 的 API 基地址>
OPENAI_MODEL=<模型或推理接入点标识>
```

Live 与 Replay 使用同一份固定反馈集和报告周期。模型生成带引用的草稿，入库由用户的审批请求触发。配置了 Ark 时，可以在 Live 创建任务、检查引用并确认入库，完成一次手动冒烟检查。

## 验证

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm exec playwright install chromium
pnpm test:e2e
```

HTTP 和 TaskStore 测试使用临时 SQLite 数据库，覆盖版本冲突、审批幂等、步骤检查点、续流与进程重启恢复。Live 集成测试使用本地兼容模型端点。Playwright 使用独立的 SQLite 数据库并在零 Key 条件下运行四个 Replay 场景。

实现边界和恢复细节见 [任务状态、恢复与审批](docs/task-lifecycle.md)。
