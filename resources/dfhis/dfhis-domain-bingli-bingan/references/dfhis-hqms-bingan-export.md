---
name: dfhis-hqms-bingan-export
description: DFHIS 病案 HQMS 导出链路（df-web-bingangl /hqms 页面、exportByDoms 分页下载、chunk 5000 分片写文件、客户端 ExcelHelper 追加、浏览器兜底 normalExport）与病案上传“导出基层”buildSql 别名缺陷。用于 HQMS 导出条数限制/最多导出5000条/导出性能、导出Excel·DRGS·病案首页·中医医嘱·住院医嘱·住院收费明细、导出不能显示条数、导出文件过大拆分、hqms自定义导出文件名称、HQMS_导出默认屏蔽字段，以及导出基层报错/missing FROM-clause entry for table a/buildSql/v_wt_hbs_xz/yuanQuIdList 相关需求或排障。触发词：hqms 导出、病案导出 5000、导出条数、exportByDoms、chunk 5000、导出慢、导出丢数据、df-web-bingangl hqms、导出基层、导出失败请重试。
---

# 病案 HQMS 导出链路

来源：DFHIS-32845（2026-10-22，新疆白鸟湖「hqms 里面数据只能最多导出 5000 条」）代码定位阶段；证据等级＝当前代码阅读，**需求未交付**，`5000` 的现场来源尚未定论（见“未决问题”）。

## 归属与入口

- 前端：`web/ylgl/df-web-bingangl`，路由 `/hqms`（`src/router/index.js:258`），页面 `src/pages/hqms/index.vue`（约 1543 行）。门诊侧另有 `pages/menZhenHqms/index.vue`。
- 后端：`mic-bingan` 的 `/mic-bingan/tongJi/*`（网关直连，不经 BFF），实现 `BingAnJyJlServiceImpl` → `HqmsDslRepositoryImpl`。
- 不要按缩写猜仓库：HQMS 就是病案系统的上报/导出页，直接在代码根 grep 页面名或路由最快（本次会话曾把 hqms 猜成 Hospital Quality Management System、猜 `df-web-bingan*` 仓库，绕了十余步）。
- 后端链路只有 `df-mic-bingan` 自己：`TongJiController`（`getHqmsDataBaSy` / `getListHqmsYiZhu` / `getHqmsExcelData` / `getHqmsDrgsData`）→ `BingAnJyJlServiceImpl.getHqmsExcelData` → `HqmsExcelDslRepositoryImpl.getHqmsExcelData`。`df-bff-bingan`、`df-agg-bingangl` 不参与 HQMS 导出（2026-10-22 grep + 调用链确认），不要为导出去 BFF/聚合仓找入口。
- `HqmsExcelDslRepositoryImpl.getHqmsExcelData` 是**两段式**查询：先对 `ba_BingRenJbXx` 按页取主键 `bingAnBrXh`（`pageSize` 缺省 999），再 `in(hqmsExcel.bingAnBrXh, 主键页)` 从 `v_HQMS_Excel` 二次 `.fetch()`——第二段不设 limit，页内 IN 全量拉视图。需求问“导出是不是分页、会不会拖垮服务”时，这就是性能答案的落点（同类还有 `HqmsDslRepositoryImpl`/`HqmsDrgDslRepositoryImpl`/`HqmsBasyDslRepositoryImpl`/`V_Hqms_YiZhuDslRepositoryImpl`）。`BINGANBRXHMAX = 200` 是 IN 批大小，不是导出上限。

## 按钮 → 方法 → 接口

| 按钮 permit-name | 方法 | 接口 |
|---|---|---|
| 导出Excel | `exportExcel(false)` | `/mic-bingan/tongJi/getHqmsExcelData` |
| 导出DRGS | `ExportDRGS(false)` | `/mic-bingan/tongJi/getHqmsDrgsData` |
| 导出HQMS | `exportHQMS(false)` | `getHqmsDataV2`（`xiZhongYiValue==='1'`）或 `getHqmsDataZy` |
| 导出病案首页 | `exportBasy(false)` | `/mic-bingan/tongJi/getHqmsDataBaSy` |
| 导出医嘱（中医） | `exportYiZhu(false)` | `/mic-bingan/tongJi/getListHqmsYiZhu` |
| 导出住院医嘱 | `exportZhuYuanYiZhu(false)` | `/mic-bingan/bingAnSb/getYiZhuJlb` |
| 导出住院收费明细 | `exportZhuYuanSfMx(false)` | `/mic-bingan/bingAnSb/getFeiYongMxb` |

API 定义在 `src/apis/api.js:210-270`；同名 `getHqmsDataZy` 还有 `apis/gy-bingan/tongJi.js` 与 `apis/jd-api/index.js` 两个副本，页面实际用的是前者（`index.vue:291`），改接口前先看 import。

## 病案上传「导出基层」：配置列缺别名 + 院区参数 + 现场视图三件套

来源：DFHIS-33253（2026-11-20，永州四院黄田铺卫生院），后端 `9633b8d6`、前端 `0c5155a` 已交付代码侧；152 只读 PG 差分复现并验证 SQL，JDK 复刻 `buildSql` 四场景通过，现场端到端仍依赖实际视图与数据。

- **场景**：病案上传页 `bing-an-shang-chuan/index.vue` 的 `getJicengData` 导出基层，`ba_ziduanpz` 配置了导出列后，后端 `HqmsDslRepositoryImpl.buildSql` 直接用裸表名生成 SELECT，却在 WHERE 固定引用 `a.binganbrxh`，PG 报 `missing FROM-clause entry for table "a"`。影响 `v_wt_hbs_xz` / `v_wt_hbs` / `v_wt_hbs_zy` 等配置列卫统导出，不是该客户独有数据问题。
- **错误做法**：被前端统一文案「导出失败，请重试！」带向单纯前端或数据排查；或给 `buildSql` 的所有 `tableName` 无条件追加 `a`，把 `getHqmsDataV2` 传入的“已带别名 + JOIN”表达式再次拼接坏。
- **正确做法**：只对**不含空格的裸表名**补别名 ` a`，与 `buildSqlV2` 同口径；已含别名/JOIN 的表达式原样保留。回归至少覆盖“配置列裸表修复 + 未配置列不变 + 已带别名不变 + JOIN 不变”。
- **导出范围**：前端 `getJicengData` 曾不传 `yuanQuIdList`，即使 SQL 不再报错也会把导出范围与列表院区筛选弄分叉；导出必须传与列表一致的院区参数。异常提示应透出服务端真实错误，不能把 SQL、权限、视图缺失全吞成同一句话。
- **环境交付边界**：`v_wt_hbs_xz` 不由代码仓自动建视图。DFHIS-29623 的历史 DDL 把机构代码、院区 ID 按原客户硬编码，新卫生院必须换成本机构值后由实施/运维现场执行并核对数据范围；只合并后端别名修复不能证明“导出基层”已可用。152 缺 `ba_ziduanpz` / `v_wt_hbs*` 时只能做 SQL 差分和逻辑回归，不得写成现场 E2E 已通过。

## 导出主链路（`exportByDoms`，index.vue:1113）

1. 先按 `pageSize` 请求第 1 页拿到 `res.pageCount`；`exportByDoms(pageCount, res.list, pageSize, isJiaoYan, type)` 用 `new Array(pageCount)` 预置槽位。
2. 每页独立请求（`pageIndex = index+1`，pageSize 20，HQMS 为 100），由 `runPromiseByQueue`（`@/util/common`）**串行**跑完全部页，完成后按页回填 `dataArray`。
3. 每页数据就地把字段名转成大写/首字母大写（`xiZhongYiValue==='2'` 时转首字母大写），并按 `HQMS_导出默认屏蔽字段` 删除后端 DTO 属性（默认 `originalValues|openTrack|dtoState|bingAnBrXh|hisBrZyId|shenHeBz|suoDingBz`，index.vue:325）。
4. 全部页完成后 `chunk(list, 5000)`，逐片 `await this.xlsx(chunk, false, type, i===0)`；多片时提示「大量数据追加导出中…」。
5. `xlsx`（index.vue:1361）：在客户端壳内调用 `window.top.chrome.webview` 的 `DF.HIS.Launcher.Plugins.ExcelHelper / ConvertJsonToCsv`，参数 `fileName / fileText / path / isFirst`，**首片建文件、后续片追加**；壳未就绪或失败则回落 `normalExport`（浏览器 Blob 下载）。

## 「5000 条」判断口径

- `chunk(list, 5000)` 是**写文件的单次批次大小**，不是导出条数上限；页面本来就是按 `pageCount` 逐页拉取全量再分片落盘。看到 5000 不要直接改这里（去掉分片会把整表塞进一次客户端调用）。
- `df-mic-bingan` 全仓 grep 无 `5000` 常量（2026-10-22 验证），后端按 `pageIndex/pageSize` 分页返回 `DTO_PageData`；`HqmsDslRepositoryImpl` 的 `pageCount = ceil(totalRows/pageSize)`。
- 因此现场「最多 5000 条」的下一批落点：① 用户看到的提示原文/截图（决定是后端分页、客户端 ExcelHelper 单次上限，还是上报平台限制）；② 客户端 `ExcelHelper.ConvertJsonToCsv` 的追加实现；③ `DTO_PageData`/分页公共实现的条数上限。**未验证前不要写成“前端 5000 是上限”。**
- 「导出不能显示条数」在当前页面最接近的文案是 loading 的「共N页数据，已下载x页」（index.vue:1212/1265），不是条数；需求要求隐藏的是哪里仍需按截图确认。

## 主链路已知缺陷（2026-10-22 审核基线复现）

基线：前端 `df-web-bingangl` `2d2e2778648b`、后端 `df-mic-bingan` `844aa7144534`（均在 `RC_2.16.1_250514`，当时无 32845 分支）。以下用 Node `vm` 抽出 `exportByDoms` 等方法、桩掉接口与 `xlsx` 复现，**未连真实环境**；只证明分页/重试/内存行为，不能替代构建、真实 CSV 完整性和服务性能证据。

1. **失败重试会锁死在同一页（P1）**：`catch` 里 `await run(item, index)`（index.vue:1288）没有传第 3 个参数 `deleteFieldList`，重试成功后在 `deleteFieldList.forEach`（1165/1183）抛 `TypeError`，又落回 `catch` 再次重试；无上限、无退避。实测一次瞬时失败后连续 6 次接口成功仍不写文件，请求全停在 `pageIndex=1`。修复：透传 `deleteFieldList`（或从闭包取）、限制重试次数并退避、最终失败向上抛并 `clearLoading`。
2. **导出分页丢筛选条件（P1）**：列表首查（`getTableList`，index.vue:784-801）带 `chuYuanZyZdBm`、`suoDingBz`、`yuanQuIdList`、`zhuYaoSsBm`、`chaXunLx:1`；`exportByDoms` 的每页请求（1119-1129）只带日期/科室/病人/编码院区/`chaXunLx:2`，上述筛选全丢，却沿用筛选后的 `pageCount`。实测选一个院区应导出 101 条，实际写出全部范围 200 条、选中记录 0 条。修复：入口处冻结一份筛选参数对象，所有分页请求都由它构造；验证多院区与组合筛选下的行数、记录集合、重复/遗漏。
3. **全部页取完才写文件（P2）**：`dataArray` 预置 `pageCount` 个槽位并保留所有页，直到 `completedPages === pageCount` 才合并、`chunk(list,5000)` 落盘（1216-1231）。5001 条/51 页实测首次写出发生在第 51 次请求之后。修复：边取边写或有界缓冲（累积满 5000 即 flush），保持顺序并复用首片/追加语义。
4. **多批写出后完成回调 `this` 错（P2）**：`setTimeout(async function () { ... this.fileName = ''; this.path = ''; this.$message(...) })`（1218-1230）是普通函数，`this` 不是组件；5001 条两批写完后报 `this.$message is not a function`，且 `fileName/path` 未清理。修复：改用箭头函数或 `that`，成功/失败/取消都在 `finally` 统一清理。

## 浏览器兜底分支已知疑点

`normalExport`（index.vue:1299）在 blob >200MB 时弹「拆分文件下载」，但拆分用的是 `const pi = 150; length = size / pi; json.slice(pi*i, pi*(i+1))`——`size` 是 MB、`pi` 却被当行号用，等于每次只切 150 行且 `fs.saveAs` 反复用同一 fileName。客户端壳内导出不走这条分支；若需求涉及“大数据量导出性能/拆分”，这里需要单独确认是否就是现场症状来源。

## 排查路径（可复用）

1. 路由/页面归属：`web/ylgl/df-web-bingangl` 的 `src/router/index.js` + `src/pages/hqms`。
2. 导出类型分流：页面 `requireMap`（index.vue:1146）一次性看全 7 类接口。
3. 每类导出的字段口径（列序、配置投影）见 `dfhis-reopen-lessons/docs/business-lessons.md`「配置化导出的字段顺序」（DFHIS-31955/32015 同一页面）。
4. 参数：`HQMS_导出默认屏蔽字段`、`hqms自定义导出文件名称`（默认 `N041`，index.vue:1364/1313）。

## 未决问题（2026-10-22）

- 「5000」现场来源仍未证实。已排除：`df-mic-bingan` 仓内无常量 5000、通用查询上限 `QueryRecordUtil` 未被病案导出链路调用。剩余假设按可能性排序：① 客户端 `ExcelHelper.ConvertJsonToCsv` 单次/追加上限；② 多片追加在壳侧只落首片（`isFirst` 语义）；③ 分页公共实现 `DTO_PageData` 的条数上限。
- 归档附件截图（ORIGIN-11402）显示列表「共1105条、20条/页」和 5 个导出按钮，**没有出现“5000 条”提示**；不要把该截图当作上限证据，需向客户要提示原文/报错或实际导出文件行数。
- 需求第 1 点「导出不能显示条数」最接近的现有文案是 loading 的「共N页数据，已下载x页」，隐藏范围待截图确认。

## 排查坑（2026-10-22 实证）

- 纯数字 `5000` 不适合全仓/全 workspace 搜：会命中 `lock_timeout='5000ms'`、`setTimeout(..., 5000)`（`generatePDF`/`menZhenGeneratePDF`）等噪音。先锁定页面/仓（`src/pages/hqms/index.vue`）再 grep，别为一个常量派全仓子代理——本次一次 Explore 子代理跑了 42 分钟零产出，被用户中断。
- 在 REPL 里拼子代理 prompt 别夹反引号（如 `` `in(bingAnBrXh, ...)` ``），会 `Invalid or unexpected token` 秒失败。
- 附件 PNG 在 REPL 内 `Read` 可能只返回 `image_blob_ref` 或“无法处理”；兜底用 macOS Vision OCR（`swift` + `VNRecognizeTextRequest`，`recognitionLanguages=["zh-Hans","en-US"]`）提文字后再判读。

## 关联技能

- 病案仓其他链路（院区查询、契约、基线分支）：`dfhis-bingan-yuanqu-query-pattern`。
- 配置表驱动导出（gy_exportexcelwh）是另一套机制，勿混用：`dfhis-export-excel-config`。
- 查询条数上限体系（QueryRecordUtil / 通用查询上限配置）：`dfhis-query-record-limit`。
- 需求归档与交付：`yunxiao-requirement-archiver`。
