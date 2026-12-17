---
name: dfhis-xiyao-chufangquan
description: 开发或排障 DFHIS 西药处方权控制（中医不能开西医医嘱、资质字典新增处方权、批量开立处方权拦截）时使用。覆盖参数启用口径、资质字典 01010219/01010220、yaoPinLx=1 西药口径、getYaoPingKlQx 收口位置、批量接口失败原因标记、ZiZhiEnum 契约发布。来源 DFHIS-32587（2026-09-24 白鸟湖）。触发词：西药处方权、中医开西医、资质字典新增处方权、getYaoPingKlQx、01010219、01010220、处方权限控制。
---

# 西药处方权控制

## 参数与资质字典

- 参数【医嘱_启用西药处方权控制】默认不启用，**仅精确 =1 启用**；=0 时资质授权界面隐藏两项资质（避免"配置 0 但界面仍露出"的误配歧义）。
- 资质字典：西药处方权（门）`01010219`、西药处方权（住）`01010220`，挂 fenleiid=2（与 01010218 同分类）。SQL 入 PostgreSQL `df_zhushuju`（sql/DFHIS-32587.sql），执行前确认 01010218 存在；**Oracle 不可直接执行**。
- 西药口径 = 药品类型 `yaoPinLx=1`，不按针剂拆四项资质。

## 校验收口（位置敏感）

统一收口在 `/winbff-linchuanggy/quanXianGl/getYaoPingKlQx`，**必须放在抗菌、抗肿瘤提前返回之前**——否则抗菌西药绕过新权限。

住院组套/复制批量确认：西药处方权失败须在抗菌和皮试判断**之前**拦截，否则失败药品被送进紧急使用、皮试药跳过文案（df-web-zhuyuanysz 审核补丁）。单条开立抛错；批量接口按药品记失败原因（shiFouYqx=3 带文案），不整批拒绝。

## 契约发布（顺序敏感）

枚举写入共享 df-his-api `ZiZhiEnum` 并发布 mic-gy-jichufw-api 3.0.0-SNAPSHOT；**基础服务必须用该快照重编发布**，否则权限文案退化为「资质字典表中缺少资质」。

## 仓链与验证锚点

df-his-api c6411c16c / df-bff-lingchuanggy 1fd1eea43 / df-mic-jichufw 66fdd98ed / df-web-zhushujugl 6f820d388 / df-web-zhuyuanysz ae02b1b40。测试：XiYaoChuFangQuanTest 4、ChuFangYiZhuServiceImplXiYaoTest 6、tests/yongHuQx/xiYaoChuFangQuan.test.js、tests/yiZhuKaiLi/xiYaoChuFangQuanBatch.test.js 8 组。

## 关联技能

- 越级抗菌药域（相邻但不同域，勿合并）：`dfhis-antimicrobial-yueji`。
- 共享契约发布：`dfhis-shared-api-contract`；主数据资质组件：`dfhis-zhushujugl-zizhi`。
