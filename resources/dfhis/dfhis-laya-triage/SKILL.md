---
name: dfhis-laya-triage
description: 手工触发的本地 Laya 分诊：云效需求领域候选检索、失败日志归类和经验归属，以及批量数据质量告警分类与校准。仅当用户说「跑一下 Laya」「Laya 分诊」或明确要求相关批量任务时使用；不接入云效自动流程，也不替代代码证据或交付验收。
---

# Laya 辅助分诊

当前状态（2026-10-30）：本地 Laya 调用已从云效归档流程移除，仅供用户显式点名时手工运行。不要在 `DFHIS-*` / `ORIGIN-*` 需求中自动调用或把结果当作路由依据。

## 选择工作模式

- **云效需求、失败日志、经验归属**：手工运行 `scripts/workflow_advisor.py`，读 [workflow-advisor.md](references/workflow-advisor.md)。模型结果只用于影子评测，不参与路由；检索候选交主智能体核实。服务不可用则返回规则/索引候选，继续原工作流。
- **批量数据质量告警**：读 [batch-triage.md](references/batch-triage.md)，使用现有 `triage.py → llm_bridge.py → merge.py`，按场景独立校准，勿套用告警阈值到云效需求。
- **评测和版本分发**：读 [evaluation-and-distribution.md](references/evaluation-and-distribution.md)。

## 能力边界

confidence 是归一化熵，不是正确率。历史告警实验存在高置信错判业务规则的实例。模型不得判定验收通过、豁免测试、跳过强制技能、授权回写/发布或自动修订业务规则。

云效输入只取标题、描述、模块；日志/经验只取标题、正文。输入经脱敏、输出不复制原文；当前入口限制回环服务，避免意外把归档发给远端。脱敏规则不能保证识别所有自由文本隐私，涉及患者明细时先人工最小化输入。

已有 `llm_bridge.py` 提示词仍针对数据质量告警，不能直接拿它复核云效需求。云效建议由当前编码智能体结合原始需求、附件、最新评论和当前代码复核。

## 最短调用

命令从本技能目录运行：

```bash
python3 scripts/workflow_advisor.py --archive /path/to/DFHIS-12345 --out /path/to/DFHIS-12345/.laya-advice
```

读取 `advice.json` 的 `mandatory_skills`、`candidate_skills`、`risk_signals` 和 `prediction`。仓库提示仅提取原文显式仓库名；真正定位继续使用项目索引和代码链路。`auto_allowed` 固定为 false。

本技能只负责辅助分类。流程入口和状态机归 `yunxiao-requirement-archiver`，运行验证归 `his-workflow-harness`，经验审核与落位归 `skill-memory`。
