# 跨仓单需求移植合同

本技能针对已完成的DFHIS-32694聚合架构。以实际目标release内的元数据、AGENTS及源码为准，不依赖创建技能的那台电脑、聊天历史或固定SHA。

## 来源与目录

下表仅帮助识别服务名；执行时从目标最新release重新读取映射。路径不同于运行应用名，不用仓库简称构造Feign或队列名。

| 来源仓 | 当前目标模块 |
| --- | --- |
| df-agg-zhuyuanyz | agg-zhuyuanyz-service |
| df-agg-zhuyuanjf | agg-zhuyuanfyjf-service |
| df-agg-feiyongkz | agg-feiyongkz-service |
| df-agg-linchuangmz | agg-linchuangmz-service |
| df-agg-chuangweigl | agg-zhuyuancwgl-service |
| df-agg-jianyan | agg-jianyantmgl-service |
| df-agg-jiancha | agg-jianchagl-service |
| df-agg-yaokufang | agg-yaokufang-service |
| df-agg-bingangl | agg-bingangl-service |
| df-agg-shenqingdan | agg-shenqingdan-service |

取证顺序：指定目标ref的`migration/sync-ledger.json` → `latest_checkpoint.file` → 原九仓`baseline.lock.json`/`source-inventory.json`及`supplemental_sources`清单 → 最新逐需求回执 → 当前源码/实际依赖。旧feature检查点、仅本地通过记录或baseline_sha不是远端完成游标。

若使用连续检查点判断已同步，先直接回读其annotated tag的对象及peeled commit，并证明该提交包含检查点、是当前目标release祖先。不要求历史tag永远等于今天release tip；但无法验证时不能当作已交付。即便验证完成，仍需看当前实现有无后续回退。

## 必须保留的聚合差异

- 受控本地调用：原14处内部Feign调用已改本地门面，不能恢复成旧容器调用。保留事务、Seata XID/登录租户上下文、入参复制、异常转换和HTTP/内部共用入口。
- 消息：保留原业务队列和CDC职责、显式queue及唯一Bean名。两个`YiZhuZkListener`已有不同Bean名，`ZhenLiaoJfListener`等已有队列适配。授权只筛选原监听，不扩队列/改名；无授权不注册，不用auth=false做静默启动。新增监听需分析Bean、路由/队列、消费者归属、授权及CDC并补回归；不能只以拒绝启动算解决。
- 计费锁：保留`JiFeiLockExecutor`整批先取锁、秒单位、去重/finally释放及退款失败/XID恢复，不能用旧源实现覆盖。
- 目标独有检查预约自动执行、检查报告执行人透传及其他目标独有修复；技能不冻结文件hash，改到相同业务时必须在新需求diff之上保留其行为。
- 测试可能不在同路径。例：源`FeignClientRegistrationTest`已对应聚合入口`FeignClientRegistrationIntegrationTest`；旧`JiFeiDanServiceImplYiJiJiFeiV2LockTest`对应`JiFeiLockExecutorTest`。按当前检查点`protected_adaptations.source/path`逐项核对，不新复制一份冲突/失效测试。
- 不恢复旧独立Application、服务级bootstrap/logback、空/废弃API和发布脚本。新需求若修改资源/SQL/配置，列配套事项逐个判断，不能因原迁移排除了resources便把新规则文件漏掉。
- 共享Feign当前八个覆盖键、前端十旧前缀兼容路由、任务直连URL和消息授权均有部署合同。若本需求改变这些内容，同步更新根`部署操作手册.md`及相关附件；不改远端Nacos/数据库。
- 申请单当前无业务MQ/CDC消费者，保存后发送`BPS^O29`；无新监听时不添加虚构消费授权，不双投，不把消息ID当业务幂等。若需求实际新增消费职责，重新分析而非永久套“无消费者”。
- 数据查询按仓库规则：简单JPA，复杂Querydsl，不新增`@Query`字符串；审计沿用`DfLogUtil`，不输出密码/密钥/患者数据。源提交违规时说明具体差异并作最小合规适配，不能为“原样迁入”带回已禁止写法。

## 提交选择和冲突

逐条记录来源SHA、parent、工作项关联、修改文件、入选/排除原因。merge提交不能默认选mainline；只在父选择明确后移植其真正属于本需求的变化。混单提交必须按hunk分离并标为部分移植，不能记录整个SHA都已合。

依赖检查包含新增DTO/方法/枚举、共享API实际制品、配置参数、跨模块调用及测试依赖。需求之外的必需依赖列清具体符号和影响；范围扩大需要当前用户决定，不通过批量pick、force依赖、删除校验来消错。

可自动适配的是已证实且不改变业务意图的路径/已有门面调用差异。双方业务规则不同、旧功能主动回退、主键/事务/计费/消息行为冲突或需求边界不明时，给具体文件/方法和双方语义，先确认。编译通过不能替代这项判断。

## 逐需求记录与连续同步

单需求回执目录固定为目标仓`migration/requirement-merges/`。首次实际落地时，若AGENTS缺入口，补一条指针供后续全仓同步使用：

> 全仓同步前读取migration/requirement-merges中的稀疏移植记录，按实际目标代码与来源diff复核已移植部分及受保护文件hash；这些记录不推进连续verified_through，不能盲跳整个来源提交。

本次仅创建/分发技能不修改业务仓或其AGENTS；只有实际被授权实施需求合入时才落该指针及记录。

建议文件名`<工作项>/<来源仓>-<来源tip短SHA>.json`。同一来源请求已存在时读取并核验，不能覆写历史或重复记账。至少记录：

```json
{
  "schema_version": 1,
  "kind": "single_requirement_sparse",
  "work_item": "实际编号",
  "work_item_type": "需求或bug",
  "source_repo": "实际来源仓",
  "source_branch": "实际来源分支",
  "source_observed_sha": "完整SHA",
  "target_branch": "release_2.15.3_250515",
  "target_base": "实施前完整SHA",
  "selected_commits": [
    {"sha": "完整SHA", "parent": "完整SHA", "selection_evidence": "实际关联", "coverage": "full_or_partial", "included_paths_or_hunks": [], "excluded_hunks": []}
  ],
  "files": [
    {"source_path": "实际路径", "target_path": "实际映射", "before_text_sha256": "归一化换行摘要", "after_text_sha256": "归一化换行摘要", "adaptations_retained": []}
  ],
  "verification": {"commands": [], "junit": {}, "guards": [], "package_sha256": "提交前后分开记录", "limitations": []},
  "status": "implemented_verified_pending_delivery",
  "continuous_cursor_advanced": false
}
```

这只是结构例子，不得把示例占位值当真实回执。还需记录未合项、实测时间/时区、实际工具链、证据位置和变更是否需要配置/SQL。只复核“早已包含”且没有产品变化时可只留仓外证据，不制造空提交。

回执随代码提交会产生自引用问题：提交前不要编造target_commit或pushed=true。可在版本化记录中保留`pending_delivery`及可验证的交付锚点；推送后用仓外交付回执记录真实commit、远端ref、最终包hash。需要可跨机器核验的锚点时，按现有团队政策使用唯一、不可覆盖的逐需求annotated tag并回读，不冒用整仓sync标签；未授权推送则不创建远端证明。未来同步以当前Git/代码证据为准。

**连续节点保持原值**：即使本需求提交恰为source tip，也不能改全仓`verified_through`。有其他未合提交时更不能越过；之后的整仓同步从原连续节点扫描，读稀疏回执，逐项验证和去重，再处理未移植内容。部分hunk移植只能按部分验证，不代表整条SHA完成。

## 验证、并发与交付范围

- 全量`check`包括普通JUnit和原独立main守卫；只跑聚合入口test不足以验证十业务模块。测试数量动态读取，区分重跑与UP-TO-DATE，不使用历史starter摘要冒充当前私服内容。
- 变更涉及代理/事务监听时，使用真实Spring代理初始化链；授权需覆盖关/全/部分/无授权，断言队列/方法和注册次数。保留现有回归，不“修测试使之不测”。
- 最终产物要保留唯一入口和Git版本插件；提交后包应匹配同名release、commit、dirty=false及本次测试产出的各业务JAR。依赖未发布或驱动/资源缺失按实际来源处理，不能猜测加排除/强制版本或用本地API替换。
- 每次开始和推送前记录目标远端SHA。远端变化时本次测试基点失效：先在新base重放本需求差异并复测，再普通快进推送；无法明确整合时交付计划请同事处理。禁止强推/覆盖其他人的提交，不因冲突直接整文件替换。
- 用户只要求合入和测试时不发布私服、部署、切网关、发业务消息、执行SQL或修改云效；这些分别需当前授权。环境验收使用当前团队流程，不能因技能携带历史说明擅自启动Docker或生产消费者。
- 仓外证据保存便于交接的命令/日志/结果摘要，不记录凭据、完整私密对话或真实患者数据。
