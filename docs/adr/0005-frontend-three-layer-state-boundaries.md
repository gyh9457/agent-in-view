# 前端三层状态边界（useChat + TanStack Query + Zustand）

前端明确切分三层状态，禁止混放：`useChat` 独占当前激活 **会话** 的流式消息与 `UIMessage.parts` 增量拼接；TanStack Query 负责会话列表、会话恢复快照与资料库等服务端数据的缓存、失效与并发同步；Zustand 仅管理跨栏纯 UI 状态（侧边栏展开态、右侧产物面板开关与当前选中 **产物**、未保存编辑草稿状态）。

## Considered Options

- 仅用顶层 `useState` 透传：单会话时够用，但扩展到多会话列表缓存、跨会话后台状态点和按需展开产物面板后，状态同步和重渲染难以维护。
- 将服务端数据与流式消息全部塞进 Zustand：容易与 `useChat` 内部状态双写冲突，且要重复造缓存失效与请求去重轮子。
