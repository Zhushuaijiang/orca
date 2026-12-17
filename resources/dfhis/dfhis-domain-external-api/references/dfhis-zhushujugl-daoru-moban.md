---
name: dfhis-zhushujugl-daoru-moban
description: DFHIS 主数据统一导入模板（GY_DAORUZDGL）与收费项目病案费用分类链路口径。用于收费项目模板导出/导入支持西医病案大类/小类、中医病案大类/小类，或排查统一导入缺列、导入不做业务校验、大小类关系错、"其他"/空值落库不一致、导入后详情不回显。触发词：收费项目导入、统一导入模板、GY_DAORUZDGL、gy_daoruzdgl、renYuanDr、bingAnFyDl、bingAnFyXl、病案费用大类、病案费用小类、病案费用分类、DFHIS-32847。
---

# 主数据统一导入模板与收费项目病案分类

来源：DFHIS-32847 第 2 轮独立审核（2026-10-22，宁远）。以下链路与配置在代码和公司 152 环境核实；未执行真实 Excel 导入。

> 另一条链路：在收费项目选择组件里勾选后「导入为医嘱项目」（`POST /yiZhuXm/importBySfXm`，`yz_yizhufl.shoufeixmflid` 分类匹配）不走统一导入模板，见 `dfhis-shoufeixm-import-yizhuxm`。

## 链路地图

- 两个入口都复用同一组件 `web/base/df-web-zhushujugl/src/pages/yongHuQx/zhiGongGl/renYuanDr.vue`：
  - 收费项目维护页 `/feiYongGl/shouFeiXm`（`shouFeiXm.vue`）自己的导入按钮；
  - 职工管理统一导入弹窗（`zhiGongGl.vue`），功能类别手选「收费项目」。
  - 收费项目场景传 `fixedGongNengLb='收费项目'`，功能类别不可改。
- 前端 API（`apis/yongHuGlQX/zhiGongGl.js`）：`/gy-jichufw/daoRuZdGl/getZiDuanGlList`、`validExcel`（multipart）、`importExcel`、`exportExcel`。
- 后端 `df-mic-jichufw/mic-gy-jichufw`：`controller/daochu/DaoRuZdGlController`（`/daoRuZdGl`）按 `gongNengLb` 经 `DaoRuZdGlEnum.getClassNameByGongNengLb` 取服务 bean；收费项目实现 `daochu/service/impl/ShouFeiXmDrServiceImpl`，公共机制在 `daochu/service/AbstractDaoRuZdGlService`。
- 收费项目导出**恒为空白模板**：`renYuanDr.vue` 的 `daoChu()` 写死 `fixedGongNengLb === '收费项目' ? 0 : ...`。收费项目列表导出与导入模板导出是两个入口，不能互相顶替验收。

## 模板列由配置驱动，不加校验等于没实现

- 配置表 `df_zhushuju.gy_daoruzdgl`（152 现状：`gongNengLb='收费项目'` 共 27 条），关键列：`ziduanmc`（业务字段名）、`ziduanzwm`（Excel 列名）、`ziduanlx`、`kongjianlx`、`shujuyuan`、`bitianpb`、`shunxuhao`、`kuandu`。
- `kongjianlx` 语义（`AbstractDaoRuZdGlService` 199 行附近 + `ShouFeiXmDrServiceImpl.validateCellValue`）：5=日期（按 `geshi` 解析）、2/4=字典下拉（Excel 填显示名，导入映射为存储值）、6=IDE 下拉，其余（含 1）=普通输入；`ziduanlx=varchar` 的文本列原样透传。
- 扩展点：`customExportExcel`（导出）、`customExtractionData`（取数）、`addCustomvalidation`（列校验）。要加级联/跨列规则，走 `validateRow`/`validateCellValue` 与这些钩子，不要只补配置行。
- **只给四列挂普通输入 = 未实现**：`validateCellValue` 只对 `kongjianlx` 2/4/6 查字典，其他列仅按字段类型校验（整数不能带小数等）。varchar 文本列任意字符串都会落库。

## 病案费用分类口径

- 四个字段：`bingAnFyDl` / `bingAnFyXl`（西医大类/小类）、`bingAnFyDl_Zy` / `bingAnFyXl_Zy`（中医大类/小类）。152 配置 ID 240–243，均为 `kongjianlx=1`、varchar、`shujuyuan` 空、非必填。
- 对照数据来自 `/jj-zhuyuan/bingAnFyZdDz/getAll`；页面过滤规则见 `shouFeiXmDialog.vue` 的 `getBingAnFy`/`fydlChange`：
  - 西医大类：`zhongYiFyBz=0 && daLeiBz=1 && tongJiLx=2`
  - 西医小类：`zhongYiFyBz=0 && daLeiBz!=1 && feiYongDlZd=所选大类`
  - 中医大类：`daLeiBz=1 && tongJiLx_Zy=2 && zhongYiFyBz∈{0,1}`
  - 中医小类：`daLeiBz=0 && feiYongDlZd=所选大类`
- 中医允许部分通用项（`zhongYiFyBz=0` 也能进中医列表），不能按 `zhongYiFyBz=1` 简单过滤中医分类。
- 「其他」只是 UI 哨兵：下拉插入 `{feiYongZd:'null', feiYongZdMc:'其他'}`；编辑回显时把空大类赋成字符串 `'null'`，保存前再转回 `''`（`shouFeiXmDialog.vue` 1730/1731 行），空小类也转 `''`（1755 行起）。导入链路没有这层规范化，必须显式约定空单元格、`'null'`、`'其他'` 的落库值，且不能靠绕过存在性检查来支持「其他」。

## 缺陷模式

- 单列字典校验覆盖不了大小类关系：两个编码都存在也可能跨父类组合（例：`YIBANYLFWF_ZH` 与 `SHOUSHUF_ZL_SS`，后者父类 `SHOUSHUZLF_ZL`）。导入必须校验存在性 + 中西医适用范围 + 父子关系，`validExcel` 与 `importExcel` 共用同一套规则。
- 错误行要报行号 + 列名并整批不落库，不能部分写入。
- 目标环境未见配置不代表 152 未见；152 已存在也不代表目标医院已生效。两个环境分别声明。

## 验收与取证

1. 两个入口分别实际导出模板，保存文件；
2. 合法四分类样例导入，库与详情页双向核对四个编码；
3. 非法批次（不存在编码、跨父类组合、西医列填中医专用项、合法中医通用项、完整合法组合）验证拒绝与回滚；
4. 回归空小类、「其他」、缺新增列的旧模板；
5. 配置或静态分析只证明链路具备承载能力，不替代真实导入/回显证据。

## 152 只读核查 SQL

```sql
select tenantid, ziduanglid, ziduanmc, ziduanzwm,
       ziduanlx, kongjianlx, shujuyuan, bitianpb
from df_zhushuju.gy_daoruzdgl
where gongnenglb = '收费项目'
order by ziduanglid;
```

## 关联技能

- 主数据其余域与本地 UI 验证配方：`dfhis-zhushujugl-zizhi`
- 152 环境、登录与只读库：`dfhis-company-environment`
- 证据分级与验收口径：`his-evidence-prompt-guide`
