---
name: dfhis-binganhao-saoma-jiansuo
description: DFHIS 病案系统「病历接收」「病案编目」按病案号扫码/检索的口径与排障。覆盖 bingAnXh（病案序号）在两套后端实绑住院号不得复用、bingAnHao 纯增量共享契约零 DDL、病案号非空时保留状态与院区并跳过普通表单条件、与住院号同时传 AND、needsDoctor 同步跳过、重复病案号确认窗、未命中按归档标志反查真实状态、扫码行勾选与院区透传、四仓改动清单与证据边界。来源 DFHIS-33509（2026-12-10 广丰区人民医院，已交付并合入 16.1、契约落 df-his-api 的 dev，未部署）。触发词：病案号、扫病案号、病案号检索、按病案号查询、bingAnHao、bingAnXh、病案序号、getListBingAnSyZy、病历接收扫码、病案编目扫码、请选择住院记录、病人信息确认、BingAnSyZyReq、BingAnPatientReq、bingAnSyBooleanBuilder、BingAnPatientConditions、一患一住院号。
---

# 病案号扫码／检索（病历接收、病案编目）

> **状态**：DFHIS-33509 已交付并合入 16.1（2026-12-10，云效「开发测试」、钉钉群已通知），**未触发 Jenkins 部署**，真实后端按病案号过滤与实体扫码枪未验。落点与数字见「交付状态与 16.1 合线」，证据边界见文末。

## 场景

医院采用「一患一住院号、一次住院一病案号」：同一患者多次住院共用住院号，每次住院一个病案号。病案室在「病历接收」（`df-web-bingangl` `/bing-li-jie-shou`）与「病案编目」（`/BingLiGuiDang`）扫住院号会把历次住院全部拉出，要求扫／查病案号直接定位单次住院；病案号重复时沿用住院号的确认窗规则。

## 错误做法 → 正确做法

1. **把病案号塞进 `bingAnXh` 当条件**。两套后端都把 `bingAnXh` 硬拼成住院号：`df-mic-bingan` `QueryDslUtil.bingAnSyBooleanBuilder` 与 `df-mic-jj-zhuyuan` `BingAnPatientConditions.build` 里都是 `zhuYuanHao.eq(req.getBingAnXh())`，前端传住院号也走这个字段。正解：共享契约纯增量加 `bingAnHao`（`df-his-api` 的 `BingAnSyZyReq`、`BingAnPatientReq`），老调用方不传即原逻辑。
2. **以为要加列**。`df_bingangl.ba_bingrenjbxx.binganhao`、`df_jj_zhuyuan.zy_bingrenxx.binganhao` 早有列，返回 DTO（`DTO_BA_BingAnSyZy`、`DTO_ZY_BA_Patient`）也已带 `bingAnHao`，缺的只是请求体与条件构造器，零 DDL。
3. **病案号查时仍拼普通表单条件**。住院号的原语义是「有号则跳过日期／科室／姓名等普通筛选，只留状态、院区、高级查询」；病案号对齐同一语义：
   - 非空 → `bingAnHao.eq(trimmed)`；住院服务里在院状态与提交／归档状态条件照拼（不拼会退化成院区全量）。
   - 同时传 `zhuYuanHao` 与 `bingAnHao` → 两者 AND；只有病案号时仍兼容 `bingAnXh`、`hisBrZyId`。
   - 空白病案号回落普通筛选；不受参数「病案管理_启用病人住院ID查询」开关影响。
4. **只改条件构造器**。`BingAnPatientService.needsDoctor` 要同步在 `bingAnHao` 非空时跳过主治医师预查（与住院号同待遇），否则按病案号查仍会多查一批医生。
5. **扫码只勾选新插入行**（病历接收）。`appendScanRows` 的 `insertRows` 只用于 `unshift`，勾选必须用全部 `rows`（`toggleSelection([...rows])`），否则已在表里的重复行不会被勾选。扫码计数用 `scanCountMap` 按 `hisBrZyId` 去重；扫完清空输入框，接收后按 `lastScanField` 把焦点归位到最后扫的框。
6. **未命中一律提示「患者不存在」**。应反查真实归档状态：
   - 编目页 `shaoMaHint.js`：`guiDangBz=2` 未接收；`0` 或空看审核标志（`shenHeBz=2` 已编目、`1` 待编目、其余医生未提交）；`1/11` 医生未提交；`4` 或 `shenHeBz=2` 已编目；`3` 或 `shenHeBz=1` 待编目。多条状态混合时按当前页签定优先级，给主提示加条数明细。
   - 接收页 `bingAnScan.js`：已审核 `shenHeBz===2 || guiDangBz===4`；已接收 `shenHeBz===1 || guiDangBz===3`；未接收 `guiDangBz===2`（开启「病案接受_医生和护士同时提交才能接受」时还要求 `huLiBlGdBz∈{10,20,30}`）。后端查到但不属于当前页签时按真实状态提示，不报不存在。
7. **扫码查询不带院区**。扫码通道统一走 `queryByScanIdentifier`，把前端所选 `yuanQuIdList` 带上；为空时由后端按授权院区兜底（见 `dfhis-bingan-yuanqu-query-pattern`）。
8. **点查询后按钮态不同步**。接收按钮文案由 `isJieSou` 决定，扫码与点查询里都要按「当前页签是否含未提交」重算；两号都填时走 `queryByScanIdentifier({ field: 'bingAnHao', identifier, extraZhuYuanHao })`，不要只取其一。

## 页面分流

- 病历接收·病案号回车：先在当前列表本地匹配——1 条直接勾选并计数，多条弹「请选择住院记录」；本地无命中再调后端，按当前页签过滤后 1 条插入顶部勾选、多条弹窗、0 条给状态提示。
- 病案编目·病案号回车：`shaoMaByBingAnHao` 复用 `runShaoMaScan(this, 'bingAnHao')`（1 条开病案首页／多条弹「病人信息确认」／0 条反查，分支在共用方法内，未逐行核）；确认窗列配置 `bingRenXxQrColumns` 加病案号列便于核对。
- 点「查询」与「导出」按病案号检索，编目页纳入 `DfSearchFormSetting` 的「查询配置」。

## 四仓改动清单（移植对照）

- `df-his-api`：`BingAnSyZyReq`、`BingAnPatientReq` 各加 `private String bingAnHao;`。须先合 `dev` 并 `uploadArchives` 发布 `mic-bingan-api:2.0.1-SNAPSHOT`、`mic-jj-zhuyuan-api:3.0.0-SNAPSHOT`，消费方 `--refresh-dependencies` 后 `javap` 复核，见 `dfhis-shared-api-contract`。
- `df-mic-bingan`：`QueryDslUtil.java` 的 `bingAnSyBooleanBuilder`；`JkBingRenJbXxServiceImpl` 经 `ConverterUtil.beanConverter` 把请求转成 `BingAnPatientReq`，同名字段自动透传。
- `df-mic-jj-zhuyuan`：`BingAnPatientConditions.build`、`BingAnPatientService.needsDoctor`。
- `df-web-bingangl`：`src/pages/bing-li-gui-dang/{index.vue,config.js,shaoMaHint.js}`、`src/pages/bing-li-jie-shou/{index.vue,bingAnScan.js}`；状态判定与提示拼装抽成纯函数模块，供 Node 测试直接引用。

## 交付状态与 16.1 合线（2026-12-10）

- 云效：大白话 `24940460`、交付说明（4 张脱敏截图）`24941501`、16.1 复核与合并回执 `24943663`；状态「开发测试」。
- 四仓落点（远端回读）：
  - `df-his-api`：**没有 16.1 分支，契约落 `dev`**（`26578602..c2c2f2f1`，同步推 `feature-DFHIS-33509`），已 `uploadArchives` 发布 `mic-bingan-api:2.0.1-SNAPSHOT` 与 `mic-jj-zhuyuan-api:3.0.0-SNAPSHOT`，刷新快照后 `javap` 核到 `getBingAnHao`／`setBingAnHao`。
  - `df-mic-bingan`：需求分支 `4126cfb4` → 16.1 `9e2cad71`。
  - `df-mic-jj-zhuyuan`：需求分支 `7ee853b45` → 16.1 `94a8f0fa8`。
  - `df-web-bingangl`：需求分支 `57715c96` ＋ 追加 `1c56fc6a`（1280px 窄屏「接收日期」防折行）→ 16.1 `e041bf16`。
- 构建／部署顺序：契约快照已发布 → 先 `df-mic-jj-zhuyuan`、`df-mic-bingan` → 再 `df-web-bingangl`。消费方要 `--refresh-dependencies`，否则本地覆盖的旧快照会让新字段「编译通过但请求体里没有」。
- 独立复核吸收的 4 项边界（下次做同类扫码功能，评审直接对照）：重复病案号二次扫码、分页未全量加载时不得短路；清空后残留选中态与总条数；「病案接受_医生和护士同时提交才能接受」口径与跨页签状态提示；窄屏筛选区折行。
- 验证（该单自述）：后端 `df-mic-bingan` 8/8、`df-mic-jj-zhuyuan` 25/25（均基于远端快照）；前端 5 组单测、ESLint 0、生产构建通过；152 门户真实壳挂本地 `dist` 16/16；16.1 隔离副本 21 项深度 E2E 21/21。
- 工具链坑（该单自述）：`df-mic-jj-zhuyuan` 仓内存量测试 `FeiYongControllerHzByConditionsSupplementTest` 用了 JDK 10+ 的 `Optional.orElseThrow()` 无参写法，JDK 8 下整模块 `compileTestJava` 报错。与本类需求无关，按 `dfhis-java-unit-test-guide` 的定向跑法绕开，不要顺手改无关文件。
- 未闭环：未触发 Jenkins 部署。部署后须在 152 或广丰环境回归——一住院号多病案号时两页各扫一次精确命中当次住院；重复病案号在接收页连续扫码选第二条记录；「病案管理_启用病人住院ID查询」开／关两种状态下住院号与病案号检索互不干扰；实体扫码枪。

## 证据边界

- 直读工位源码：`QueryDslUtil.java:67-96`、`BingAnPatientConditions.java` 全文、`BingAnPatientService.java:69-71`、`bingAnScan.js`、`shaoMaHint.js` 全文、病历接收 `index.vue:1004-1031,1186-1335`、病案编目 `index.vue:1612-1614`、`df-his-api` 两请求体字段、四份后端测试的方法名。
- 评审未复跑任何测试与构建；「交付状态」里的测试数、SHA、快照发布、云效评论与合线均为该单 `CONTINUITY.md`、`delivery-comment.md` 自述，评审只直读了这两份文件，未打开 E2E 结果件。
- 工单目录的 4 张页面截图出自 `e2e/verify-binganhao-152.cjs`：本地 dist 挂 152 的 `/apps/20`，列表接口被 `route.fulfill` 替换成脚本内置的合成记录（同号两次住院用于触发重复窗）。**只证明前端交互，不证明真实后端按病案号过滤**；后端未按新契约重新构建部署前，线上仍是旧契约、会静默丢弃 `bingAnHao`。
- 病案编目扫码的 1／多条／0 条分支、导出携带病案号、多院区 fail-closed 为该单 PRD 自述，未直读。

## 关联

- 接收接口与归档标志常量：`dfhis-bingan-jieshou-guiangbz`
- 按院区查询三件套与 fail-closed：`dfhis-bingan-yuanqu-query-pattern`
- 接收链路新字段透传：`dfhis-bingan-field-propagation-chain`
- 共享契约发布与旧快照丢字段：`dfhis-shared-api-contract`
