# 评测与分发

## 评测

从原始需求及已验证交付中建立标注；不要把旧分析或 Laya 初判直接当真值。先标注再看预测。对领域、仓库、技能、日志类型分别评测，不拿一个指标代替全部。

真值 JSONL：`id, label, reviewer, evidence, group, split, input_sha256`。`split` 只取 calibration/test；同一需求家族及重复内容必须同组同 split，调阈值只用 calibration，独立 test 用于一次性估计。`reviewer` 如实写 human 或 agent 身份；初始探索性 agent 标注不可冒称人工专家金标。

```bash
python3 scripts/evaluate_advice.py --advice /path/to/advice.json --truth reviewed.jsonl --task requirement --out /path/to/evaluation.json
python3 -B -m unittest discover -s tests -v
```

脚本报告分类型召回、混淆、缺失、不同阈值的覆盖与准确率；拒绝重复 ID、缺标注来源、陈旧输入和跨 split 的同组/同内容。不管指标多高，都不会自行开启 auto。

## 纠错台账

发生实际纠正后，可把证据指针写入独立 SQLite 台账；禁止仅复制模型初判作为标注。台账不进入分诊输入，避免标签泄漏。`reviewer` 区分当前 agent 与实际人工审核者，evidence 只写文件/提交/报告引用，不写凭据或患者正文。

```bash
python3 scripts/review_store.py --db /path/to/reviews.sqlite record \
  --advice /path/to/advice.json --id DFHIS-12345 --label outpatient \
  --reviewer agent-source-review --evidence /path/to/verified-evidence.md \
  --group requirement-family-12345 --split calibration
python3 scripts/review_store.py --db /path/to/reviews.sqlite export \
  --task requirement --out /path/to/reviewed.jsonl
```

所有复核版本保留在台账，导出取每个 id 最近版本。重归档后输入 hash 不同，必须重新复核；旧标注不能自动沿用。分组纪律由评测脚本再次检查。

后续从真实纠错中补样本：保留输入哈希、模型/问题版本、建议、实际代码定位、主智能体纠正、重打开原因和证据来源。只增加与失败机制相关的样本，不把临时运行状态写成技能规则。建议先积累 100–300 条经核实的多类样本；每类须有覆盖，未覆盖类保持升级。自动采用须另行明确允许的低风险动作及误判容忍度，并提供独立评测。

同时统计端到端时延、上下文、实际付费模型用量和测试打回率；本地推理条数不等于节省的大模型调用数。不用纯推理吞吐替代归档、加载和重试的总耗时。

## 版本分发

维护 `.agents/skills` 正本时，其他客户端目录是部署目标。不得以本机绝对路径作为技能的唯一发现方式；脚本默认按兄弟技能定位，允许显式 `--skills-root`。

`sync_workflow_pack.py` 只分发 manifest 指定文件，默认检查，`--apply` 才复制。目标文件若与变更前 baseline 不同，则报告 conflict 并保留，不能整目录覆盖；符号链接需要另行核验。已有目标缺 Laya 时允许安装完整 Laya 技能，其余未安装技能不凭空补整套流程。

```bash
python3 scripts/sync_workflow_pack.py --source /path/to/canonical/skills \
  --target /path/to/client/skills --manifest manifest.json --baseline baseline.json \
  --backup-dir /path/to/backups --out /path/to/sync-report.json
# 检查后使用相同参数加 --apply。manifest 是相对路径数组，baseline 是相对路径→旧sha256。
```

分发前跑测试与技能格式检查，分发后比较 manifest 全部文件哈希。本地同步不等于团队技能池发布；发布技能池需要对应任务范围，遵循批量指南中的上传→入池→收录→重建包流程。
