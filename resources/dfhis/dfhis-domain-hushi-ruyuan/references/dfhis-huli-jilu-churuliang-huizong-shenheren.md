# 护理记录单出入量汇总行：默认继承首条审核态、合并吞掉签名列

> 来源：DFHIS-33533（广丰区人民医院，病区护士站「一般护理记录单」）。关联：[护理记录单编辑保存链](dfhis-huli-jilu-edit-save-chain.md)（同族教训：复制已审核／CA 行必须重置状态，DFHIS-33448）。
>
> **状态（2026-12-11 只读复核，同日回填）**：已交付待验证（`ready_to_verify`）——两仓 `feature-DFHIS-33533` 已推送并回读（`df-web-zhuyuanhsz` `96f1f458f`、`df-mic-bingliku` `02bbc7c71`；基线均为 SP20 线 `release_2.15.3_SP20_261013`，`77c8c2847`／`08747c86c`），云效已转「开发测试」并交接（`evidence/yunxiao-writeback.json` 回读），交付评论（含前后对照截图）与 CONTINUITY、PRD 实施清单已回填。对 16.1／15.3／SP20／SP21 四线只做过 `git merge-tree` 只读合入校验（0 冲突），**未实际合入任何发布线、未部署**，现场复验未回传。证据边界见文末。

## 现象

1. 出入量汇总行生成即"已审核"，审核人是统计时段**第 1 条记录**的审核人：别的护士编辑／删除时报「已审核的数据不能修改」，也取消不了审核。
2. 表格里汇总行横向合并一直跨到「操作」列前，「签名／审核人」列被并掉，看不到审核人是谁。

## 根因

| 端 | 位置 | 问题 |
| --- | --- | --- |
| 后端 `df-mic-bingliku` | `HuLiJlServiceImpl#sumHuLiJlByConditions`（新版弹窗取汇总）与 `#sumHuLiJl`（旧版直接汇总入库） | 都用 `BeanUtils.copyProperties(首条记录, 汇总对象)` 整体拷贝，未清零审核标志、审核人、审核时间、审核记录标志、CA 签名三字段、复核人、打印标志、换页标志、作废人／时间、旧主键、记录时间 |
| 前端 `df-web-zhuyuanhsz` 新版 | `hu-li-ji-lu-dan-table/components/NursingRecordTable.vue#getSummaryRowMergeInfo` | 合并止点写死为操作列，签名／审核人类字段被标成隐藏 |
| 前端旧版与页签 | `hu-li-ji-lu-dan/mixins/tableColumns.js#handleRowMerge`、`hu-li-ji-lu-dan-table/mixins/tableColumns.js#handleRowMerge`、`hu-li-ji-lu-dan-table/tabs/huLiJl/tableColumns.js#handleRowMerge` | 只保留末尾两列，列跨度里有硬编码 `-2` |

表 `df_bingli.hl_hulijl` 本身字段齐全（`shenhebz`／`shenheren`／`shenherenxm`／`shenhesj`／`huizongjlbz`），查询接口 `getProcessedHuLiJlNew` 也已透传审核人——不是表结构或契约问题，不需要 DDL／契约变更。

## 修法（两处首次分歧点各修一处）

- **后端**：抽一个"重置汇总记录生命周期字段"的私有方法（DO／DTO 两个重载），在两处 `copyProperties` 之后各调一次；审核标志置 0、记录时间取当前、旧版路径同时写当前操作人为记录人。
- **前端新版**：合并止点从"操作列"改为"首个尾部保留列"＝操作列或签名／审核类字段，合并后的列跨度总和必须等于列总数；无操作列的只读态同样生效；模板没有签名类列时退化为合并到操作列前（与现网一致）。
- **前端旧版／页签**：`handleRowMerge` 放开签名／审核类列，按实际叶子列数算列跨度，去掉硬编码。
- **弹窗兜底**：新旧两个 `dialog/chuRuLiangHz.vue` 在接收汇总结果与保存前显式清零审核／签名态——灰度期前后端不同步时单端生效也成立；批量护理记录单（`hui-li-ji-lu-dan-pi-liang`、`piLiang.vue`）没有审核按钮但共用这个弹窗，改弹窗即同步覆盖。

回归测试：前端 `tests/unit/nursingRecordSummaryAudit.spec.js`、后端 `HuLiJlServiceImplSummaryAuditTest.java`（JUnit 4＋Mockito，覆盖首条已审核／已 CA 签名／带复核人／带换页标志，以及之后的审核、取消审核闭环）。

## 口径

- 汇总行是一条**独立记录**：默认未审核，由护士手动审核；取消审核仍走既有三级权限（参数【护理病历_允许取消审核他人审核的护理记录】）。
- 存量已入库的汇总记录**不洗数**。
- 不新增参数、字典、接口字段。

## 交付前检查项（可复用）

1. **凡是"拿一条已有记录当模板生成新记录"**（`BeanUtils.copyProperties`、深拷贝、复制行）：逐字段核对生命周期字段是否清零——审核、签名、复核、打印、换页、作废、主键、记录时间。查询接口已透传字段不等于生成接口取值正确。
2. **表格汇总行横向合并**：止点不能写死为操作列，要按列定义找首个尾部保留列；同一页面有几套表格实现（新版表格、旧版 `vxe-table`、页签、批量页）就逐套改，别只改截图里那一版。
3. **验证口径**：给查询接口响应注入合成行只证前端列合并与显示；后端清零必须有单测运行记录或真实保存后查库（`hl_hulijl` 的 `shenhebz`／`shenheren`／`shenherenxm`，查库用 `df_bingli` 账号）。
4. **汇总行保留空白的样式只给合并格（本单二轮修复）**：合并格内容按行拆分后要保留空白，需要 `white-space: pre`。**错误做法**：写在整行选择器上（汇总行全部单元格 `white-space: pre`）——签名／审核人格跟着保留模板缩进带来的空白，被撑高后内容被截断。**正确做法**：整行保持 `nowrap`，`pre` 只给病情摘要合并格（新版 `NursingRecordTable.vue` 样式块按 `data-field` 定位），行高放开为 `auto`。页面验证除看签名格有无文字，还要比对签名格与合并格的计算样式：`whiteSpace` 分别为 `nowrap`／`pre`，`tdHeight` 相同，`textOverflowing` 为 false。

## 证据边界（本轮只读核验）

- 已核：工位源码里两处 `copyProperties` 之后紧跟重置方法调用（`HuLiJlServiceImpl.java` 第 909–910、1033–1034 行，重载在第 1066、1090 行）；`NursingRecordTable.vue` 第 1886 行起的合并方法含尾部保留字段集合与操作列判定；两份回归测试文件存在。
- 页面证据：152 真实门户＋本地构建产物同源回源＋浏览器侧给 `getProcessedHuLiJlNew` 的响应注入 3 行脱敏合成行，零写库（`evidence/ui/result-base.json`、`result-fixed.json`）——**只证前端**：修复前汇总行把签名列并掉，修复后未审核汇总行签名列为空、已审核行显示审核人。
- 同日回填已核：`CONTINUITY.md` 已回填（合同状态 `ready_to_verify`、交付评论落盘、对四条发布线 `merge-tree` 0 冲突），PRD 实施清单 12 项全勾；`result-fixed.json` 修复态两条合成汇总行的合并格 `whiteSpace=pre`、签名格 `nowrap`，两者 `tdHeight` 同为 35、`textOverflowing=false`，`pageErrors` 为空；工位样式块（`NursingRecordTable.vue` 第 9302–9317 行）与检查项 4 一致。
- 未验：后端清零与弹窗兜底的运行态——CONTINUITY 自述后端 4 个测试类 62/62、前端 13 套 Jest 270/270、生产构建通过，但工单目录未见落盘的测试运行日志；两仓分支推送后的远端回读同为 CONTINUITY 自述；真实保存链路；发布线实际合入与部署后的现场复验。合线或复验结果回传后回填本节。
