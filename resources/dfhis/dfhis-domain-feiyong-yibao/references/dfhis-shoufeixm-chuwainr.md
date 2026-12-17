---
name: dfhis-shoufeixm-chuwainr
description: DFHIS 收费项目维护（主数据 df-web-zhushujugl + df-mic-jichufw/mic-gy-jichufw）"除外内容"字段链路口径与通用部分更新陷阱。用于收费项目增加/修改字段、除外内容、ziFu18/zifu18、shouFeiXm 表单列表导出、getList 投影缺列、编辑清空不生效、可置空字段列表误清空、gy_daoruzdgl 备用字符列含义、_xsby/_zzszfc 变体页同步接线类需求或排障。来源 DFHIS-33237（2026-11-22，新疆佳音）。
---

# 收费项目"除外内容"（ziFu18）链路

收费项目维护（shouFeiXm）在主数据前端 df-web-zhushujugl 与后端 df-mic-jichufw/mic-gy-jichufw 之间加"业务名新字段"时的完整接线点和两个易错点。

## 字段口径：先查占位列，不新建业务列

"除外内容"没有同名字段，官方指派是 **`ziFu18` → `gy_shoufeixm.zifu18 varchar(500)`**。依据是导入映射表 `gy_daoruzdgl` 已把 `GY_SHOUFEIXM.ZIFU18` 定义为"除外内容"。

**错误做法**：按业务名新建 `chuwainr` 列或另挑一个未确认含义的 ziFu 备用列。
**正确做法**：需求给的是业务名（如"除外内容"）时，先查 `gy_daoruzdgl`（及同类导入/字典定义）确认 ziFu1..ziFu19 备用字符列里哪一列已被官方指派为该含义；指派列直接复用，不加数据库列。

## 前端接线点（一个字段共 6 处，漏一处就"某个入口看不到"）

| 位置 | 文件（src/pages/feiYongGl/shouFeiXm/） | 做法 |
|---|---|---|
| 标准表单 | shouFeiXmDialog.vue | 备注下方 `df-col span=24` + `df-form-item prop="ziFu18"`，`df-input type="textarea" :autosize="{minRows:2,maxRows:4}" maxlength="500" show-word-limit` |
| 变体表单 ×2 | shouFeiXmDialog_xsby.vue、shouFeiXmDialog_zzszfc.vue | 同上，三处表单必须同步 |
| 列表列配置 | shouFeiXmList.js | `{caption:'除外内容', dataField:'ziFu18', width:200}` |
| 导出列配置 | shouFeiXmExList.js | 同上（导出列与列表列是两份配置） |
| 变体列表 ×2 | shouFeiXm_xsby.vue、shouFeiXm_zzszfc.vue | `DxColumn data-field="ziFu18" caption="除外内容"` + show-overflow-tooltip |
| 类型声明 | src/types/modules/gyJiChuFw.d.ts | 注释标明业务含义 |

- 表单保存归一化：提交前 `if (!item.ziFu18) { item.ziFu18 = '' }`，保证清空能传空串。
- **不要给 `df-input type="textarea"` 加 `clearable`**——该组件 textarea 模式下 clearable 无效（DFHIS-33237 独立 review 打回点，属无效属性）。
- 该仓无 Jest 测试脚本，前端回归用纯 Node assert 静态检查表单/列表/变体接线（先例 tests/feiYongGl/shouFeiXmChuWaiNr.test.js）。

## 后端接线点

1. **查询投影**：`GyShouFeiXmDslRepositoryImpl.getList(...)` 的 `Projections.bean(...)` 加入 `ziFu18`（位于 guoJiaXmMc 与 ziFu19 之间）。漏了则列表/详情拿不到值，即使 DO/DTO/Entity 字段都在。
2. **编辑清空**：`ShouFeiXmServiceImpl.saveList(...)` 更新分支把 null 归一化空串后走 `update`：
   ```java
   if (shouFeiXm.getZiFu18() == null) { shouFeiXm.setZiFu18(""); }
   ```

## 核心陷阱：不要把字段加进通用 update() 的可置空字段列表

`ShouFeiXmServiceImpl.update(...)` 底层是 `shouFeiXmRepository.update(entity, "shuZi2", ...可置空字段列表)`，**作废（zuoFei）等部分更新流程会构造只含少数字段的实体并复用同一个 update()**。

- **错误做法**：为支持"清空"，把 `ziFu18` 加进通用可置空字段列表（PRD 原方案 D-003 就是这么设计的）——作废等无关流程会把已有除外内容误清空。
- **正确做法**：置空归一化只放在编辑保存链路（saveList 更新分支 null→""），不扩大通用 update() 的副作用面。

该陷阱适用于所有"repository.update(entity, ...可置空字段)" 被多个部分更新入口复用的 DFHIS service，不限收费项目。

## 测试做法

- Service：`@Spy @InjectMocks` 真跑 `saveList()` 更新分支，stub `update(...)` 并用 ArgumentCaptor 捕获实体，断言 null→`""`、多行内容原样保留。
- Repository：mock `JPAQueryFactory`/`JPAQuery` 链，捕获 `select(...)` 的 FactoryExpression，断言包含 `QGY_ShouFeiXm.gY_ShouFeiXm.ziFu18`。
- **反例**：在测试代码里手工复制生产 `null → ""` 归一化逻辑的用例是假覆盖（不咬生产代码），要删除或改写成调真实链路。
- 本仓基线坏测试 `SmShouShuMcPageWhereTest` 会挡 compileTestJava，隔离/定向跑法见 dfhis-java-unit-test-guide（勿顺手修别人测试）。

## 验证边界（什么算证据、什么不算）

- Playwright **拦截** saveList 伪造成功响应：只证明页面挂载、布局、请求组装，**不是落库证据**，不得写成"保存成功"。
- 真实导出闭环可不写库完成：门户实际点导出 → 下载 xlsx → 解析表头含"除外内容"及非空值（先例单次全量 10,743 行）。
- 真实多行保存、清空后数据库回读需后端部署环境；未闭环项逐条如实挂起并写入云效评论。**环境缺口不阻塞流转**：代码交付+聚焦测试+独立 review+可无写库验证项（真实导出、列表/详情回显）均闭环、剩余缺口仅为"需共享后端部署环境"的写库验证时，用户明确要求流转"开发测试"并交接在职开发（本单终态，2026-11-22 用户纠正；边界口径见 dfhis-reopen-lessons/docs/reopen-audit.md），但拦截响应/blocked 永不写成 passed。
- 已提交改动跑 UI 规范门禁的 scannedFiles=0 问题与基线对比法见 ui-spec-review。

## 关联技能

- dfhis-java-unit-test-guide — 基线坏测试隔离、Gradle/JDK8 工具链、聚焦测试纪律。
- ui-spec-review — UI 门禁与已提交改动的定向扫描法。
- dfhis-export-excel-config — 表驱动动态导出机制（gy_exportexcelwh）排障；本页导出列走前端 shouFeiXmExList.js 配置，是否叠加该机制未在本单验证。

## 来源

DFHIS-33237【新疆佳音收费项目增加除外内容】（2026-11-22）：前端 df-web-zhushujugl `bfdd979c`，后端 df-mic-jichufw `35251271`；后端 5/5、前端 3/3 测试通过，独立 review 有条件通过并关闭 clearable 修正。终态：已流转"开发测试"并交接（负责人/唯一参与人 王哲宏），真实写库验证项以评论挂起（第一轮曾按旧口径停留"待开发"，被用户纠正后流转）。
