# 云效、日志与经验辅助入口

## 输出契约

`advice.json` 是记录数组，`summary.json` 是本次运行统计。稳定关联键为输入 `id`，重复 id 拒绝运行。字段：

- `mode=advisory`、`prediction_usage=shadow_only`、`auto_allowed=false`：Laya 输出只供观察评测，不能决定仓库、技能过滤、验收或权限。
- `mandatory_skills`：云效需求必须保留的流程/证据技能。
- `candidate_skills`：本地技能 description 检索的前六个候选，含匹配词。候选可能不相关，不能代替阅读触发条件；不因未召回而跳过实际匹配技能。
- `risk_signals`：确定性关键词线索，非完整风险评估。未命中不代表低风险。
- `repository_hints`：只取正文显式 `df-*` 仓名，未验证其归属；继续 project-index 与当前源码核对。
- `input_sha256`、`content_sha256`、`catalog_sha256`、`inference_signature`：输入、无身份内容、技能目录、模型配置绑定；重新归档或技能更新后重新生成建议。
- `decision_status=fallback`、`error`：服务缺失、超时、响应条数不符或非法标签都降级。只记错误类型，避免记录原始响应/凭据。
- `truncated=true`：模型输入超过 4000 字符被截断，主智能体须阅读原始材料；不能据此推断其余内容。

输入从归档只读 `requirement.md` 首行标题与 `description.md` 正文；富文本 JSON 只取 htmlValue，不把重复 jsonMLValue 或 raw.json 塞入模型。不会读取分析结论、truth、完整会话或附件；附件和最新评论仍由主智能体读取。通用输入只接受标题/描述/模块或标题/正文；其余字段丢弃。

服务仅允许 loopback HTTP(S)，禁用代理和重定向。该约束是本地归档入口的边界，不改变原有通用告警脚本的端点能力。

## 调用

从技能目录执行：

```bash
# 单需求（手工运行；当前未接入云效 direct archive）
python3 scripts/workflow_advisor.py --archive /path/to/DFHIS-12345 --out /path/to/advice
# 全量历史建议：不修改归档
python3 scripts/workflow_advisor.py --archive-root /path/to/yunxiao --out /path/to/history-advice
# 服务关闭时也可生成技能候选
python3 scripts/workflow_advisor.py --archive /path/to/DFHIS-12345 --offline --out /path/to/advice
# 错误日志或经验：JSONL 每行只需 id、title、text；由主智能体先选取必要片段
python3 scripts/workflow_advisor.py --task failure --input failures.jsonl --out /path/to/failure-advice
python3 scripts/workflow_advisor.py --task lesson --input lessons.jsonl --out /path/to/lesson-advice
```

三种任务标签相互独立，不复用告警阈值。失败归类不能覆盖退出码/断言；经验归类不能直接变成新技能规则。单条已明确的问题直接处理，不为调用 Laya 而增加步骤。

## 缓存和故障

当前未接入云效自动钩子（2026-10-30 按要求移除本地调用）；手工调用 advisor 默认采样模型，`--offline` 只检索。`LAYA_WORKFLOW_SHADOW` 仅对已废弃的归档钩子有意义，现在可忽略。

默认批量 16，精确重复内容仅推理一次。一次请求失败后本轮剩余请求停止调用模型，输出降级候选。网络超时默认 15 秒；手工运行不再受归档钩子 5 秒/20 秒上限约束，不启动/重启服务。

持久缓存仅在同时提供 `--cache <sqlite-path>` 和 `--model-revision <真实checkpoint修订>` 时启用；未声明修订则禁用。不要编造修订值。SQLite 保护多进程写入。缓存键包含实现版本、输入、问题定义、端点、模型和修订；技能候选每次按当前目录重新计算，不沿用旧检索结果。

原有 `llm_bridge.py` 仍用于数据质量告警，其缓存新增脚本/提示词、快慢模型、端点、分档、生成参数和 `--context-revision` 绑定。源代码或自托管模型变化时更新该 revision。其 JSON 缓存按独立任务目录隔离，不把多个并发任务指向同一个 JSON 文件。

## 已知效果边界（2026-09-23）

本地首轮 436 条有效历史归档服务调用无降级；从原始标题/描述独立标注的 24 条探索样本中，领域分类命中 12 条。标签为当前智能体按业务主题标注，并非业务专家认证；覆盖不均且缺费用类。该结果不支持自动领域路由，因此保持 shadow_only。后续独立测试集扩充前，禁止声称节省比例或生产准确率。

构造样例验证：failure 12 条命中 4 条，lesson 12 条命中 7 条。这些仅为管线/能力探针，不代表线上精度，也不支持启用自动分类。
