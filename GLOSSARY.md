# Agent in View

面向本地优先的通用多会话 Agent 工作台，用户通过持续对话与 Agent 协作，按需查看过程、编辑产物并在高风险操作前审批介入。

## Language

**会话（Conversation）**：
用户与 Agent 协作的顶层长期容器，承载连续多轮消息、多个 **执行轮次** 以及多个关联的 **产物**。
_Avoid_：Task、Thread、Session

**分支会话（Branch Conversation）**：
从已有 **会话** 的某一历史消息节点派生出的独立 **会话**，继承截至分叉点的前置消息与 **产物** 快照，此后拥有独立的 **执行轮次**、**产物** 演进与 **审批** 生命周期。
_Avoid_：Fork、Sub-conversation、ChildThread

**执行轮次（Run）**：
Agent 响应一次用户消息或显式重试所发起的一次执行过程；断线重连仍续接原轮次，新的用户消息或显式重试开启新轮次。
_Avoid_：Job、Execution

**产物（Artifact）**：
在 **会话** 中由 Agent 创建或迭代的独立结构化内容（支持 Markdown 文档或代码），按需在右侧产物面板中审阅、编辑和对比版本。
_Avoid_：Draft、Document、Output

**产物版本（ArtifactVersion）**：
某个 **产物** 在每次生成或保存编辑时形成的不可变快照，包含顺序版本号与内容校验哈希。
_Avoid_：Revision、Snapshot

**审批（Approval）**：
Agent 在执行高风险动作前向用户发起的显式确认请求，需经用户批准或拒绝后才决定是否产生副作用；分为针对 **产物版本** 的发布审批和针对高风险工具动作的内联审批。
_Avoid_：Confirmation、Review

**资料库条目（LibraryItem）**：
通过 **审批** 确认发布到本地资料库的持久化内容，作为跨 **会话** 可检索的知识条目存在。
_Avoid_：Note、LibraryDocument

**上下文压缩（Context Compaction）**：
当 **会话** 的模型输入上下文接近预算上限时，在 **执行轮次** 前置阶段将早期消息与既有摘要滚动合并为新摘要的非破坏性过程，原始历史消息保持完整不变。
_Avoid_：Context Pruning、Truncation、History Compression

**压缩检查点（Compaction Checkpoint）**：
每次 **上下文压缩** 在特定历史消息边界处生成的不可变摘要快照，用于替代该边界之前的历史消息拼装后续模型上下文，并支持 **分支会话** 按分叉点回溯继承。
_Avoid_：Summary Snapshot、Memory Node、Compaction Record

**附件（Attachment）**：
由用户上传并附着在 **会话** 用户消息上的不可变只读输入文件（图片或纯文本/代码），用于向模型补充上下文并在 **分支会话** 中安全复用，与 Agent 生成且可迭代编辑的 **产物** 区分。
_Avoid_：File、Upload、Media、Asset

**模型配置（Model Profile）**：
服务端声明的单个可用模型选项，定义其显示名称、上游模型标识、连接配置以及上下文窗口、视觉输入等能力边界，供 **会话** 选用并在 **执行轮次** 启动时固化。
_Avoid_：Provider、Endpoint、ModelConfig

**执行轨迹（Run Trace）**：
某次 **执行轮次** 的持久化观测记录，按时间顺序记录前置 **上下文压缩**、模型推理步、工具调用、**审批**等待及显式重试关联的耗时、Token 用量与结果状态。
_Avoid_：Telemetry、Span Log、Audit Log

**MCP 服务（MCP Server）**：
由服务端静态配置声明的本地外部工具提供方，以标准 MCP 协议（一期为本地 `stdio` 子进程）接入并通过命名空间向 **会话** 暴露外部工具，其调用按配置策略直通或触发内联 **审批**，与工作台内置工具区分。
_Avoid_：Plugin、Extension、Integration
