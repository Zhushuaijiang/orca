---
name: dfhis-cdr-binglizk-document-display
description: 设计、修改或评审 DFHIS 病历质控（df-web-binglizk）与 CDR 病历夹（df-mic-cdr / df-web-cdr / df-mic-bingliku）共用文书展示页的多值过滤、父类模板多选分组折叠展示及质控评分联动时使用。覆盖 fuWuCs 与 gy_binglijiaxmsz 文书项（BingLiJiaXmLxEnum.WENSHU）中 fuLeiMbLx / moBanLx 的竖线 `|` 多值口径、四仓对齐落点、getMoBanLxV2ByLxList 父类名称查询、AnchorPoint 一级父类分组折叠与扁平索引对齐、SQL 与内存树归组 AND 语义一致、原始拼接 SQL 单引号转义、DocumentFile 路由切换双 await 竞态（_medicalRecordSeq），以及 fuLeiMbLx / fuleiMBLX / fuleimblx 三种大小写兼容与 chooseZkBlPf 评分联动。来源 DFHIS-33348（2026-11-27）。触发词：质控护理文书展示、质控父类多选、病历类型配置、fuWuCs、fuLeiMbLx、fuleiMBLX、fuleimblx、moBanLx 竖线分隔、病历夹文书多选、DocumentFile.vue、AnchorPoint.vue、getMoBanLxV2ByLxList、BingLiJiaSupport、matchesWenShuConfig、chooseZkBlPf、pingFenXq、fuWuCsMatch。
---

# DFHIS 病历质控与 CDR 病历夹文书多值配置与父类分组展示口径

> 来源：`DFHIS-33348`（2026-11-27，产品类需求，4 仓 `feature-DFHIS-33348` 均基于 `RC_2.16.1_250514`，含首轮提交与 Review 二次加固）。
> **证据等级与边界**：四仓 HEAD 源码与 reflog 已直接核读，后端单测/编译、前端单测/构建及本地 `df-web-cdr/dist` Playwright UI 截图验收通过（引自工单 `CONTINUITY.md` / `delivery_comment.md` / `review_fix_comment.md`）；交付状态为 `code_pushed_pending_release_validation`，**尚未发版至测试环境完成实机全链路联调**，引用时勿当作线上已验证。

## 1. 四仓共用链路拓扑

病历质控详情页与 CDR 病历夹共享同一套文书展示前端（`df-web-cdr`）与病历查询后端（`df-mic-bingliku`），无需改 `df-his-api` 契约或库表结构：

| 仓库 | 角色 | 关键文件 | 入口与契约 |
| --- | --- | --- | --- |
| `df-mic-bingliku` | 病历文书 QueryDSL 查询与排序 | `BingLiJlDslRepositoryImpl.java`、`BingLiJlServiceImpl.java` | `getBingRenBlJl`（:78,:100）、`getByZhuSuoYing`（:149-150）、`findBingLiJiaJiuZhenWs`（:221-222）、`findBingLiJiaZhuYuanWs`（:241-242）四处全部走 `buildPipeInOrEq` / `appendPipeCondition`（单值 `eq`、多值 `in`）；`jiLuSj` 排序加空值保护防 NPE |
| `df-mic-cdr` | 病历夹树 SQL 构造与节点归组 | `BingLiJiaSupport.java`、`ZhuYuanBingLiJia.java`、`MenZhenBingLiJia.java` | `gy_binglijiaxmsz` 文书项（`BingLiJiaXmLxEnum.WENSHU`，代码注释 `//项目类型是 2`，业务配置中亦常提及文书项）由 `getWenShuSql` 生成动态 SQL，由 `matchesWenShuConfig` 归组节点 |
| `df-web-cdr` | 质控 iframe `#/document` 与病历夹 `/app/documentFile` 共用文书页 | `src/apis/gy-mobanku/moBanXx.js`、`src/utils/documentGrouping.js`、`src/views/home/DocumentFile.vue`、`src/components/home/AnchorPoint.vue` | 父类名称调 `POST /gy-mobanku/moBanXx/getMoBanLxV2ByLxList`（入参 `string[]`，返回含 `moBanLx`/`moBanLxMc` 的数组）；多父类按一级折叠分组、二级文书展示，单父类或多 `moBanLx` 保持扁平「记录详情」 |
| `df-web-binglizk` | 病历质控配置与详情页 iframe 宿主 | `src/pages/zhiKongPf/pingFenXq.vue`、`src/pages/zhiKongPf/utils/fuWuCsMatch.js` | `bingLiLx === 2` 时解析 `fuWuCs` 拼 `#/document?fuLeiMbLx=...&moBanLx=...`；监听 `chooseZkBlPf` postMessage 定位右侧评分分类 `scrollToPingFenFl` |

## 2. `|` 多值解析与展示口径

- **统一拆分规则**（前后端保持一致）：按 `|` 拆分、每项 `trim()`、过滤空串及前端 URL 常见的字面量 `'undefined'`/`'null'`、保序去重。
- **分级 vs 扁平触发条件**：
  - 仅当 `isMultiParentType(fuLeiMbLx)`（拆分后有效父类代码 `> 1`）时进入分组模式：`DocumentFile.vue` 调 `getMoBanLxV2ByLxList` 拉取父类中文名，调用 `buildParentDocumentGroups(sortedList, params.fuLeiMbLx, parentNameMap)` 按配置顺序（附加未在配置列表中的额外父类及兜底 `__OTHER__` → `'其他'`）生成 `groups` 与同步重排的 `orderedDocuments`。
  - **扁平索引对齐铁律**：`DocumentFile.vue` 渲染正文列表必须绑定 `orderedDocuments`（而非分组前的 `sortedList`），使 `AnchorPoint.vue` 的 `entry.flatIndex` 与 `anchorActive`、正文 DOM `:ref="item.bingLiJlId"` 滚动定位、以及点击触发的 `chooseZkBlPf` 保持一一对应。
  - **目录默认展开口径**：当参数 `病历夹_病历文书列表是否默认显示` 不是 `'2'`（强制显示）也不是 `'3'`（强制隐藏）时，多父类模式默认 `catalogVisible = true`（即使仅 1 篇文书也展示父类目录），非多父类仍保持 `documentList.length > 1`。
  - 单父类或多 `moBanLx`（`fuLeiMbLx` 有效值 ≤ 1）保持原有扁平「记录详情」排版，不额外请求父类名称接口。

## 3. 高频返工陷阱与正确做法（Review 二轮加固实证）

### 陷阱 1：SQL 过滤与内存树归组 AND/OR 语义分叉（`df-mic-cdr`）
- **场景**：`gy_binglijiaxmsz` 某条文书配置同时填写了 `fuleimblx` 与 `mobanlx`（各自可含 `|`）。
- **错误做法**：`BingLiJiaSupport.getWenShuSql` 用 `and` 拼接两个字段，而 `ZhuYuanBingLiJia` / `MenZhenBingLiJia` 内存归组时写成 `matchesPipe(fuLei) || matchesPipe(moBan)`（`OR` 语义），导致本不满足组合条件的文书被错误挂入该树节点。
- **正确做法**：统一收口到 `BingLiJiaSupport.matchesWenShuConfig(actualFuLeiMbLx, actualMoBanLx, configuredFuLeiMbLx, configuredMoBanLx)`（`BingLiJiaSupport.java:349-363`）——两者均为空返回 `false`，任意非空维度都必须命中（`AND` 语义），并在 `getWenShuSql` 同时存在两维度时用 `(...)` 包裹 `(fuleimblx ... and mobanlx ...)` 防 `or` 优先级串台。

### 陷阱 2：动态 SQL 拼接漏单引号转义（`df-mic-cdr`）
- **场景**：`BingLiJiaSupport.getWenShuSql` 输出裸 SQL 字符串传给 `dongTaiCxSupport.dongTaiCx(sql, DO_WS_BingLiJl.class)`（`BingLiJiaSupport.java:479-480`）。
- **错误做法**：直接把配置拆分值拼进 `'...'` 或 `in (...)`，配置值含单引号会破坏 SQL 语法或引发注入风险。
- **正确做法**：`appendSqlEqualsOrIn`（`BingLiJiaSupport.java:365-378`）对所有字面量统一过 `escapeSqlLiteral`（`value.replace("'", "''")`）。

### 陷阱 3：`DocumentFile.vue` 路由切换双 `await` 异步竞态与旧状态残留（`df-web-cdr`）
- **场景**：`DocumentFile.vue` 监听 `$route.query`（`immediate: true`）执行两次连续异步调用：① `getMedicalRecord` / `getBingLiJiaWs`；② 多父类时 `loadParentTypeNameMap`。用户在质控页签或病历夹左侧树快速切换节点。
- **错误做法**：不做请求序号校验、切换时不重置 `loading = true`、或在 `catch` 分支仅关 loading 不清空 `documentGroups`/`documentList`——慢请求晚返回会覆盖新节点正文，或报错后残留上一节点文书。
- **正确做法**（`DocumentFile.vue:154-200`）：每次进入 `getMedicalRecord()` 递增 `const reqSeq = (this._medicalRecordSeq = (this._medicalRecordSeq || 0) + 1)` 并立即 `this.loading = true`；**两个 `await` 之后以及 `catch` 块内均校验 `if (reqSeq !== this._medicalRecordSeq) return`**；非过期异常分支同步清空 `this.documentGroups = []` 与 `this.documentList = []` 再置 `loading = false`。

### 陷阱 4：父类模板类型字段三种大小写混用与评分联动匹配缺口（`df-web-binglizk` / `df-web-cdr`）
- **场景**：同一业务字段在各层命名大小写不统一——DB 列为 `fuleimblx`，QueryDSL 实体与部分后端 DTO 为 `fuleiMBLX`（如 `QWS_BingLiJl.fuleiMBLX`），质控 `fuWuCs` JSON 与 URL 参数常为 `fuLeiMbLx`。
- **错误做法**：`pingFenXq.vue` 直接 `JSON.parse(v.fuWuCs)?.moBanLx === moBanLx` 或只读 `fuWuCs.fuLeiMbLx`，遇到大小写变体或 `|` 多值即拼空参数、点左目录无法联动右侧评分分类；或在同时配了 `moBanLx` 与 `fuLeiMbLx` 时用 `OR` 误命中别的评分项。
- **正确做法**：
  - 统一通过 `getFuLeiMbLxValue(obj)`（`fuWuCsMatch.js:11-17`）按 `fuLeiMbLx || fuleiMBLX || fuleimblx` 取值并 `trim()`，`pingFenXq.vue:1050` 拼 iframe URL 与 `matchesZhiKongBlFuWuCs` 共用该函数（`df-web-cdr` 侧 `getDocumentParentCode` 同样兼容 `fuleiMBLX || fuLeiMbLx`）。
  - `matchesZhiKongBlFuWuCs`（`fuWuCsMatch.js:19-50`）遵守 `AND` 语义：若配置了 `moBanLxList` 则 `docData.moBanLx` 必须命中；若配置了 `fuLeiMbLxList`，在未配置 `moBanLxList` 或 `docData` 带父类字段时必须命中 `fuLeiMbLxList`（兼容旧版 `chooseZkBlPf` 仅回传 `moBanLx` 的报文）。

### 陷阱 5：`df-mic-bingliku` 漏改全部查询入口
- **场景**：只改了质控调用的 `getByZhuSuoYing` 或只改了 `moBanLx` 未改 `fuleiMBLX`。
- **正确做法**：`BingLiJlDslRepositoryImpl` 中四个入口（`getBingRenBlJl`、`getByZhuSuoYing`、`findBingLiJiaJiuZhenWs`、`findBingLiJiaZhuYuanWs`）统一接入 `buildPipeInOrEq` / `appendPipeCondition`，确保质控、门诊病历夹、住院病历夹与通用查询口径一致。

### 陷阱 6：病历夹文书项枚举与 `varchar(50)` 长度上限（2026-12-09 实库核正）
- **场景**：需求正文写「病历夹 `BINGLIJIAXMLX = 6` 的模版类型和父类模版类型也支持 `|` 多值」，照字面去配置或去验收会落到外部 URL 项上。
- **错误做法**：按原文用 `binglijiaxmlx = 6` 配多值、做验收。实库 `df_zhushuju.gy_binglijiaxmsz.binglijiaxmlx` 枚举为 `1:病案首页 2:病历文书 3:医嘱 4:检验 5:检查 6:URL 7:临床路径 8:会诊记录 9:门诊首页 10:治疗记录`；`6` 的行只填 `url`、`mobanlx`/`fuleimblx` 全空（实库 24 条），真正维护模板类型与父类模板类型的是 `2`（实库 14 条）。DFHIS-33348 的 12-08 测试评论受原文影响验的是 URL 项，`binglijiaxmlx = 2` 病历文书项的端到端验收仍未覆盖。
- **正确做法**：
  - 病历夹「病历文书」项按 `binglijiaxmlx = 2` 定位与验收；需求正文出现 `= 6` 先当笔误核库。
  - `mobanlx` 与 `fuleimblx` 两列均为 `character varying(50)`，按常见编码 8–13 字符加 `|` 最多存 3–4 个；周口永兴医院「护理文书」下去掉页眉仍有 7 个二级分类，全部拼进一项会超长保存失败。多值方案落地前先核实际拼接总长度，超 50 须补放宽列长度的合规 SQL（过 `dfhis-data-change-sql` 门禁）。
  - 质控病历类型的服务参数列在 152 只读库未挂载，长度未验证，须在测试环境另行核对。

## 4. 验证锚点（交付前核对）

- `df-mic-bingliku`：`BingLiJlDslRepositoryPipeFilterTest` + `:mic-lc-bingliku:compileJava`（单值、`|` 多值、空白/空项、空排序时间）。
- `df-mic-cdr`：`BingLiJiaSupportTest`（含 `matchesWenShuConfig_alignsWithSqlAndSemantics`、括号分组、单引号转义）+ `:mic-cdr:compileJava`。
- `df-web-cdr`：`tests/documentGrouping.test.cjs` + `vue-cli-service build` + Playwright 加载 `dist` 验证多父类分组折叠/点击滚动/触发 `chooseZkBlPf` 与单父类扁平兼容。
- `df-web-binglizk`：`test/fuWuCsMatch.test.js` + `npm run test:unit` + `vue-cli-service build`。

## 5. 关联技能

- 病历质控扣分保存（`dtoState` 与 `getUpdateList` 竞态）：`dfhis-binglizk-kaifen-save`。
- CDR 病历夹程序外接入身份缺失（`client_id`/`zhiGongId`）与文书正文空白（`wenjianid_html` 回退 `wenjianid_htmlqb`）：`dfhis-cdr-external-access-session`。
- 跨工作站打开 CDR 病历夹及病案首页 iframe 刷新口径：`dfhis-cross-app-patient-context`。
- 病区医生站病程记录定位（与 CDR 展示页属不同仓）：`dfhis-bingli-course-locate`。
