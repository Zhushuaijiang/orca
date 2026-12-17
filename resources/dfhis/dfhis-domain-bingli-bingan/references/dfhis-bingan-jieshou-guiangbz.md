---
name: dfhis-bingan-jieshou-guiangbz
description: 开发或排障 DFHIS 病案接收接口（jieShouHisBaSyLr）与归档状态口径时使用。覆盖 zidongtjbz 兼容入参、guidangbz/zaiyuanzt 状态常量、自动提交先置已提交、逐患者失败明细不阻塞、mic-bingan-api 契约发布。来源 DFHIS-32505（2026-09-19 宁远）。触发词：病案接收、jieShouHisBaSyLr、zidongtjbz、guidangbz、归档标志、病案首页已提交、患者未出院不允许接受。
---

# 病案接收接口与归档状态口径

## 接口

`POST /api/mic-bingan/tmp/jieShouHisBaSyLr`：

- 入参 `zidongtjbz`（兼容 `ziDongTjBz`，缺省 0）。
- 归档状态常量 `guidangbz`：1=已归档、2=已提交、0/空=未提交。
- 在院状态 `zaiyuanzt`：1=预出院、2=出院可接收；0 提示「患者未出院不允许接受」。
- `zidongtjbz=1` 时未提交患者先 `tongBuGuiDangBzBatch(ids,2)` 置已提交再接收；逐患者返回失败明细，不阻塞整批。

## 契约与决策记录

- 契约走 df-his-api（mic-bingan-api 2.0.1-SNAPSHOT，uploadArchives 发快照后合 dev）。
- 需求正文「zidongtjbz=0 时归档标志=1」与代码常量冲突——**按「0→仅接受已提交(2)」实现**并在交付评论记录决策（口径冲突时以代码常量语义为准、显式声明）。

## 关联技能

- 病案按院区查询模式与页签结构：`dfhis-bingan-yuanqu-query-pattern`。
- 接收链路上**新字段怎么透传**（jj 投影→DTO_ZY_BA_Patient→jk DTO BeanUtils→BA 实体）：`dfhis-bingan-field-propagation-chain`。
- 出院后三方报告回传 40001 与 zaiYuanZt 计费拦截链：`dfhis-jianyan-jiancha-chuyuan-jifei`。
- 共享契约发布：`dfhis-shared-api-contract`。
