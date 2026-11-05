# Issue tracker: GitHub

任务与规格存放于 [Aiden-J112/Texas_poker](https://github.com/Aiden-J112/Texas_poker/issues) 的 GitHub Issues，使用 `gh` CLI 操作。

## 工作流程

1. 读取相关任务、入口记忆及所涉规则、术语和架构决策。
2. 明确任务行为、验收条件和阻塞关系；设计未闭合的事项先做调查或原型。
3. 按当前调用技能要求展示拆分结果，完成其要求的发布前确认。
4. 开始实现前核对阻塞项均已完成；实施后运行与改动相关的检查。
5. 将实际结果、验证证据和剩余限制记入任务；满足验收后关闭。

## GitHub 操作约定

- 会话首次发布任务前，用 `gh repo view --json nameWithOwner` 核对目标为 `Aiden-J112/Texas_poker`；目标不符时先纠正。只能向用户指定的项目发布。
- 查看任务：`gh issue view <number> --json number,title,body,labels,comments`。
- 列出任务：`gh issue list --state open --json number,title,labels`；按需添加标签过滤。
- 创建任务：`gh issue create --repo Aiden-J112/Texas_poker --title "..." --body-file <file>`。
- 多行正文和评论先写入临时文件，再用 `--body-file` 传入；用后清理临时文件。
- 子任务使用 `gh issue create --parent <parent> ...`，或 `gh issue edit <parent> --add-sub-issue <child>`。
- 阻塞关系优先使用 GitHub 原生依赖：`gh issue edit <child> --add-blocked-by <blocker>`。
- 原生子任务不可用时，在子任务正文开头记录 `Part of #<parent>`，并在父任务中维护任务列表。
- 原生依赖不可用时，在子任务正文开头记录 `Blocked by: #<number>, #<number>`。
- 检查原生阻塞项：`gh issue view <number> --json blockedBy`，只计仍为 `OPEN` 的任务；也要检查正文中的后备依赖记录。
- 开始前检查所有阻塞任务的状态，并核实其交付结果满足前置条件。
- 修改标签使用 `gh issue edit <number>` 的 `--add-label` / `--remove-label`。
- 评论使用 `gh issue comment <number> --body-file <file>`。
- 关闭任务前先发表结果说明，再执行 `gh issue close <number>`。已关闭任务需补充说明时单独发表评论。

技能要求“发布到 issue tracker”时，指创建本仓库的 GitHub Issue；要求“读取相关 ticket”时，指读取对应 Issue 及相关评论。

已有 BUG 文档和阶段记录保留其证据与历史用途。新建 Issue 时引用相关记录，避免复制维护两套任务状态；旧记录尚未逐项核实和迁入 Issues。

## Pull requests as a triage surface

**PRs as a request surface: no.**
