---
name: dfhis-shengyu-menzhen-yizhu-mulu
description: DFHIS 门诊“生育保险支付：医疗类别+病种+年龄对应项目目录”链路口径。用于修改/评审/复验医疗类别对应医嘱配置主数据、门诊开单目录判定（guidingbzbz 置普通）、组套与历史处方批量判定、BFF 附加费目录判定、生育医保信息（孕周数+天/胎次/胎儿数）采集，或排查“目录外仍按指导价/目录内被提示/附加费绕过目录/生育字段不回显”。触发词：DFHIS-32978、生育保险门诊支付、医疗类别对应医嘱目录、GY_YiLiaoLbDyyzPz、checkItems、guidingbzbz、门诊病历_启用医疗类别对应医嘱目录、yunzhoutian、taici、taiershu、医疗类别未写入 mz_yizhu、yiliaolb1、teShuQuery。
---

# 生育保险门诊支付：医疗类别对应医嘱目录

来源 DFHIS-32978（2026-11-05 ~ 2026-11-10 交付，152 RC 线 E2E）。产品裁决两条硬口径：**Q1=A** 配置病种存医保规定病种编号、可多值分号分隔，运行时拆分取交集；**Q2=A** 目录外只把该条医嘱 `guidingbzbz` 置 `'0'`，**不改就诊 `yiliaolb`**。

## 一、判定链与代码地图

前端判定入口 `df-web-menzhenysz/src/pages/menZhenBl/utils/`：`muLuYiZhuCheck.js`（单例 checker）+ 同目录判定工具（导入名被安全层脱敏成 `{{SECRET_...}}`，按目录里唯一被脱敏的 js 找，真实文件名以 `import` 行占位符代入为准）。组件接线在 `src/assets/mixins/mengZhenCommonHelper.js`：`buildMuLuYiZhuContext` / `judgeMuLuYiZhuRow` / `setMuLuYiZhuPuTong` / `applyMuLuGuiDingForImportRows`。

- 真实接口：`POST gy-jichufw/yiLiaoLbDyyzPz/checkItems`（`df-mic-jichufw/mic-gy-jichufw` 的 `YiLiaoLbDyyzPzController/ServiceImpl`，仓储 `GY_YiLiaoLbDyyzPzRepository`、`GY_YiLiaoLbDyyzPzMxRepository`）。
- BFF 附加费：`df-bff-lingchuangmz` `MenZhenChuFangServiceImpl.applyMuLuGuiDingBz`——给药方式/皮试/容器/煎药费等附加费医嘱生成后同样过目录判定，**不再无条件继承父医嘱**。
- 主数据页：`df-web-zhushujugl` `yiZhuZiDian/yiLiaoLbDyyzPz`（左列表+右编辑+医嘱明细网格+费用明细弹窗，含作废/恢复）。
- 生育字段：`df-web-bui` 医保信息弹窗（门诊病历/门诊收费/备案）采集孕周数+天、胎次、胎儿数，落 `mz_jiuzhenlx.yunzhoutian/taici/taiershu`，重开可回显。
- 契约：`df-his-api` feature 分支 DTO（Nexus `3.0.0-SNAPSHOT` build 887）；另触及 `df-mic-jj-menzhen`。

## 二、判定口径（照抄，勿自行发挥）

- 参数【门诊病历_启用医疗类别对应医嘱目录】：**只有 `'1'` 启用**；`0` / 历史值 `9` / 空一律不启用。
- 医疗类别类型取 10139 字典 `zifu2`：`1` 普通、`2` 生育、`3` 慢特病、`4` 日间手术。字典行同时存在 store 的 camelCase（`daiMaId`/`ziFu2`）与接口大写（`DAIMAID`/`ZIFU2`）两种形态，取值必须兼容两套。
- 只有 **生育(2) / 慢特病(3)** 才判定：普通就诊（type=0）不判定；慢特病必须已选病种；年龄不可解析时不判定。普通门诊类型(1)、日间手术(4) 不走目录。
- 病种：配置存医保规定病种编号，可多值 `;` 分隔；运行时按 `;` 拆分取**交集**。配置与请求都为空才算匹配，单边为空不匹配。
- 年龄：优先按出生日期与就诊日期算周岁；出生日期缺失才回退 `nianling` 文本——只有“X岁”取整，“X月/X天”按未满一周岁 `0`，无法解析返回 null（**不判定**，避免误命中年龄段）。
- 目录明细支持医嘱类型白名单：`[11,12,13,14,21,22,23,91]`（药品卫材/诊疗/检验/检查/收费）。**92 套餐、25 手术等不参与判定、不发起请求**。

## 三、判定结果与降级（最容易改错的地方）

- 目录外：该行 `guidingbzbz='0'`，清空 Bh/Zd，`yiliaolb` 保持不变；用户取消则回滚为空行。**错误做法**是把整行改成普通门诊医疗类别。
- 目录内 / 后端无配置（`matched=false`）/ 接口漏返回该项目：一律保持现状。**接口失败返回 null 时不得改变开单行为，也不得写入缓存**（152 未部署接口时靠这条不阻断开单）。
- 缓存 key = 就诊ID+医疗类别+病种+年龄，切换病人/就诊自动清空；同项目重复入参去重只请求一次。
- 历史处方、组套、复制导入：批量判定后**只弹一次汇总确认**，不要逐行弹。
- 目录明细/配置行的作废标志 `zuofeibz=1` 不参与匹配。

## 四、数据变更与复验前置

数据变更范围：两张配置表（`GY_YiLiaoLbDyyzPz` 主表 + `GY_YiLiaoLbDyyzPzMx` 明细）、参数种子、`mz_jiuzhenlx` 三列及基线建表、菜单/功能/权限。脚本为普通 PostgreSQL、全幂等，本地 PG14 整文件连跑两遍验证。字段写法遵守 `dfhis-data-change-sql`，字段=仓库脚本一致，未超长不上附件。

2026-11-10 复验环境缺口（交付评论已声明，不阻塞代码）：
- 152 缺 `df_lc_menzhen.mz_jiuzhenlx` 与生育类别/计划生育类别字典——真实生育登记、`mz_yizhu.guidingbzbz` 落库回读、组套混合开立需补齐后复验；数据变更脚本已含基线建表。
- 菜单挂应用 `191101`，DBA 当前可见系统 `190101`，菜单可见性需实施确认；页面可直连 `/apps/19/yiZhuZiDian/yiLiaoLbDyyzPz` 验收。
- 医保 7101 接口只有单值孕周 `gesoVal`，不表达“孕周数+天”，医保报文口径由医保接口组单独跟踪。

## 五、验证

- 前端纯函数/接线：`node tests/menZhenBl/muLuYiZhuCheck.test.js`（覆盖白名单、10139 双形态、年龄回退、病种交集、批量/缓存/失败降级）；主数据页 `tests/yiZhuZiDian/yiLiaoLbDyyzPz.test.js`；BUI 生育字段 9 条用例。
- 后端编译：`df-his-api` 先发布快照；`df-mic-jj-menzhen` 编译若只报 `GuaHaoApplicationServiceImpl:171 setShengChengJzXxBz`，在基线 `HEAD~1` 同样报错即为既有依赖问题，与本需求无关（判预存的通用做法见 `his-workflow-harness` runtime-toolchain）。

## 六、2026-11-25 重开返工（云效评论 24560367）——加列前查同义旧列、同族字段拷贝点清单

- **加列前先查目标表的同义旧列**。场景：生育/特慢病要把医疗类别落到就诊类型并回显到医保信息弹窗。错误做法：给 `mz_jiuzhenlx` 新增 `yiliaolb` 列并排了 152 加列 DDL。正确做法：`df_jj_menzhen.mz_jiuzhenlx` 早有 `yiliaolb1..5`，BUI `yi-bao-xx-ba` 的 `teShuQuery` 清空旧值后只写 `yiLiaoLb`，落不到新增列；应复用 `yiliaolb1`，加列语句已从变更脚本移除。加列前先按前缀查 `information_schema.columns`，并看写入方组件实际写哪一列。
- **同族字段拷贝点清单**。场景：给门诊医嘱生成链加一个与 `guiDingBzBh/Bz/Zd` 同族的字段。错误做法：只改入口，`df_lc_menzhen.mz_yizhu` 一直没写入。正确做法：以既有同族字段在各仓的出现点为检查清单——前端 `menZhenjiuZhenHelper.js` 3 处 `dtoShengChengYz` 与 `cmpChufang.vue` 新建处方要传值；BFF `df-bff-lingchuangmz` 的 `MenZhenYiZhuGenerate` 缺字段会在反序列化时静默丢弃入参，`MenZhenYiZhuSupport`、`BaseMenZhenYiZhuStrategy`、`MzSupport`、`ApplicationServiceImpl`、`MenZhenChuFangServiceImpl`（附加费医嘱两处）逐个补拷贝；`df-his-api` 契约改完重发 snapshot。
- 同轮小修：BUI 门诊生育回填 `geso_day_val` 原为 `this.teShuForm.geso_day_val || ''`，孕周数+天为 `0` 时被清空，改为 `??` 链。
- 修复落点（记录自述，6 仓均合入无冲突）：`df-his-api` `cde5f888`→dev；`df-mic-jj-menzhen` `d00117f5b`、`df-bff-lingchuangmz` `6b8bf325`、`df-agg-service` `c10d29f`、`df-web-bui` `61b65ef`、`df-web-menzhenysz` `dda5a9a9b`→`RC_2.16.1_250514`。152 发布与实机复测待确认。
- 证据等级：来自该工单 `CONTINUITY.md` 第 7–9 节，评审未重读源码、未跑测试。第四节“152 缺 `df_lc_menzhen.mz_jiuzhenlx`”与本节 `df_jj_menzhen.mz_jiuzhenlx` 的 schema 写法不一致，接手先核对哪个是真表。

## 七、关联

- SQL 门禁与字段写法：`dfhis-data-change-sql`
- 门诊医生站前端地图/陷阱：`dfhis-menzhenysz-frontend-map`
- 后端单测与定向编译：`dfhis-java-unit-test-guide`
- 交付证据与字段回写：`his-evidence-prompt-guide`、`yunxiao-requirement-archiver`
