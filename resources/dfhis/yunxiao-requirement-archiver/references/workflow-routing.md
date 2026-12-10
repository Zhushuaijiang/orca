# 云效技能分层与最小加载

| 阶段 | 主责 | 按需加载 | 产物/边界 |
|---|---|---|---|
| 需求归档与恢复 | yunxiao-requirement-archiver | his-evidence-prompt-guide | 当前需求、最新评论、附件、契约；历史快照不替代当前状态 |
| 定位与业务分析 | 当前主智能体 | 匹配的 dfhis-* 领域技能、知识/代码索引 | 候选必须回到当前代码验证；多域需求不强制压成单域 |
| 复杂需求阶段管理 | requirement-delivery-flow | 真正适用时加载 | 复用本技能状态机，不另建并行状态词汇 |
| 实现与验证 | his-workflow-harness（YGT 用其 harness） | 前端/Java测试、UI验证等 | 真实命令和验收证据；模型意见不替代验证 |
| 单需求交付 | yunxiao-requirement-archiver | contacts、领域验收约束 | 当前契约、逐项验收、字段/附件/评论按已有授权回读 |
| 复盘 | skill-memory | dfhis-reopen-lessons、匹配领域技能 | 主智能体核实后写单一知识来源 |
| 客户诉求批量质量审核 | requirement-quality-audit | 仅明确的批量审核任务 | 独立流程，含持久化/通知；不能被普通交付隐式触发 |
| 客户诉求子项台账盘查 | yunxiao-requirement-archiver | references/origin-subitem-lookup.md | 只读汇报；ORIGIN 与 DFHIS 跨空间，按 parentId 归属，不按标题相似度 |

同名技能保留，避免破坏调用方。流程规则写在归档/验证技能，领域业务口径写在对应 dfhis-*，复盘只增加索引指针，不复制整段规则。不得为“重新编排”把所有技能正文一次性读入。

收到“修改 DFHIS-*”时：归档入口 → 证据规则 → 当前代码命中的领域技能 → 当前源码定位 → 验证与交付。本地 Laya 分诊不接入该流程；需要时由用户显式点名 `dfhis-laya-triage` 手工运行。
