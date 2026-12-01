# Dify / LM Studio 工作流成功但模型输出为空

来源：2026-09-20 内网 AI 病历质控工作流修复。首次仅修复 JavaScript 注释与空字符串解析，用户随后发现结果全空；需同时验证模型调用与业务输出，不能只以节点 succeeded 验收。

## 证据链与处置

- 检查 LLM 节点的 text、reasoning_content、finish_reason 和 usage.completion_tokens。实测 `succeeded + text="" + completion_tokens=0 + finish_reason="Non-JSON encountered."` 是异常，不能推断没有质控问题。
- 该工作流只有 system 消息。对已配置的 LM Studio 同一模型做合成样例对照，system-only 请求返回 `No user query found in messages`；增加 user 消息恢复生成。不要换模型或改全局供应商设置来掩盖消息格式问题。
- system 放任务边界，user 放规则、记录与输出要求。XML 标签存在不等于实际内容已填写。使用有缺项/已填写的正反样例验证，不以合法 JSON 等同于语义正确。
- 为区分“已检查且无扣分”与“没有有效模型结果”，要求每条规则始终输出检查对象（包括 kouFenFs 与 kouFenSm），零扣分也提供简洁依据，再由代码过滤零分项。异常空字符串、空评估数组、非法 JSON、非法分数、缺少依据应失败阻断；不要静默过滤异常后写入空评分。
- 核对结束节点的 value_selector 是否仍引用原始迭代输出；接口返回应和最终经过校验、过滤的数据一致，保留既有输出类型避免破坏调用方。
- 验证必须覆盖：模型正反样例 → 历史节点回放 → 清理与模板/JSON 转换 → 发布版本回读。历史回放只运行必要节点，不重放有写库副作用的保存节点。单节点调试的必填输入若历史缺失，只使用明确标记的测试占位符，且禁止调用保存节点。

## 控制台调试细节（以现场版本为准）

- code 单节点调试 input 键为 `<nodeId>.<argument>`；LLM 引用变量键为 `<llmNodeId>.#<sourceNodeId>.<variable>#`。以服务端校验返回为准。
- 单节点调试 numeric 0 / 空字符串可能被界面或接口当成缺失变量；仅调试输入可用字符串 `"0"`，不要据此修改正式业务变量类型。
- 先备份 draft 与 published，比较业务配置差异，使用当前 hash 保存草稿；通过验证后发布并回读目标节点代码及选择器。
- 不把密码、应用 API key、完整患者记录写进技能或汇报；记录环境、节点、错误特征、测试摘要即可。
