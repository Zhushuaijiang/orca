---
name: dfhis-ruyuan-zb-dayinbz
description: 诊断或修改 DFHIS 入院准备中心开立的医嘱转入院后在医嘱单上不显示、复核人/护士签名缺失、预入院表单必填对空护士无效时使用。覆盖 yz_bingrenyz.daYinBz 为空、中间表 YZ_BingRenYz_RyZbZx 无打印标志、yuRuYuan 与 yuRuYuanTcc 复制正式医嘱、zeRenHs 责任护士补复核人口径。来源 DFHIS-32577/32594（黄岩三院）。触发词：入院准备医嘱单、daYinBz、dayinbz、预入院打印标志、入院准备医嘱不显示、复核人为空、护士签名、预入院表单必填无效。
---

# 入院准备医嘱转入后医嘱单不显示

来源：DFHIS-32577 黄岩三院。医嘱开立列表能看到入院准备开立的检验医嘱，临时医嘱单没有。正式表 `df_lc_zhuyuan.yz_bingrenyz` 里这些行 `dayinbz` 为 null。

## 口径

- 医嘱单查询固定 `daYinBz = 1`（`getBingLiJiaZhuYuanYzByChangQiLxBz`、`getListDaiDaYinByBingRenZyId`、`getCaoYaoMx`）。1 表示"需要进入医嘱单"，不是"已经打印"；空值整行被过滤。
- 医生站新开医嘱在 `df-web-zhuyuanysz` `yiZhuKl.js` 写 `daYinBz: 1`，所以只有旁路入口会漏。
- 入院准备医嘱先落中间表 `YZ_BingRenYz_RyZbZx`。该实体和共享 DTO `DTO_YZ_BingRenYz_RyZbZx` 都没有 `daYinBz`，前端白名单 `bingRenYzRyZbZxFileds` 也没有这个字段。检验申请单自己的 `daYinBz` 是另一列，不能当成医嘱单标志。
- 正式医嘱只在 `BingRenYzServiceImpl.yuRuYuan` 和 `yuRuYuanTcc` 从中间表复制出来，两处都要处理。费用明细为空时现有代码不保存正式医嘱，不要顺手改这条分支。
- 应用号 `040101` 是入院准备中心。DFHIS-32389 会按院区把它重写成住院医生站应用（系统 id 10）；打印标志为空与应用号是否重写无关。

## 正确做法

在两处复制保存前，打印标志为空则写成 1；已经是 0 或 1 的不覆盖。不要把医嘱单查询改成"null 也显示"——那会放宽所有来源的空标志。不要为这个字段改中间表契约或构建文件。

历史行不会被新代码回填。修复 SQL 只处理预约号非空、`dayinbz` 为空、医嘱状态不是 0（已删除）的正式医嘱，先 SELECT 再 UPDATE。

## 验证基准（DFHIS-32577 实证）

- OpenJDK 11 + Gradle 6.9.4，`YuRuYuanDaYinBzTest` 覆盖：空标志补 1、已有 0/1 保持、两条生成方法保存结果都是 1；同文件 `YuRuYuanYingYongIdGuardTest`（应用号重写守卫）必须一起跑。

## 护士签名（DFHIS-32594）

- 预入院「责任护士」= `zy_bingrenxx.zeRenHsId/zeRenHsXm`。导入正式医嘱时（`RuYuanZbServiceImpl.yuRuYuan` / `yuRuYuanTcc` 两个复制点）**只给 `fuHeRen/fuHeRenXm` 为空的行**补责任护士工号+姓名；不改医嘱状态、不写 `fuHeSj`、不覆盖已有复核人；责任护士为空不补。
- 转入院停检验检查手术 `updateShouShuYzByYuYueId` 原先用当前操作人覆盖复核人——口径改为**已有复核人不改，仅空复核人补当前操作人**。
- 契约：df-his-api `RuYuanYiZhuYuRyReq` 增加可选 `zeRenHsId、zeRenHsXm`（34c3c931 快进 origin/dev，mic-lc-zhuyuan-api 3.0.0-SNAPSHOT 已发布）。
- 表单设置必填对"空职工对象"无效：必填开启且护士为空时预入院保存拦截；字段隐藏或条件必填不成立不拦；未勾必填保持原逻辑（df-web-zhuyuansf，tests/ruYuanDj/formSettingRequired.test.js 6 例）。
- 历史数据服务不回填；`sql/DFHIS-32594_fuheren.sql` 先 SELECT 再 UPDATE；Oracle 用脚本内 MERGE 注释，**禁止执行 PG 的 UPDATE FROM**。验证锚：YuRuYuanFuHeRenTest 4、RuYuanZbServiceImplTest 13。

## 关联

- 医生站开立链路：`dfhis-yizhu-kaili`。本口径不写进那个技能正文。
- 预入院费用日期同步：`dfhis-ruyuanzb-zhuanyuan-feiyongrq`；补充检查导入：`dfhis-ruyuanzb-buchong-import`。
