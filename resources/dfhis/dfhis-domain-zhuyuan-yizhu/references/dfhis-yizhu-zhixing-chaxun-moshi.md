---
name: dfhis-yizhu-zhixing-chaxun-moshi
description: DFHIS 住院医嘱执行/病区护士站医嘱查询的科室范围口径与【医嘱执行_医嘱查询模式】参数（0/1/2），以及【医嘱开立_用药科室使用方式】门控。用于医嘱执行列表漏查、按执行科室或给药执行科室查询、当前病区对应科室、扩展查询模式、参数说明 SQL 维护、模式 0/1/2 回归（df-mic-lc-zhuyuan YiZhuZxDslRepositoryImpl）；也覆盖首次执行标志 shoucizx 与领药位 zhiXingFl 位语义、长嘱首次执行后再次产生的执行医嘱显示异常、长嘱/持续医嘱展开重复标记首次执行、首次执行过滤参数、DFHIS-31015/32913 回归链。
---

# 住院医嘱执行查询模式（0/1/2）

## 场景与调用链

- 前端：`df-web-zhuyuanhsz` 病区护士站医嘱执行列表。
- 链路：`/winbff-linchuangzy/yiZhuZx/getListZhiXingYz` → `df-bff-lingchuangzy` 透传 → `df-mic-lc-zhuyuan` 的 `YiZhuZxApi.getListZhiXingJl` → `YiZhuZxServiceImpl#getListZhiXingJl` → `YiZhuZxDslRepositoryImpl#buildYiZhuZxBingQuExpression`。
- 范围解析在后端完成，前端/BFF/DTO 通常无需改动；不要因为"前端没传科室"就判需求不可做。
- 参数常量在 `support/Params.java`：`YIZHUKL_YYKSSYFS`=【医嘱开立_用药科室使用方式】，`YIZHUZX_YZCXMS`=【医嘱执行_医嘱查询模式】。
- 相关需求：DFHIS-31800（模式 1 严格查询）、DFHIS-32820（模式 2 当前病区 + 对应科室）。

## 门控（最易错）

新参数【医嘱执行_医嘱查询模式】**仅当旧参数【医嘱开立_用药科室使用方式】≠ 0 时生效**。旧参数为 0 时，新模式无论配几都只按开嘱病区过滤。

正确判断顺序：先判旧参数门控，再判新模式；不要把新模式单独放进 `if` 而漏掉旧参数条件。代码位置：`YiZhuZxDslRepositoryImpl#buildYiZhuZxBingQuExpression`（约 1014-1037 行）。

## 三档语义

### 模式 0（默认）

- `yiZhuZx.kaiZhuBqId IN req.bingQuIdList`。
- 旧参数 ≠ 0 时再 OR：`bingRenYz.geiYaoFsZxKsId IN [req.bingQuId + req.keShiIdList]`（历史兼容模式，病区 ID 与科室 ID 混在同一个 IN 列表）。

### 模式 1（DFHIS-31800 严格模式）

- 当前病区 = `resolveDangQianBingQuId(req)`：优先 `bingQuId`，否则取 `bingQuIdList` 第一个非空。
- 药品（`yiZhuFl` ∈ 11/12/13）：`geiYaoFsZxKsId = 当前病区`；**给药执行科室为空时回落到 `kaiZhuBqId = 当前病区`**。
- 非药品：`zhiXingKsId = 当前病区`。

### 模式 2（DFHIS-32820 当前病区 + 对应科室）

- `scope = [当前病区] + req.keShiIdList`。`keShiIdList` 就是"当前病区对应科室"，由服务层按 `bingQuId` 调 `zuZhiGlApi.getListBingQuDyKs` 解析后覆盖，不能假设前端会传。
- 药品：`geiYaoFsZxKsId IN scope`；**空值不回落**（按需求原文，可能漏查历史空值数据，需在交付说明中提示）。
- 非药品：`zhiXingKsId IN scope`。
- 当前病区为空时回落为 `kaiZhuBqId IN bingQuIdList`（与模式 1 一致）。
- `shouShuYzBz = '0'` 时仍追加 `shouShuYzLx = 普通 OR IS NULL` 过滤。

**模式 2 ≠ 模式 1 加 OR 科室**：两者对"给药执行科室为空"的语义相反（模式 1 回落开嘱病区，模式 2 不回落）。必须新增独立 `buildScopeYiZhuZxBingQuExpression` 与 package-private `buildZhiXingKsScopeExpression`，不要改写模式 0/1 的表达式。

## 错误做法 vs 正确做法

- 错误：把模式 2 写成 `geiYaoFsZxKsId.eq(当前病区).or(zhiXingKsId.in(scope))`，或直接在模式 1 上加 OR 科室——会带出其他病区医嘱或破坏严格模式语义。
- 错误：只看前端请求参数就下结论"拿不到当前病区对应科室"——对应科室由后端服务层解析。
- 正确：保持三档互斥分支，模式 2 独立构造 scope；用 package-private 纯函数覆盖"病区/科室合并、空值、非药品 not、11/12/13 分类"单测。

## 参数说明 SQL

- 文件：`mic-lc-zhuyuan/src/main/docs/sql/DFHIS-32820.sql`，幂等两段：
  1. `UPDATE gy_canshu SET canshums=... WHERE canshuid='医嘱执行_医嘱查询模式'`——只更新说明文本，不覆盖医院已配的 `canshuzhi`；
  2. `INSERT ... SELECT ... WHERE NOT EXISTS (...)`——未建档库补建，`yingyongid='00'`、默认值 `'0'`、`zhujianid` 与 DFHIS-31800 建档对齐。
- 本地没有业务库、未实际执行不等于交付不合格：SQL 交由发布/实施在目标库执行，云效"数据变更"字段写文件路径并如实声明未落库。

## 验证矩阵（改任一档都要跑）

| ID | 场景 | 预期 |
| --- | --- | --- |
| AC-1 | 旧参数=0，新模式任意 | 新模式不生效，仅按开嘱病区 |
| AC-2 | 旧参数≠0，模式 0/未配置 | 与现网一致 |
| AC-3 | 旧参数≠0，模式 1 | 31800 严格模式不回归 |
| AC-4 | 模式 2 药品 | `geiYaoFsZxKsId` ∈ {当前病区, 对应科室} |
| AC-5 | 模式 2 非药品 | `zhiXingKsId` ∈ {当前病区, 对应科室} |
| AC-6 | 模式 2 给药执行科室为空 | 不回落（与模式 1 对照） |
| AC-7 | 参数 SQL | UPDATE 说明含 =2，重复执行幂等 |

单测参考 `YiZhuZxDslRepositoryImplTest`（JUnit 4 + Mockito/QueryDSL）的 6 个场景：药品分支、scope 合并、科室空/null、非药品 not、11/12/13 分类回归。隔离 worktree 下 Gradle 出现 `generateGitProperties` 的 JGit `RepositoryNotFoundException` 属既有插件问题，测试命令追加 `-x generateGitProperties`，不改构建文件。

## 交付注意

- 参数默认值 0；特性分支基于 `origin/RC_2.16.1_250514`；提交信息用 `https://devops.aliyun.com/projex/req/DFHIS-XXXXX`。
- 云效交付写清"QA 按 AC-1~AC-7 回归 + 发布/实施执行 SQL"，不要把未在环境验证/未落库包装成已验证。

## 首次执行标志 shoucizx 与领药位 zhiXingFl（DFHIS-31015 → 32913 回归链）

来源 DFHIS-32913（岳西中医院：长嘱首次执行后再次产生的执行医嘱显示口径错乱），16.1 线 `df-mic-lc-zhuyuan`，2026-10-27 代码证据核实（PRD 见 `~/workspace/yunxiao/DFHIS-32913/`）。

- **根因**：DFHIS-31015（提交 `80c1926f`）在 `YiZhuZxDslRepositoryImpl#existsValidShouCiZx`（约 616-634 行）把领药条件 `zhiXingFl.substring(3,4).eq("1")`（第 4 位=领药）当作"该医嘱已有有效首次执行"判定的必要条件（完整条件：`shouCiZx=1 + zhiXingBz!=9 + dangQianZt not in ('3','4') + 领药位=1`）。非药品医嘱（如 yizhufl=27 文本"中药一日一剂"）不走发药/领药流程，`zhixingfl` 恒为空 → 判定恒 false → 两处展开标记点（`zhanKaiChangQiYz` ~1415/1420-1425、`shengChengChiXuYzZx` ~827）每次展开都把新记录标 `shoucizx=1`；【医嘱执行_首次执行过滤】（`YIZHUZX_SHOUCIZXGL`，0 不过滤/1 只显示首次执行）=1 时每天命中"首次"。
- **药品为何不受影响**：药品展开记录创建时即 `resolveZhiXingFl(child,"1")` 写领药位，恒满足该条件（"窗口期残留"假设不成立）。修复须区分药品/非药品，**不能全局删除领药条件**——那会破坏 31015 对药品医嘱的原语义。
- **shoucizx 写入点穷尽（16.1 线，排查勿凭单点下结论）**：`YiZhuZkServiceImpl` :484/:761（临时子医嘱批内首条 1 余 0）、:827（持续医嘱展开）、:1420-1425（长嘱展开）、`YiZhuZxDslRepositoryImpl`:604（退药顺延 `transferShouCiZxToNextGroup`）。
- **发布线口径**：15.3/SP1 无此缺陷（pre-31015 的 isEmpty 语义）；只有含 `80c1926f` 的线（16.1/RC_2.16.1）需要修，评估其他发布线前先确认是否包含 31015。
- **存量清理**：对多条有效 `shoucizx=1` 的医嘱保留最早 `yuzhixingsj` 的一条、其余置 0（带 `zhiXingBz!=9`、`dangQianZt not in ('3','4')` 约束），幂等 DML；药品医嘱优先保留带领药位（`zhiXingFl` 第 4 位=1）的最早锚点（32913 交付 SQL 口径）。

## 关联技能

- 医嘱开立与费用 dtoState：`dfhis-yizhu-kaili`
- Java 单测与 JDK/Gradle 定位：`dfhis-java-unit-test-guide`
- 参数缓存与取值回退：`dfhis-canshu-getlist-cache`
