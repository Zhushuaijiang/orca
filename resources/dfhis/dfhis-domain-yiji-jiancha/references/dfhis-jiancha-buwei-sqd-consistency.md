---
name: dfhis-jiancha-buwei-sqd-consistency
description: 处理 DFHIS 病区/门诊医生站“检查医嘱选多个部位后删除部分部位，提交的检查申请单仍显示全部部位/项目”类缺陷时使用。覆盖 jianChaSqdArr 与医嘱组不同步的根因链、删除后重算请求被 catch 吞掉、重算请求 yiZhuFl 硬编码走错策略（v2 根因）、后端 saveJianChaSqd 不校验项目、部位收费项已作废导致重算失败、以及前端回滚/后端跳过作废项/提交前一致性校验的取舍，含 2026-10-29 重开轮“一致性校验误拦正常删除提交、无作废数据时申请单仍陈旧”的证据与定性方法、SP19 移植差异（无手工成组/dqyzztdic 保留）。触发词：删除部位申请单还在、申请单显示全部检查、检查申请单残留、收费项目已作废、generateZhuYuanYiZhu、jianChaSqdArr、shengChengYz、getJianChaSqdByYiZhuBhList、申请单与医嘱一致性校验、一致性校验误拦、JianChaYiZhuUnionStrategy、删除组长、头组、组长医嘱被删、空壳医嘱、paiXuYiZhu、reelectHeadlessGroupMain、recomputeJianChaYiZhu、xiangMuId 为空、yiZhuFl 硬编码。
---

# 检查医嘱删除部位后申请单残留

## 业务契约

- 一次开立多个检查部位 = 同一计价项目下多条检查医嘱，共用/合并一张检查申请单。
- 删除任一部位后提交，申请单项目集合必须与**剩余医嘱**严格一致；打印、检查科室执行、收费都以申请单为准。
- 检查医嘱（`yiZhu`）本身通常是对的，错的只有 `YJ_JianChaSqd` 及其项目明细（`YJ_JIANCHASQDXM`）。

## 根因链（DFHIS-32915 实证）

1. 选部位 → `generateZhuYuanYiZhu` 生成医嘱/费用/申请单，响应覆盖前端 `jianChaSqdArr`。
2. 删除一行 → 前端先本地删医嘱与费用；组内无剩余才移除对应 SQD；随后调 `shengChengYz(null, 23, true)` 让后端按剩余医嘱重算。
   - **重算请求硬编码坑（v2 根因）**：旧版重算分支曾写成 `yiZhuFl: xm ? yiZhuFl : '1'`——删除部位时 `xm=null`，实际发出 `yiZhuFl=1`（非检查 23）+ `xiangMuId=null`，后端走错策略后原样回显旧申请单，前端还以为重算成功。正确口径：重算请求**恒传检查类 yiZhuFl**，不得让 `yiZhuFl` 依赖 `xm` 是否为空；后端 `JianChaYiZhuStrategy` 对 `xiangMuId` 空白的重算请求走 `recomputeJianChaYiZhu` 分支，不回显上行 SQD。
3. **重算抛错被 `catch` 吞掉**（修复前 `mixins/model.js:259-262`；修复后 `_runShengChengYzQueue` 返回 `{ok:false}`），函数仍 resolve，`jianChaSqdArr` 保持删除前的旧申请单。
4. 提交时 `jianChaSqds: this.jianChaSqdArr` 原样上行；后端 `JianChaYiZhuStrategy.process` 只按医嘱号过滤后 `saveJianChaSqd`，不校验申请单项目是否属于同组医嘱。
5. 结果：界面剩一个部位、医嘱剩一个部位，申请单落库两个项目。

重算报错的常见触发点是**院方基础数据**：部位对应住院收费项目已作废，`BaseJianChaYiZhuStrategy.newJianChaFeiYong`（581 起，校验在 604-607）直接抛
“检查项目收费对应的X线计算机体层（CT成像）已作废,此检查无法开立”。注意 `createJianChaFeiYong`（495 起）是另一条不带该作废校验的重载，别改错方法。

## 代码地图（先在目标分支重新核对行号）

| 层 | 仓库/文件 | 位置 | 作用 |
| --- | --- | --- | --- |
| 前端 | `df-web-zhuyuanysz/src/pages/jianYanJianCha/index.vue` | — | 检查分类弹窗（`title="检查分类"`） |
| 前端 | `.../components/jianChaJianYanYz.vue` | `_deleteYiZhuCore` ~1334-1360 | 本地删除 + 触发重算 |
| 前端 | 同上 | `jianYanJcConfirm` ~1493-1543 | 提交 `jianChaSqds: this.jianChaSqdArr` |
| 前端 | `.../mixins/model.js` | `shengChengYz` ~187/210-266，catch 259-262 | 生成/重算并覆盖 SQD，异常被吞 |
| 后端 | `df-bff-lingchuangzy/.../JianChaYiZhuStrategy.java` | `process` 66-90 | 按 `yiZhuBh` 过滤后保存 SQD，无一致性校验 |
| 后端 | `.../zhuyuanyizhu/BaseJianChaYiZhuStrategy.java` | `newJianChaFeiYong` 581-617（作废校验 604-607），`filterZuoFeiShouFeiXm` 637-655 | 收费项作废即抛错；修法 B 在此过滤候选 |
| 门诊同构 | `df-bff-lingchuangmz/.../BaseMenZhenJianChaYiZhuStrategy.java` | 同名方法 | “门诊住院都要改”时一并评估 |

接口：`winbff-linchuangzy/bingRenYz/generateZhuYuanYiZhu`（错误弹窗“请求地址”可直接佐证）。
页面归属先按 `index.vue` 的 import 链确认，不要因弹窗同名就改到 `df-web-menzhenysz`。

## 三种修法取舍（按现场能否真正完成“删一个部位”选）

| 方案 | 做法 | 代价 | 后果 |
| --- | --- | --- | --- |
| A 只修一致性 | 重算失败回滚删除 + 提示，作废收费项报院方维护 | 最小 | 收费项修好前现场仍删不掉部位，但不再产生错申请单 |
| B 一致性 + 后端跳过作废项（32915 选此） | 挑选部位费用时跳过已作废收费项目，**仅当仍有有效候选**；无有效候选保留原报错 | 改所有院区检查计费校验，需大范围回归 | 现场能正常重算提交 |
| C 前端本地裁剪申请单 | 重算失败仍按剩余医嘱裁项目后提交 | 小 | 费用未经后端规则重算，金额可能不一致，不推荐 |

配套决策（32915 全选）：删除失败**回滚已删除行并提示**；提交入口**仅前端校验 + 后端加日志**，不在后端保存入口加硬校验（避免影响所有院区所有检查申请单保存入口）。

## 实施要点

- `shengChengYz` 必须把成功/失败结果返回给删除流程，不能只在内部 `catch` 后 `console`。32915 的落点是 `_runShengChengYzQueue` 逐任务 resolve `{ok:true}` / `{ok:false,error}`，把 resolve 从 `finally` 移进 try/catch。
- 回滚要同时恢复医嘱行、费用行与 `jianChaSqdArr`，保证界面与提交数据一致；只恢复界面不恢复费用仍会错账。
- **删组长重选后失败的回滚**（2026-11-19 SP20 合并审核，DFHIS-32915）。`reelectGroupMainAfterDelete` 原地改写幸存行的 `zuHao`，数组引用或浅拷贝会保留已改写的行，按组长行是否存在也无法推回原组号。重选前按 `yiZhuId` 单独保存每行原 `zuHao`，`shengChengYz` 返回 `{ok:false}` 时先恢复组号，再恢复列表和当前医嘱。验证应先删除组长并完成重选，再让重算失败，断言原组长及成员组号恢复、旧申请单仍与原组匹配。修复 `79fca76` 已用回滚模拟和相关 Node 定向测试验证。
- 后端跳过作废项时只改“候选集过滤”，不要放宽“全部候选都作废”的报错，否则会静默生成零费用申请单。
- **申请单有效性只按医嘱 ID 匹配**：`mergeJianChaSqdList`/`isJianChaSqdStillValid` 判旧申请单是否还有效时，只能对申请单 `yiZhuBh` 与**现存医嘱 `yiZhuId` 集合**比对，并采用「新单优先 + 旧单仅保留仍有效项」；任何按 `zuHao` 残留值兜底保留旧单的写法都会把已删组长的申请单误判有效（见下节头组缺陷）。
- **删除组长后必须双侧重选组长**：前端 `utils/yiZhuGroup.js` 的 `reelectGroupMainAfterDelete` 与后端 `JianChaYiZhuUnionStrategy.reelectHeadlessGroupMain`（重算入口归一化兜底）都要在——旧前端包（随 RC 节奏更新的静态包）发到后端归一化前时，单靠前端修救不了旧包用户。
- **`paiXuYiZhu` 不得用空 DTO 当"未找到组长"占位**：`first = new DTO_YZ_BingRenYz()` 会让 `first != null` 恒真、把空壳医嘱塞进响应，下游胶片费过滤 `getYiZhuFyList().stream()` 直接 NPE；只在真正找到组长时置顶，找不到就不动序，并给胶片费过滤加 `yiZhuFyList` 判空守卫。
- **一致性比对的类型口径**：`jianChaSqdConsistency` 用 `yiZhuId === yiZhuBh` 严格相等比对，后端回传 number、本地行 string（或反之）时会漏配；已知残留风险是组数匹配走 `zuHao===yiZhuBh` 兜底仍能判 stale，但 `jianChaSqdXms` 为空时无法判定只能放行。新写或复用该校验时先把两侧归一为 String 再比对。
- 不改接口契约、不加参数开关、不调整计价规则本身。
- 作废行名称全空时，按名过滤的新实现会返回空费用而不报错（旧实现会把作废行也计费）。属脏数据口径差异，改动时要明确取舍并在测试里锁住。

## 提交前一致性校验的入口边界（DFHIS-32915 实证）

一致性校验只能拦住“申请单带项目明细”的入口，落地前先逐入口核对：

- **编辑既有检查医嘱路径不生效**：`pages/jianYanJianCha/index.vue` 编辑入口调 `getJianChaSqdByYiZhuBhList`，后端 `JianChaSqdServiceImpl` 只 `listConverter + populateSqdNr`，仓储 `selectFrom(jianChaSqd)` **没有 join 申请单项目表**，返回的申请单不含 `jianChaSqdXms`。工具类通常在明细缺失时放行，于是“编辑 → 删部位 → 重算失败 → 提交”这条最贴近现场描述的路径不会被拦截，只能靠重算失败回滚兜底。要真正覆盖，需改用能带出项目明细的查询或在提交前强制重算一次；不要在报告里宣称该路径已校验。
- **医嘱套餐入口必须跳过**：`openSource === 'yiZhuTc'` 提交时不上报本地申请单，由后端按医嘱重新生成，套用一致性校验会误拦。
- **字段口径**：申请单项目 `jianChaSqdXms[].yiZhuBh` = 医嘱 `yiZhuId`；同组医嘱 `zuHao` 默认 = `yiZhuId`，成组后统一为父医嘱 ID。`zuHao === 申请单.yiZhuBh` 只有在**组长仍在**时才能统计组内医嘱数；组长已删（头组）时恒为 0，会误拦正常提交，见下节"头组三连锁缺陷"。明细缺失或 `yiZhuBh` 为空的脏数据应放行而不是误拦。
- **回滚快照要覆盖 `currentYiZhu`**：只恢复医嘱/费用/申请单三个数组不够；32915 漏恢复 `currentYiZhu`（删除前被重置），失败后右侧申请单区变空，虽不阻断但体验缺陷。

## 头组（组长医嘱已删）三连锁缺陷（DFHIS-32915 重开轮三，2026-11-04）

场景：成组检查医嘱中删除**组长**（`yiZhuId == zuHao` 那条，主医嘱）后，前端不做重排，剩余行 `zuHao` 仍指向已删医嘱 ID，形成组内无 `yiZhuId == zuHao` 成员的"头组"；再点提交/重算即触发三处连锁缺陷。

**错误做法（三处都是"用组号/占位对象糊过去"）**：
1. 前端一致性守门按 `sqd.yiZhuBh === row.zuHao` 数组成员 → 头组恒计数 0，正常的"删一个部位"被误拦，报"申请单与医嘱不一致"。
2. 后端 `BaseJianChaYiZhuStrategy.paiXuYiZhu` 用 `first = new DTO_YZ_BingRenYz()` 当初始值，`if (first != null)` 恒真，头组时把**空壳医嘱**塞进重算响应；空壳 `yiZhuFyList == null`，随后 `handleJiaoPianFy` 胶片费过滤 `getYiZhuFyList().stream()` 抛 NPE，前端只显示"服务端错误"。
3. `isJianChaSqdStillValid` 保留 `bh == zuHao` 兜底 → 被删组长那张旧申请单 `bh` 恰等于残留组号，被判定有效并原样回传，界面仍显示已删部位。

**正确做法**：
- 后端在重算入口 `JianChaYiZhuStrategy.recomputeJianChaYiZhu` 先做头组归一化：`JianChaYiZhuUnionStrategy.reelectHeadlessGroupMain(resultYiZhuList)`，重选剩余首行为组长、组号改为该行医嘱 ID 并随响应回传。
- 申请单有效性**只按医嘱 ID 匹配**，删除 `zuHao` 兜底：组号本就恒等于组长医嘱 ID，组长在场时 ID 匹配已覆盖；组长不在，其申请单必须失效。
- `paiXuYiZhu` 只在真正找到组长时置顶，不补空壳；胶片费过滤加 `yiZhuFyList` 判空守卫。
- 前端删除行同口径重选组长：`utils/yiZhuGroup.js` 的 `reelectGroupMainAfterDelete(rows, deletedRow)`，再接原有 `shengChengYz(null, 23, true)` 重算。
- 后端归一化是兜底：152 前端是随 RC 节奏更新的静态包，旧前端包也必须能过守门，不能只靠前端修。

**验证**：报文级重放重开评论里的原始请求体（见 `dfhis-reopen-lessons` 教训 12），断言 6 项——响应医嘱无空壳行、无 NPE、剩余组 `zuHao == 新组长 yiZhuId`、申请单只剩剩余项目 / 删完为空、旧组长申请单不再出现、`yiZhuFl=23` 命中检查后端。

## 验证

- 前端：`node --test tests/jianYanJianCha/jianChaSqdConsistency.test.js`（覆盖删除后 SQD 与医嘱组一致、重算失败回滚 两个分支）。
- 后端：`./gradlew test --tests <JianChaYiZhuStrategy 测试类>`；本机无 JDK 时用 Docker（本地镜像 `gradle:6.8-jdk11`，挂载宿主 `~/.gradle` 复用缓存），worktree 场景加 `-x generateGitProperties`，`--offline` 遇 SNAPSHOT 动态依赖会失败，先在线。
- 基线与改动后都要跑：未删除部位的正常多部位开立不受影响；门诊/住院两个 BFF 若都改了，两端各跑聚焦测试。
- 无现场环境时，UI 验收只能声明“代码与本地门禁通过”，不要声称运行态已验证。

## 关联

- 检查成组/拆组与多申请单规则：`dfhis-inspection-order-grouping`。
- 申请单打印纸张/打印链路：`dfhis-jiancha-sqd-paper-size`、`dfhis-jianchasqd-print-chain`。
- 住院医嘱开立：`dfhis-yizhu-kaili`；前端测试：`dfhis-frontend-unit-test-guide`；Java 测试：`dfhis-java-unit-test-guide`。

## 事故来源

DFHIS-32915（2026-10-27，河南息县人民医院，病区医生站）。归档 `/Users/jianzhu/workspace/yunxiao/DFHIS-32915/`：决策台账 D1/D2/D3 见 `PRD_AND_CODE_ANALYSIS.md`，实施与验证证据见 `EVIDENCE.md`，独立测试结论见 `test-report.md`（编辑入口缺口即出自该报告）。落地文件：前端 `src/pages/jianYanJianCha/utils/jianChaSqdConsistency.js` 与 `tests/jianYanJianCha/jianChaSqdConsistency.test.js`；后端 `BaseJianChaYiZhuStrategy.filterZuoFeiShouFeiXm` 与 `ZuoFeiShouFeiXmFilterTest`。

## SP19 移植备忘（2026-11-19）

同一缺陷修复合入 `release_2.15.3_SP19_tag_260830` 时的已知差异与落点：

- SP19 无手工成组特性：cherry-pick 冲突时**剔除 `manualJianChaGroup` 及 `groupSelectedJianCha/splitSelectedJianCha` 相关 import**（该文件/功能在 SP19 不存在）；同时**保留 `dqyzztdic`**（SP19 ~1482 行仍在用），并剔除 RC 世系带入的噪音 import `getUserInfo/saveZuTaoGuiZe/jianYanHuChiJiaoYan`（`jianYanHuChiJiaoYan.js` 在 SP19 缺失）。
- 前端落点：`_deleteYiZhuCore` 快照 `yuanYiZhuTableData/yuanFeiYongTableData/yuanJianChaSqdArr` + `currentYiZhu`，`shengChengResult.ok === false` 时全量回滚 + 报错返回；`jianYanJcConfirm` 前置 `checkJianChaSqdConsistency`（`openSource === 'yiZhuTc'` 跳过）；`mixins/model.js` 的 `yiZhuFl` 恒传。
- 后端落点：`recomputeJianChaYiZhu`（`xiangMuId` 空白分支）、`mergeJianChaSqdList` 新单优先/旧单仅有效项、`reelectHeadlessGroupMain`、`filterZuoFeiShouFeiXm`、`paiXuYiZhu` 不补空壳。
- SP19 提交映射：FE `222171b8a→6ba0cef7d`、`f6ed77549→bfa718934`、`3cb290210→4ffb0cc7a`；BE `7550c2c1→f8220b36`、`530a6e9c→aff1f805`、`dad49440→e0d3198f`、`a2447a13→3318e151`、`79b2613c→d2692000`（合并提交 `f79dd781` 与重复补丁 `aadc35a4` 剔除）。
- 后端测试在 Docker `gradle:6.8-jdk11` 跑 `ZuoFeiShouFeiXmFilterTest/JianChaSqdMergeTest/JianChaJiaoPianFyGuardTest` 通过。
