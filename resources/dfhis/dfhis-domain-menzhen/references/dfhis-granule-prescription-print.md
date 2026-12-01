---
name: dfhis-granule-prescription-print
description: DFHIS 颗粒剂草药处方打印链路口径。用于设计、修改或评审颗粒剂/饮片处方打印分流、参数【医嘱_颗粒剂处方单据对象名称】、zhongYaoCfLx 中药处方类型（0饮片/1颗粒/2膏方）、草药处方打印单据对象名称（danJuDxMc）、报表管理-单据管理（GY_DanJuDxXx 按应用+院区匹配）、门诊/住院发药处方打印弹窗、草药打印埋点模块名相关的需求或排障。来源 DFHIS-32400（2026-09-08，裕民县）。
---

# DFHIS 颗粒剂草药处方打印

## 参数与分流口径（DFHIS-32400）

- 参数【医嘱_颗粒剂处方单据对象名称】（gy_canshu, yingyongid='00', 默认空）。空=全系统草药打印行为不变；维护单据对象名称后，颗粒草药处方打印 danJuDxMc 改用参数值。
- **颗粒标志**：处方级 `zhongYaoCfLx === 1`（0=饮片/普通，1=颗粒，2=膏方；Integer/tinyint，前端按数字比较）。门诊开单（cmpChufang/cmpChuFangNew 草药 tab 分组）与住院开单（caoYaoDialog 整方一个 zhongYaoCfLx）时颗粒/饮片即生成**独立处方，不会混单**。
- 单据对象按应用+院区匹配：同名 danJuDxMc 可在 GY_DanJuDxXx 各应用下分别维护对象+模板（getDanJuDxByDanJuDxMcWebV2 按 应用+院区→应用+公用院区→系统 兜底），因此参数值为**单值**即可覆盖门诊/住院各工作站；医院实施时在“报表管理-单据管理”对应应用下新建同名对象并上传颗粒 .grf（df-web-biaodangl）。

## 入口与单据名对照（9 个改动点）

| 入口 | 仓/文件 | 原默认单据名 |
|---|---|---|
| 门诊医生站-处方打印 | df-web-menzhenysz pages/chuFangDaYin/index.vue printCaoYaoCf | 门诊草药处方单 |
| 门诊医生站-开单打印弹窗 | cmpYiZhuDyDilog.vue printCaoYaoCf | 门诊草药处方单 |
| 门诊医生站-保存/结算自动打印 | mengZhenCommonHelper.js printCaoYaoCf | 门诊草药处方单 |
| 门诊医生站-诊间结算 | jieSuanDialog/index.vue getDanJuDxMc | 门诊草药处方单 |
| 门诊医生站-批量打印 | menZhenRz/batchPrintDialog.vue printCaoYaoCf | 门诊草药处方单 |
| 门诊药房-门诊发药处方单显示(预览) | df-web-yaofang MenZhenFaYao/chuFang/index.vue previewPrint | 门诊草药处方单 |
| 住院医生站-草药处方单打印 | df-web-zhuyuanysz caoYaoDialog/liShiCf.vue chuFanPrint | 住院草药处方单 |
| 病区护士站-药品请领处方打印(草药) | df-web-zhuyuanhsz YaoPinQingLing/ChuFangDaYin.vue chuFanPrint | 住院草药处方单 |
| 住院医嘱发药-处方打印弹窗 | df-web-yaofang ZhuYuanFaYao/dialog/daYinYlCf.vue getCurrentDanJuDxMc | 医嘱发退药草药处方单 |

数据前提：门诊全链路处方对象（DTO_MZ_ChuFang_Kl/DTO_MZ_BingRenCfXx/getBingRenXxJzXx.dtoMzCaoYaoCf）与住院医嘱明细（DTO_YZ_BingRenYz_Fy 处方头 caoYaoBz=1）均带 zhongYaoCfLx；**住院发药出库单 YF_YIZHULYCKD 无该字段**，daYinYlCf 按草药行“剂型名称含‘颗粒’”判断（剂型ID经 ziDian.jiXing 字典翻译，翻译不到用原值；整单草药行全为颗粒才分流）。daYinYlCf 配置了处方类打印项目（chuFangBz=1）时仍走打印项目配置值。

## 不改的链路

- 电子处方页（dianZiChuFangSc）已有独立参数【电子处方_门诊草药处方单】先例（参数值作单据名、空回退）。
- 外配处方医保上传取数（外配非颗粒场景）；门诊发药真打/住院发退药打印项目配置链路（单据名来自药房打印项目，医院可自行配条目）。
- 门诊药房发药窗口按“处方性质 chuFangXz（1饮片/2颗粒）”查询分流是既有功能，与打印分流独立。

## 埋点模块名口径

打印次数/补打统计的埋点读写侧 moKuai 必须与**实际打印单据名**一致（门诊药房 previewPrint、daYinYlCf 已同步分流）；而 zhuyuanysz/zhuyuanhsz 的打印状态统计读写两侧都用固定名（住院草药处方单），保持不动以保计数连续——改打印单据名时不要动这两处固定埋点名。

## 交付注意

参数 SQL 模板参照 DFHIS-32288（gy_canshu INSERT + WHERE NOT EXISTS + DO 守卫 + tenantid='0'，字符串型参数 canshuzhipz/canshudxlxid 留空）；发布后必须告知现场运维：颗粒标志=zhongYaoCfLx=1（住院发药按剂型含“颗粒”），并在单据管理按应用维护同名单据对象+颗粒 .grf 模板。

打印入口取参数必须经 `fetchKeLiJiDanJuMc`：`getCanShuList` 在参数尚未入库或接口失败时，`formateCanShuList` 可能对 `undefined` 抛错；未捕获会让草药打印整条链路挂掉，违反“参数空=行为不变”。`printCaoYaoCf` 改成 async 后调用方必须 `await`（尤其 `handleChuFangBase64` 外配上传），否则 PDF 还没生成就继续上传。152 的 `web-*-test` Jenkins 固定 `RC_2.16.1_250514`，要验证 feature 必须先 cherry-pick 进 16.1。

## 关联技能

- `dfhis-prescription-print-diagnosis`（同一 PRT 打印链路的诊断双字段口径）
- `dfhis-tongyong-baoka`（GY_DanJuPz 动态列配置）
- `yunxiao-requirement-archiver`（交付流程）
