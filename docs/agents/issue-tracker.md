# Issue 跟踪

在 `gyh9457/agent-in-view` 的 GitHub Issues 发布 spec 和实现票。使用 `gh` 操作，写入时通过 `--repo gyh9457/agent-in-view` 指定目标仓库。

| 操作 | 命令 |
| --- | --- |
| 发布 spec 或实现票 | `gh issue create --title <标题> --body-file <正文文件>` |
| 读取票据和讨论 | `gh issue view <编号> --json number,title,body,labels,comments` |
| 列出待处理票据 | `gh issue list --state open`，可用 `--label` 筛选 |
| 挂到父议题 | 创建时加 `--parent <父议题编号>`，或运行 `gh issue edit <父议题编号> --add-sub-issue <子议题编号>` |
| 设置阻塞关系 | 创建时加 `--blocked-by <阻塞议题编号>`，或运行 `gh issue edit <编号> --add-blocked-by <阻塞议题编号>` |
| 变更标签 | `gh issue edit <编号> --add-label <标签>` 或 `--remove-label <标签>` |
| 关闭票据 | 通过 PR 交付时，在 PR 正文使用 `Closes #<编号>` 由合并自动关闭（合并前不提前手动关闭）；无 PR 直接落地时，用 `gh issue comment <编号> --body-file <正文文件>` 记录结果后再 `gh issue close <编号>` |

优先使用 GitHub 原生的子议题和阻塞关系。若不可用，分别在票据正文记录 `Part of #<父议题编号>` 和 `Blocked by: #<阻塞议题编号>`。所有阻塞议题关闭后即可领取该票据。

PR 默认不进入分诊队列。
