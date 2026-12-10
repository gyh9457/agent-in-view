# 本地内容寻址附件存储与模型输入实时展开

用户上传的 **附件（Attachment）** 通过独立上传接口按内容 SHA-256 哈希落盘至数据库同级的 `attachments/` 目录，SQLite 仅保存不可变元数据与消息中的轻量 `data-attachment` 引用（含 `/api/attachments/<id>` 访问路径），严禁将 Base64 图片或完整大文本写入 `messages` 表或 SSE 事件流。仅在 **执行轮次（Run）** 构建模型上下文时，由服务端按当前预算从本地磁盘实时展开：图片转为模型可消费的二进制/图像分片，纯文本按单文件与总预算截断为带元信息标记的结构化文本块注入用户消息。

## Considered Options

- **将 Base64 Data URL 或完整文本直接存入 `messages.parts`**：实现最直接，但会急剧膨胀 SQLite 数据库与 `GET /api/conversations/[id]` 快照体积，拖慢 SSE 恢复与多会话切换，且 **分支会话（Branch Conversation）** 派生时会重复复制大体积消息数据。
- **使用 AI SDK 原生 `FileUIPart` 直接向模型传递本地相对 URL（`/api/attachments/<id>`）**：依赖模型服务端反向拉取本机 HTTP 接口，对本地/云端 OpenAI 兼容服务端均不可行，且无法在 `FileUIPart` 上直接携带附件 ID、类型分类与字节大小等界面元数据。
- **删除会话时按引用计数立即物理删除磁盘文件**：增加了并发上传草稿、分支派生与删除会话之间的事务与竞态复杂度；首版内容寻址不可变文件保留在本地磁盘，规避误删风险。

## Consequences

- **分支会话** 派生时直接复用原消息中的不可变附件引用，无需复制磁盘文件，不同上传记录可指向同一内容哈希文件并各自保留原始文件名。
- **上下文压缩（Context Compaction）** 仅向摘要模型提供附件元信息与纯文本短摘录，不发送原图；压缩检查点建立后，早期历史中的原图与大文本不再重复送入模型。
- `GET /api/attachments/[id]` 统一返回 `X-Content-Type-Options: nosniff` 与长效不可变缓存头，纯文本附件固定按 `text/plain; charset=utf-8` 响应以防止 HTML/SVG 被浏览器执行；磁盘文件缺失时接口返回 `404`，历史上下文展开降级为不可用占位文本而不中断对话。
