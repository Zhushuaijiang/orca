---
name: dfhis-yaopin-qingling-huizong-print
description: DFHIS 病区护士站「药品请领打印管理」药品汇总打印链路：锐浪（df-web-yewugymk PRT_ZY_YaoPinHZ，16.1 与 SP20 共用）与 MagicReport（df-web-zhuyuanhsz printData.js，仅含 DFHIS-33179 的发布线有）双引擎；后端早已返回厂家/价格字段而前端组装时丢弃；汇总键＝药房+药品名称规格+厂家+单价+包装单位且不得含请领单批号；多药房先提示再串行分打。用于领药单同药不同厂家/单价被并成一行、跨药房数量串并、表头发药地点只剩一个药房、改药品汇总打印或把它移植到 SP20/15.3 线时使用。来源 DFHIS-33504（阿勒泰地区中医医院，2026-12-09，已推需求分支、未合线、运行态未验）。
---

# 病区护士站「药品汇总」打印：聚合键、药房隔离与双引擎

## 场景

病区护士在「药品请领打印管理」勾选请领单后选「药品汇总」打印领药单（`yaoPinLx === '0'`；`'1'` 病人汇总、`'2'` 草药汇总不在本专题）。DFHIS-33504 现场（5 张截图）两个问题：

1. 同名称同规格、不同厂家不同单价（科伦 3.68 元 4 瓶、罗欣 2.09 元 4 瓶）被并成一行「3.68 元 8 瓶」，单价取第一条，金额也算错。
2. 一次勾选的请领单里混有中心药房与夜间药房，夜间药房 4 支直接加进中心药房 48 支显示 52 支，既不提示也不分开打。

## 链路事实

- 页面在 `df-web-zhuyuanhsz/src/pages/YaoPinQingLingDaYinGuanLi/index.vue`（弹窗挂在 `src/pages/YaoPinQingLing/components/YaoPinMingXi.vue`）。
- 后端没缺字段：`df-mic-yaokufang` 的 `YiZhuSqdDslRepositoryImpl` 已左连接 `QGY_YaoPinMcCd` 返回 `chanDi`／`chanDiMc`／`jiaGeId`／`guiGeId`／`danJia`／`yaoFangYyId`，`BingRenYzServiceImpl.getListYiZhuSqdDy` 完整返回。缺陷全在前端：页面组装 `yaoPinHzXxList` 时没把价格标识、规格标识、药房名称传下去，打印组件聚合时又把厂家、单价、药房全丢了。
- 锐浪引擎：单据「药品请领单药品汇总打印单」经 `gy_danjudxxx`（`Mx_1201010004`）映射到 `PRT_ZY_YaoPinHZ`，实现在 `df-web-yewugymk/src/components/print/PRT/linChuang/zhuYuan/PRT_ZY_YaoPinHZ.js`。同仓 `src/components/zhuYuanTuiFeiWithTypes/ReturnDrugList.vue` 也组装 `yaoPinHzXxList` 调它，是同类调用方。
- MagicReport 引擎：`df-web-zhuyuanhsz/src/pages/YaoPinQingLingDaYinGuanLi/printData.js` 的 `buildYaoPinHuiZongRows`（DFHIS-33179 住院护士打印改用 MagicReport）。只有含 DFHIS-33179 的发布线才有这个文件，SP20 线 `release_2.15.3_SP20_261013` 没有，仍走锐浪——按线判引擎见 `dfhis-domain-zhuyuan-yizhu` 的 `dfhis-zhiliaodan-danren-print-route`。

## 错误做法

- 锐浪只按「药品名称+规格」合并；MagicReport 只在「批号+药房」组内按名称+规格合并。
- 把请领单批号 `qingLingDdYpH` 放进锐浪汇总键。`YiZhuSqdServiceImpl.daYin` 按「药房|住院 ID」生成批号，同药房不同病人就是不同批号；放了批号，同药房 12 个批号各 4 支会拆成 12 行，合不成 48 支。
- 多药房提示放在 `daYin()` 之后。未打印状态下 `daYin(sqdIds)` 会写打印批号并更新打印状态，之后再点取消，状态已经被改了。
- 用 `forEach(async ...)` 并发调 `$yewugymk.print`。预览弹窗是单实例，后一张会覆盖前一张。
- 表头发药地点在循环里逐行覆写，最后只剩最后一行的药房。
- 只改锐浪或只改 MagicReport 其中一条路径。

## 正确做法

- 锐浪汇总键＝`yaoFangYyId` + `yaoPinMcAndGuiGe` + `chanDi` + `chanDiMc`（两者都空时用 `jiaGeId` 兜底）+ 规范化 `danJia`（`Number()` 后转字符串）+ 包装单位字段；不含批号。抽成纯函数 `yaoPinHuiZongData.js`（`normalizeDanJiaKey`／`buildYaoPinHuiZongSummaryKey`／`buildYaoPinHuiZongPrintData`），`PRT_ZY_YaoPinHZ.js` 只保留取库房、日期、用户和 `prtPrintService` 调用——强耦合 Vuex 的打印脚本因此可以 Node 直跑单测。
- `Detail` 先按药房分桶再顺序铺开，同一药房的行必须连续，否则锐浪「按药房分组」模板会断成多组。`Master[0].Memo_fayaodidian` 输出去重后的药房名（多药房顿号拼接）；`Memo_mingCheng` 从全部原始行收集床号姓名，否则同药合并后会漏人。
- 数量与金额按小数位放大取整后再相加、相乘（`addNumbers`／`multiplyNumbers`），金额经 `toDecimalScalePlaces(1, 1)`（运行时存在时）。
- MagicReport 保留「批号+药房」分组（兼容 DFHIS-33179 模板与既有单测），只把组内拆成「名称规格+厂家+单价（含单位）」，并修正组汇总金额。
- 多药房：`print()` 的药品汇总分支在 `daYin()` 之前用 `groupYaoPinHuiZongByYaoFang(selectionTableData)` 数药房。≥2 个就 `$confirm(buildMultiYaoFangPrintNotice(groups))`（确认按钮「按药房分开打印」），取消直接 `return`；确认后先 `daYin()` 落批号，再 `for (const group of groups)` 串行 `await this.$yewugymk.print(...)`，`finally` 复位 `printLoading` 并刷新列表。单药房不弹窗。
- 同类调用方 `ReturnDrugList.vue` 同步补齐厂家、价格标识字段透传。

## 验证配方

- 把 `index.vue` 的 `print()` 方法抽出来，用替身 `$confirm`／`daYin`／`$yewugymk.print` 驱动，断言：取消时不调 `daYin`、确认后先 `daYin` 再按药房逐次 `print`、单药房不弹窗。
- 跨仓串联：把 zhuyuanhsz 的分组与明细组装结果直接喂给 yewugymk 的 `buildYaoPinHuiZongPrintData`，一次断言全链路。

## 移植到客户线

- 阿勒泰现场是 2.15.3 SP20：`df-web-yewugymk` 用 `release_2.15.3_SP20_261123_hyy`，`df-web-zhuyuanhsz` 用 `release_2.15.3_SP20_261013`。
- yewugymk 侧可直接 pick；zhuyuanhsz 的 SP20 线没有 `printData.js`，只移植分组、提示、锐浪明细辅助函数和 `index.vue` 的锐浪分打逻辑。
- 纸质单要显示「生产厂家」列，由实施在院内 `.grf` 模板明细行绑定 `chanDiMc`，不用改代码。

## 证据边界

- 评审直读：工位 `yaoPinHuiZongData.js` 全文；`index.vue` 的 `$confirm`、`for (const group …)`、`await this.$yewugymk.print` 命中行；`delivery-comment.md`、PRD、CONTINUITY。两仓工位 reflog 各 1 条 `commit:`（`df-web-yewugymk6` `5f2a7a5e`、`df-web-zhuyuanhsz16` `5567f977`，本地 23:34）。
- 该单自述、未复跑：后端类与行号、`daYin` 写状态、批号生成规则、SP20 只读预检结论、单测与构建数字。
- PRD 计划段写的是 decimal.js，实际提交是 `addNumbers`／`multiplyNumbers`，没有引入 decimal.js。
- `runtime_ui: not_verified`：Windows Launcher 锐浪控件与院内 `.grf` 模板在 macOS 验不了。未合入任何发布线；合线后在真实客户端复验多药房提示、连续分打与单药房汇总。
