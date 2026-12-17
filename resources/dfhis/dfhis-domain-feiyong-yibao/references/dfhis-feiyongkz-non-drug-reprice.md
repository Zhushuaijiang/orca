---
name: dfhis-feiyongkz-non-drug-reprice
description: DFHIS 门诊/住院医生站"开单价格与保存后、收费处价格不一致"（检查、诊疗等非药品项目结算价被改写，如 CT 平扫 163 变 168）的口径与排障路径。用于费用控制对非药品项目按发生日期重取价并覆盖结算价/单价、生成侧只读价格表不查调价记录、批量取价接口带回已过期调价现价、标准价与结算价分叉、取证 SQL 列名写错的需求或排障。触发词：费用控制重取价、getJieSuanJia、getShouFeiXmJgByCondition、getShouFeiXmTjJlDanJiaList、调价记录、V_GY_SHOUFEITJJL、检查项目多收费、检查自动多了五块钱、结算价不等于标准价、价格被改、保存后价格变了、df-mic-jichufw、FeiyongKzServiceImpl、resolveTiaoJiaDanJia、调价区间边界、调价记录不生效、ksSj/bgSj/jsSj、yuanDanJia、xianDanJia。来源 DFHIS-33322（2026-11-26，广丰区人民医院）。
---

# 费用控制对非药品项目重取价（开单价 ≠ 结算价）

## 适用场景

医生站开立检查/诊疗后，弹窗里是标准价（如 163），保存后或收费处变成另一个价（如 168），且没有多出独立费用行。门诊表现为单价与结算价都被改（168/168），住院表现为标准价不变、只有结算价被改（163/168）。

## 口径（正确做法）

先分清三条取价路径，再判断差异出在哪一条：

1. **生成侧**（BFF 生成费用行）：门诊、住院 BFF 每条检查费用行 结算价 = 标准价 = `sfxm.getDanJia()`，底层 `getShouFeiXmJgKs` 只读价格表 `gy_shoufeixmjg`（按价格体系关联，缺失回落体系 1），**不查调价记录**。未勾胶片（`jiaoPianFbZ!=1`）时 `handleJiaoPianFy` 只决定"是否剔除胶片费用行"，不改单价。
2. **保存前费用控制**（`agg-feiyongkz-service` 的 `FeiyongKzServiceImpl`）：对**非药品项目一律重取价**（除非入参带了不重取价标志 `buChongQuZlJgBz`，由 `xingZhiSx` 第 16 位控制）。`getJieSuanJia` 调 `shouFeiXmApi.getShouFeiXmJgByCondition(项目ID, 价格体系, 发生日期)`：**生效中的调价记录 `V_GY_SHOUFEITJJL` 优先，否则取价格体系单价**。返回值同时写入出参的结算价和 `biaoZhunJia`。
3. **前端回写**：把费用控制返回的结算价覆盖到费用行。
   - 门诊：保存流水线 `generatorSaveMenZhenBl` 提交前调 `StepOfExecuteBatchFeiYongKz → StepOfFeiYongKzBatch`，**结算价与单价都改写**（`mengZhenCommonHelper.js`）。
   - 住院：`save()` 提交前调 `feiYongKzBatch_jianYanJianCha`，**只改结算价、不改单价**（`yiZhuKaiLi/index.vue`）。弹窗内改胶片勾选触发的"仅重算" `shengChengYz(null,23,false)` 走 BFF 重新生成，**不经过保存流水线的费用控制**。
   - 两侧入参默认都不带不重取价标志（门诊仅数据来源为折扣套餐时传 1）。

现场取证的判定表：对同一收费项目查 ① 是否有现价 = 异常值的调价记录、是否仍在生效区间；② 各价格体系单价；③ 主数据对照/胶片行指向。三者分别对应"调价记录生效 / 体系不一致 / 主数据问题"。

诊间支付弹窗金额取自预结算接口返回，不读医生站传入价格；与窗口收费不一致时去预结算服务侧查。

## 缺陷模式（错误做法）

- **把工单"代码"段当根因直接改**：本例工单指向的 `df-mic-lc-menzhen` `ApplicationServiceImpl.processJianCha()` 唯一上层 `autoJiuZhen` 已 `@deprecated since 2022-02-17`，且 `newFy` 先把价格写 0，产不出 163 或 168，住院链路也不经过门诊 mic。工单"现象/代码/数据/诉求"段是分诊补写的分析文本，不是客户原话，先核调用链再动手。
- **按"多了一条 5 元胶片行"排查**：截图是单行 168，没有第二条费用行；多出的钱并进了检查费本行的结算价。
- **只读 BFF 赋价段就下结论"前端/BFF 不改价"**：生成侧确实不改，改价发生在保存前的费用控制（上一轮曾据此误判"门诊保存链不调费用控制"，后更正）。
- **怀疑费用控制返回值与费用行错位**：返回严格按入参分组顺序追加并带 `xuHao`，前端按 `yiZhuFyId === xuHao`（住院）或 `xuHao`（门诊）匹配，此项可直接排除。
- **批量取价带回过期现价**：`getShouFeiXmTjJlDanJiaList` 有生效区间取 `xianDanJia`；无生效区间时，若最后一条调价 `jsSj <= t` 仍取其 `xianDanJia`，再否则取价格表。单条版 `getShouFeiXmTjJlDanJia` 无此回落。修这类问题时先确认线上走的是批量版还是单条版（费用控制 `getJieSuanJia` 走单条版，`getShouFeiXmList` 预取走批量版）。**SP20 已由本 hotfix 修复**，修复后两版共用下面的区间判定。
- **调价区间判定：边界时刻取不到价 / 批量版空指针**（本例首版 `9aacd2648` 被评审打回，`150e644bf` 整改）。场景：改 `VShouFeiTjJlServiceImpl` 的调价取价，或向别的发布线移植该修复。错误做法：把生效区间写成开区间，`time` 恰等于 `ksSj` 或 `bgSj` 时不命中而回落价格表（据整改记录与首版评论稿的开区间写法，未看首版 diff）；批量查询得到的调价列表直接 `stream`（可能为 `null`，且不保证按 `ksSj` 有序）。正确做法（`resolveTiaoJiaDanJia`，单条与批量共用）：
  - 按 `ksSj` 升序遍历当前价格体系的调价记录，命中即返回：`[ksSj, bgSj)`（`!time.before(ksSj) && time.before(bgSj)`）取 `yuanDanJia`；`[bgSj, jsSj)`（`!time.before(bgSj) && time.before(jsSj)`）取 `xianDanJia`。
  - 入口处 `isEmpty(list) || time == null` 直接返回空；每个区间比较前判该区间两端时间非空。
  - 批量版过滤后先内存排序 `Comparator.comparing(V_GY_ShouFeiTjJl::getKsSj, Comparator.nullsLast(Comparator.naturalOrder()))`；批量调价列表为空时用 `Collections.emptyList()`。
  - 未命中一律回落价格表 `gy_shoufeixmjg`：先本价格体系，再体系 1，仍没有抛 `收费项目【名称】的单价1为空`；不向 `DANJIA1` 的调价记录兜底。
  - 单测至少覆盖三类：时间边界点、乱序输入、空时间戳/空集合（本例 5 → 8 项）。
- **用 `_git-cache/<仓>` 当现状代码依据**：缓存可能陈旧（本例缓存里 `ApplicationServiceImpl.java` 仅 1095 行，工单行号在真实分支才对得上），一律以 `code/dongfang/his` 为准。

## 取证 SQL 列名

- **权威映射在实体 javadoc 的 `表名~列名~类型` 注释**（如 `GY_SHOUFEIXMJG~SHOUFEIXMID`、`LCGY_JIANCHAXMSF~JIAOPIANFBZ`）。实体没有 `@Column`，QueryDSL 类编译期生成，仓内也没有命名策略配置——用正则去猜会白跑多轮。
- **真实列名是无下划线全连写**：写成 `shoufeixmid`、`jiuZhenId`、`feiyongxzid` 这类驼峰/下划线形式，现场会报列不存在。
- 价格体系关联链：`gy_feiyongxz.feiyongkzid → gy_feiyongkz.jiagetx`（费用性质自身不带价格体系列）；`zj_jiuzhenxx` 无 `jiagetx`，价格体系在 `mz_yizhu.jiagetx`；住院费用表为 `yz_bingrenyzfy`。
- 没有权威列映射的列（如 `v_gy_shoufeitjjl`、`lcgy_jianchaxmsf` 的加收类型/主项），取证 SQL 用 `select *` 或不引用。
- 自动核对脚本会把多表连接语句的别名误报为列问题，结果需人工复核。

## 交付纪律

- 写文件后必须回读校验；长内容分段写。本例曾两次写出损坏内容，并把 SQL 写到了不存在的 `DFHIS-10000` 目录。
- 只有动作真正成功后才能在记录里写"已上传 / 已评论"。
- 云效评论提交前把 `### ` 标题行改成纯文本加粗段落：`markdown_comment_to_html.py` 不转换标题，`###` 会原样留在评论里（评论只能创建不能更新）。
- SP20 目标分支为 `origin/release_2.15.3_SP20_261013`（先例 DFHIS-33322 同目录工单 `DFHIS-33236`）。`df-agg-service` 是九合一新仓（2026-10-12 起始），远端无 SP20 分支；SP20 线上费用控制代码在 `cw/df-agg-feiyongkz`（`5ff0bdd`），改费用控制前先核对两仓代码是否一致。
- 本例修复落点 `df-mic-jichufw`，分支 `hotfix-DFHIS-33322`，提交 `9aacd2648` → `150e644bf`（评审整改：区间边界改左闭右开＋批量空集合/排序防御），定向 JUnit 8/8（Gradle 6.8.3 / JDK 1.8.0_504）。`yunxiao-comment-fix.md` 把区间写作 `(ksSj, bgSj)`，以代码的左闭右开为准。

## 证据等级

仅依据任务记录 `~/workspace/yunxiao/DFHIS-33322/CONTINUITY.md`（更新时间 2026-11-26 10:35）及其指向的源码行号与 `PRD_AND_CODE_ANALYSIS.md`；首轮沉淀（08:50 记录）未重读源码、未跑测试，10:34 复评已按整改后源码 `VShouFeiTjJlServiceImpl.java:39-160` 与 `PRD_AND_CODE_ANALYSIS.md` §6.3 核对取价口径，未读单测文件、未看首版 `9aacd2648` 的 diff。记录正文"当前阻断点：待现场数据"一节早于头部"已交付修复"，以头部和 `PRD_AND_CODE_ANALYSIS.md` §1 为准。提交 `9aacd2648` 的具体改动行未在记录中展开，"修复的是批量取价带回过期现价"是按记录推断——10:34 复评后作废：改动内容已展开，见「缺陷模式」调价区间判定一条。现场发版后的复测结果未回读。
