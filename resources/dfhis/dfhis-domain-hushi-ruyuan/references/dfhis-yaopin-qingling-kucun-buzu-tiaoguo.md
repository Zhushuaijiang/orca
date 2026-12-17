---
name: dfhis-yaopin-qingling-kucun-buzu-tiaoguo
description: 病区护士站「药品请领 → 药品明细」点【请领】遇库存不足时的拦截与跳过口径（DFHIS-33516 南阳南石）。用于缺货药品想跳过去、继续请领其余药品，点请领只提示第一条缺货就返回，缺货药品拆散成组输液或同医嘱被部分提交，全部缺货仍发起请领，冻结校验空引用，参数「医嘱处理_药品库存不足时请领控制类型」不知在哪判或不生效，医嘱处理／医嘱复核弹窗要同口径。覆盖 kucunbz 标志、kuCunBuZuFilter 纯函数（豁免项、整组 zuHao＋同医嘱 yiZhuId 原子跳过、同组受牵连标注、患者＋床位＋药品去重汇总）、三入口共用组件 YaoPinMingXi.vue、后端按 yiZhuIds→zuHao 事务执行、独立评审 3 项 P0／5 项 P1 返工点（汇总模式漏拦、冻结校验 fail-closed、请领并发重入、弹窗挂 body）、16.1 合线与共享环境零写库验证配方。DFHIS-33577 扩展确认后异步标记缺药（`YZ_BINGRENYZ.FAYAOZT='5'`）、全缺货确认与取消分流、组件销毁按取消结算、直接缺货与连带跳过区分、同药多医嘱 ID 保留、后端批量 IN 排序防锁序与发药后状态恢复链。触发词：请领库存不足、缺货跳过、库存不足不能请领、跳过缺货药品、同组药品一并跳过、无其他可请领药品、缺药标志、faYaoZt=5、insufficientYiZhuIds、updateFaYaoZtByYiZhuIdList、kucunbz、kucunbzXx、kuCunBzIsQl、partitionQingLingByKuCun、kuCunBuZuFilter、YaoPinMingXi、药品请领弹窗、请领控制类型、医嘱处理_药品库存不足时请领控制类型。
---

# 药品请领库存不足：整组跳过后继续请领

> **状态**：DFHIS-33516 已交付并交接 `开发测试`；首版 `6d872f85` 被独立 Code Review 清出 3 项 P0、5 项 P1、2 项 P2，返工修复 `38070ab46` 后已合入 16.1（`RC_2.16.1_250514` `a9b41cce8`，2026-12-10，钉钉已通知）。15.3 与南阳南石客户线未合，未做真实药房库存的实单回归。返工点见对应小节，证据边界见文末。

## 场景

护士在病区护士站「药品请领 → 药品明细」勾选多位患者的药品点【请领】。参数 `医嘱处理_药品库存不足时请领控制类型` 为 `1`（缺省值；`0=不判断库存 / 1=库存不足不能请领`）时，原逻辑遇到**第一条**缺货药品就提示并整个返回，其余有库存的药品也请领不了；医院要求把缺货的跳过去，继续请领其余药品，缺货的留在界面上下次再请领。

## 链路事实

- 路由与组件：`df-web-main` `apps.prod.js` → `df-web-zhuyuanhsz` → `YaoPinQingLing/index.vue` → `YaoPinMingXi.vue`。**医嘱处理（`YiZhuGuanLiVxe`）与医嘱复核（`daiFuHe`）的请领弹窗共用这一个组件**，改它三处入口同时生效，不要只改其中一个入口。
- 后端 `df-agg-zhuyuanyz` `YaoPinQlServiceImpl.yaoPinQingLingZhiXingV3` 按 `yiZhuIds` 分组、按 `zuHao` 事务执行。DFHIS-33516 的跳过逻辑本身只改前端，不动后端、`df-his-api` 与参数；DFHIS-33577 需要在请领确认后回写医嘱发药状态，另改 `df-mic-lc-zhuyuan`，不要套用「这类需求永远纯前端」。
- 行上的缺货标志：`kucunbz === 1` 表示库存不足，`kucunbzXx` 是原因文案；`lingYaoFsId` 是领药方式（`1` 基数药、`3` 自备药、`4` 嘱托药）。

## 错误做法 → 正确做法

1. **循环里遇到第一条缺货就 `return`**。正确：先对**全部勾选行**做一次纯函数划分（可请领／被跳过），再决定弹窗分支，弹窗一次列全所有缺货药品。
2. **只跳过缺货的那一行**。同组输液的其他药品、同一医嘱跨天的多条明细会被单独提交，拆散成组或把残缺医嘱传给后端。正确：以缺货行的 `zuHao` 与 `yiZhuId` 为种子做传递闭包——同组、同医嘱的全部明细一起跳过（无组号也无医嘱号的行按 `shenQingDId` 只跳自己）；被牵连的同组其他药品在提示里标「（同组药品一并跳过）」。
3. **豁免项也参与库存判断**。基数药、自备药、嘱托药与申请数量 ≤ 0 的行（退药）保持既有豁免，不拦截也不参与跳过扩散。
4. **参数不是 `1` 仍弹窗**。`String(参数值) !== '1'` 时原样放行、不弹窗；浏览器侧切参后要新建 `BrowserContext` 或清 `window.db.tb_canshu`，否则读的是 10 小时本地缓存（见 `dfhis-canshu-getlist-cache`）。
5. **全部缺货还去调冻结校验或发空请领**。全部缺货时弹窗只给「确定」一个按钮，点完直接结束，冻结校验与请领接口调用次数都应为 0。
6. **冻结校验拿全部勾选患者的住院 ID 去调**。跳过缺货后，只用**剩余可请领药品**对应的患者住院 ID 集合调冻结校验；`yiZhuList.find` 取结果要防空（找不到时是 `undefined`，直接读属性会抛错，该单顺带修掉）。
7. **请领成功后刷新列表把缺货药品刷没**。正确：请领完成后刷新，缺货药品及其同组溶媒继续留在待请领明细里。

## 纯函数 `kuCunBuZuFilter.js`（可直接写 Node 单测）

路径 `src/pages/YaoPinQingLing/components/kuCunBuZuFilter.js`，不依赖 Vuex 与组件实例。

- `isKuCunExemptItem(item)`：豁免判断（空对象视为豁免）。
- `isKuCunInsufficientItem(item)`：未豁免且 `Number(kucunbz) === 1`。
- `partitionQingLingByKuCun(selection, kuCunBzIsQl)` → `{ validItems, skippedItems, skippedRowKeys, insufficientYiZhuIds, insufficientSummary }`；`insufficientYiZhuIds` 从直接缺货明细提取、清洗并去重。汇总按「患者＋床位（`dangQianCwBm`）＋药品＋规格＋价格 ID＋药房」去重，避免长期医嘱跨天多条刷屏，保留首次出现顺序；展示汇总不能反向当作医嘱 ID 集合。
- `formatInsufficientLine(entry)`：提示行＝床位（自动补「床」字）＋姓名＋药品名＋（库存不足原因）＋（同组药品一并跳过）。
- `buildKuCunBuZuDialogContent(partitionResult)`：标题与脚注。部分缺货：「以上药品库存不足，已取消请领，其他药品继续请领」；全部缺货：「以上药品库存不足，已取消请领，无其他可请领药品」。

## 确认后异步标记缺药（DFHIS-33577，已交付开发测试；实库闭环待验）

**场景**：护士请领遇到库存不足并点【确定】后，医生站医嘱列表「其他」列要显示「缺药」，而不是继续沿用上一次「已发药」。对应字段是 `YZ_BINGRENYZ.FAYAOZT`，`FaYaoZtEnum.QUE_YAO='5'`；不是 `YiZhuDangQianZtEnum.QUE_YAO='13'`，也不是执行记录里的其他缺药编码。

1. **错误：弹窗仍只返回 boolean**。全部缺货时「确定后结束」和「取消／关闭」都可能表现为 `false`，无法决定是否标缺药。**正确**：返回 `{ confirmed, shouldContinue }`；`confirmed=true` 时无论全缺还是部分缺都标记缺药，`shouldContinue` 只决定是否继续请领剩余药品。取消、右上角关闭、ESC 均为 `confirmed=false`，不标缺药、不请领。
2. **错误：把全部 `skippedItems` 或汇总展示行拿去更新**。这会把有库存但被同组连带跳过的溶媒误标缺药，也会在跨天展示合并后漏掉同药的其他 `yiZhuId`。**正确**：只从内部 `directInsufficient` 原始明细提取全部非空 `yiZhuId` 并去重，展示去重与写库 ID 集合分开维护。
3. **错误：`await` 缺药标记接口后才继续请领，或失败未捕获**。辅助状态写入慢／失败会卡住主流程。**正确**：确认后用 `Promise.resolve().then(...).catch(...)` 触发，API 配 `showError:false`；全缺货标完后直接结束，部分缺货不等辅助请求就继续取消跳过行、冻结校验和请领。
4. **后端边界**：`df-mic-lc-zhuyuan` 新增 `POST /lc-zhuyuan/bingRenYz/updateFaYaoZtByYiZhuIdList`，服务层校验 `FaYaoZtEnum`、清洗去重，空集合返回 0；QueryDSL 按 500 条分批更新并置于事务中。不要额外限制原状态必须是空或待发药，本需求允许把上次 `2（已发药）` 覆盖为 `5（缺药）`。后续真实药房发药消息在 `BingRenYzListener` 中满足 `faYaoBz=1 && jiaoYiLx>0` 时会写回 `'2'`，无需新增定时复位。

5. **错误：弹窗 Promise 只处理按钮与关闭，组件销毁时让调用方一直等待，或把销毁误当确认**。正确：`beforeDestroy` 若仍持有 `kuCunBuZuResolve`，先清空引用，再 `resolve({ confirmed:false, shouldContinue:false })`；销毁与取消、右上角关闭、ESC 一样安全中止，不标缺药、不做冻结校验、不请领。回归要先让 `qingLing()` 停在弹窗 Promise，再真实执行 `beforeDestroy` 并等待原 Promise，断言 resolver 已清空且两个写接口均为 0 次。
6. **错误：分批 `IN` 更新直接沿上游 ID 顺序执行**。并发事务更新同一批行而输入顺序不同，可能形成交叉锁等待。正确：后端先 `trim -> distinct -> sorted`，再按 500 条分片；清洗后为空直接返回 0。DFHIS-33577 复审补了 502 个倒序 ID 的分片断言，证明排序与 500＋2 分批；该单测不证明数据库并发锁行为，不得写成已做并发压测。

## 移植与合线

- 该单自述 `RC_2.16.1_250514`／`release_2.15.3_250515`／`release_2.15.3_260413_hnns`（南阳南石客户线）三线 `qingLing()` 逻辑一致；合线前仍须逐线比对 `YaoPinMingXi.vue` 的 `qingLing()`，不要只信自述，流程见 `his-release-merge`。
- 测试 `tests/unit/yaoPinQingLingKuCunBuZu.spec.js` 随改动同批移植。
- 16.1 已落：`RC_2.16.1_250514` `1d4903b11..a9b41cce8`（零冲突，零上下文 patch-id 精确匹配）。
- DFHIS-33577 双仓各两条 feature 提交已合 16.1：后端 `59d87b1e`＋`44a89385`，前端 `98c84354`＋`aaf91374`。后续合 `release_2.15.3_250515` 或 SP20 时，前端必须先合 DFHIS-33516 的 `kuCunBuZuFilter` 与库存不足弹窗基础实现，再合本单；不能把只适用于 16.1 的整段 diff 直接套到缺前置的线。

## 独立评审返工点（首版 `6d872f85` → review-fix `38070ab46`）

首版功能跑通，但被独立 Code Review 打回 3 项 P0、5 项 P1、2 项 P2。做同类「弹窗汇总＋拦截＋继续提交」的请领改动时，评审逐条对照：

- **P0 汇总模式漏拦**：`huiZongBz=true`（药品汇总视图）的请领入口没接库存不足判断，等于该形态下参数不生效。拦截必须覆盖组件内每一种请领形态，不能只改默认列表的那一个按钮。
- **P0 冻结校验 fail-open**：冻结校验接口抛错被 `catch` 吞掉后仍继续请领。校验类接口失败要 fail-closed——提示并中止，不放行。
- **P0 UI 规范**：弹窗行高不是 22px、字体色不是 `#1A1A1A`，过不了 `ui-spec-review` 增量门禁。
- **P1 并发重入**：连点「请领」会叠出多个弹窗、发多次提交。`qingLing` 加并发重入锁，提交按钮 `qlSubmitLoading` 加 500ms 防抖；`queryDatas` 刷新时关掉陈旧弹窗。
- **P1 去重键与同组牵连判定**：汇总去重要细化到规格＋药房并展示药房名，否则不同规格或不同药房的缺货被并成一行；同组牵连要精确判定。
- **P1 数据防御**：`shenQingSl` 空值防御；外配药（`lingYaoFsId='10'`）的口径；缺 `zuHao` 时的展开；删掉死代码。
- **P1 弹窗挂载与收尾**：嵌套 `<df-dialog>` 补 `append-to-body`；`deselectSkippedRows` 要 `await $nextTick` 再取消勾选，并加异常兜底，否则「确定」后缺货行仍处于勾选态。

返工点的具体代码评审未重读，以上按该单 `CONTINUITY.md` 的返工清单整理。

## 验证配方

- 单测：先写红测证明旧逻辑「首条缺货即返回」，再改绿；纯函数与 Vuex store 不放同一模块（见 `dfhis-frontend-unit-test-guide`）。
- 浏览器（共享环境零写库）：真实门户挂本地 `dist`，`page.route` 注入脱敏合成明细并拦截冻结校验与请领提交两个接口，断言三场景——部分缺货点取消（两接口 0 次）、部分缺货点确定（冻结校验只带剩余患者、请领只提交剩余医嘱、刷新后缺货仍在）、全部缺货（单按钮、两接口 0 次）。
- DFHIS-33577 单测另须覆盖：全缺货「确定」标记但不请领、取消／关闭／ESC 不标记，辅助请求挂起或拒绝均不阻断部分缺货主请领，同药多 `yiZhuId` 全保留、连带跳过溶媒不标记，以及后端 501 条拆成 500＋1、非法状态拒绝。共享环境浏览器拦截辅助更新与请领两个写接口，只核 payload；真实状态回写与发药后恢复仍须到已部署测试环境验收，医生站标签可用注入 `faYaoZt='5'/'2'` 的合成医嘱先行验证。
- **错误：只断言辅助更新与主请领「都调用了」就宣称非阻塞**。两个串行请求也能通过这种断言。正确：分别记录辅助请求开始、主请领开始、辅助请求完成时间，证明主请领在辅助请求完成前已启动；DFHIS-33577 的 16.1 合入版实测主请领比辅助请求完成早 957ms，并以 HTTP 500 场景核对静默容错后主请领仍继续。
- **契约测试别只 mock 组件里的 API 函数**。前端另用 `jest.isolateModules` 直接 mock `@/apis/index.js`，核真实 API 模块的 URL、`faYaoZt` query、ID 数组 body 与 `showError:false`。后端直接调用 Controller 方法不会触发 Bean Validation，还须反射核类级 `@Validated`、body 的 `@RequestBody/@Size(min=1)` 和状态参数的 `@RequestParam/@NotBlank`；这些反射断言证明契约存在，不等于已经发起真实 Web 请求验证 400 响应。

## 证据边界

- 技能评审直读：工位 `kuCunBuZuFilter.js` 全文、`CONTINUITY.md` 与 `delivery-comment.md` 全文、工位 reflog 的 `commit:` 行。
- 该单自述、未复跑：Jest 3 套件 18/18、ESLint 0 error、`vue-cli-service build` 通过、E2E 三场景通过（`evidence/e2e-result.json`，本地静态资源命中 23 次、实读参数为 `1`）、三发布线 `qingLing()` 一致、后端按 `yiZhuIds`→`zuHao` 事务执行、`YaoPinMingXi.vue` 内对纯函数的接线细节。
- 云效交付评论、附件与状态流转为该单自述（工单目录有评论与字段回写的回执件，评审未打开核对）。
- 返工后数字（该单 `CONTINUITY.md` 自述，评审未复跑、未重读返工后的工位源码）：聚焦 3 套件 25/25；全仓 62/63（780/787），唯一失败 `yiZhuBianGeng33136.spec.js` 是 16.1 基线既有无关测试，判新增失败时先对照；`ui-spec-review` 增量门禁新增违例 0；Node 18.x 加 `NODE_OPTIONS=--openssl-legacy-provider` 生产构建通过；E2E v2 4 场景通过（`evidence/e2e-result-v2.json`）。
- 交付评论 `24941684` 仍写「Jest 18 项」——评论发在返工之前，没有随 review-fix 重发；引用测试数以 `CONTINUITY.md` 为准。
- 字段回写脚本报 `verification` 对应项为 false，是该单自述的「未触碰空字段比较误报」，独立只读回读确认实际值为空（同 `completion-fields` 脚本校验误报）。
- 待办：目标环境发版后用真实药房库存与发药流程做一次实单回归；15.3 与南阳南石客户线未合。
- DFHIS-33577 最终 feature 为后端 `d01a26ba`→`d860db47`、前端 `e58fe39b`→`f516144d`。2026-12-14 复审直读双工位 reflog、前后端最终源码与测试源码、`CONTINUITY.md` 和 `evidence/verify-16.1-e2e.json`：续修已落实批量 ID 排序、组件销毁按取消结算、空 ID 短路与 API／Controller 契约断言；16.1 合入版 E2E 结果为 `PASS`，护士站四场景、医生站合成医嘱标签和 957ms 非阻塞时差均有原始结果件。工单另记录后端 7/7＋7/7、前端聚焦 22/22、16.1 全量 68/69 套件 852/859（唯一失败为既有无关套件）、构建、远端 SHA 回读与云效／钉钉回写，本评审未复跑或独立回读远端。真实 PostgreSQL 的 `fayaozt='5'` 写入、病区医生站实时刷新及药房发药恢复 `'2'` 仍待部署后验收；15.3／SP20 尚未合入。

## 关联

- 请领列表、请领弹窗竞态与退药→请领链：`dfhis-tuiyao-qingling-chain`（在 `dfhis-domain-yaoku-weicai`）
- 药品请领「药品汇总」打印：`dfhis-yaopin-qingling-huizong-print`
- 参数缓存三层一致性：`dfhis-canshu-getlist-cache`
