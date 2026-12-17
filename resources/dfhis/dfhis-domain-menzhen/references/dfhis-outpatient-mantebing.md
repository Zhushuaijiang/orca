---
name: dfhis-outpatient-mantebing
description: 诊断或修改 DFHIS 门诊医生站病人栏慢特病/慢病不显示。覆盖壳层 getBasicsBingRenXx、menManTbzMcAll、医保病人信息 yibaobrxx、费用类别 feiyonglbid 与医疗保险 ID。客户名含医共体时仍先核对是不是 HIS 门诊病人栏。触发词：慢特病、慢病信息、病人栏慢病、renYuanMtbXx、menManTbzMcAll。
---

# 门诊病人栏慢特病

门诊医生站顶部「慢特病」不是门诊医生站子应用页面，也不是医共体主应用页面。

- 壳层：`df-web-main` `src/components/layout/BasicLayout/portal/view/patient-info.vue` 把基础病人信息交给 `df-patient-info-dynamic`。
- 字段：`menManTbzMcAll`。动态组件先展开病人主索引，再展开 `dtoZjJiuZhenXx`，后写的就诊字段覆盖主索引。名称必须写到 `dtoZjJiuZhenXx`。
- 取值：`src/apis/bingRen.js` 的 `getBasicsBingRenXx` 在基础信息返回后调用 `yb-service/renYuanMtbXx`，`showError` 为 false。规则在 `src/utils/man-te-bing-query.js`。
- 配置标题来自 `patient-config.js` 或表单组件库 `_MZ_BINGREN_TITLE`。只改标题时不要改查询。

## 查询规则

来源 DFHIS-32581（2026-09-22）。

1. 住院标志为 `2` 时不查。
2. 参保地取医保病人信息按 `&` 拆开的第一段。人员编号优先 `geRenBh`，为空时取第四段再按 `|` 取第一段。这与新疆读卡拼接顺序一致：统筹区、卡类型、基本信息、人员编号段。
3. 费用类别可以为空。医疗保险 ID 仍必须传给现有接口。先用病人或就诊费用类别在费用类别字典里精确匹配（按文本比较，自费类别没有医疗保险 ID 时不阻断）。对不上时，用医保病人信息按 `&` 拆开的第 2 段卡类型，在读卡列表 `duKaLbList` 里找唯一未作废的 `YILIAOBXID`。读卡列表也不能唯一确定时，才回退到未作废费用类别只对应一个医疗保险 ID。仍然多家则不猜测。来源：DFHIS-32581 审核，医保读卡在 `tongBuBz === 1` 时会把原费用类别写回，费用类别为空或仍是自费时卡类型仍在 `yiBaoBrXx`。
4. 查询失败只记控制台，返回原病人信息。

医保备案弹窗（`df-web-bui` 的 `yi-bao-xx-ba`）和医保管理查询页是另一条入口，病人栏不显示时先不要改它们。

客户名称含「医共体」且截图是门诊医生站、表是 `gy_bingrenxx` 时，改 `df-web-main`。医共体 harness 把项目判到 `df-ygt-main` 只是候选，要用来源截图和挂载关系否掉。
