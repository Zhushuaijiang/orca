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

## 病区药品请领处方打印缺颗粒剂（SP19/SP20 切线缺口，DFHIS-33558）

- **场景**：病区护士站「药品请领 → 处方打印 → 草药」（`df-web-zhuyuanhsz` `src/pages/YaoPinQingLing/components/ChuFangDaYin.vue#getCaoYaoChuFangList`）查不出中药颗粒处方、仅显示中药饮片，而同一患者在「医嘱开立 → 医嘱打印 → 处方单 → 草药」（`df-web-zhuyuanysz` `liShiCfInit.js`，直查 `getListCaoYaoYiZhuByBingRenZyId` 无 `lingYaoDFl` 过滤）中饮片与颗粒均可见。
- **分类码与后端兼容口径**：`df-mic-lc-zhuyuan` `YiZhuZkServiceImpl#resolveZhiXingFlFirstChar` 将住院颗粒处方头（`yiZhuFl='13' && caoYaoBz=1 && zhongYaoCfLx=1`）与颗粒明细（`caoYaoBz=2 && qiTaSx[4]=='1'`）的 `zhiXingFl` 首码编为 `'5'`，请领时写入 `yf_yizhusqd` / `yf_yizhusqd2` 的 `lingYaoDFl`（饮片为 `'3'`，颗粒为 `'5'`；处方头 `guiGeId IS NULL`、`duLiFl IS NULL`）。病区请领草药页签调用 `agg-zhuyuanyz/bingQuDy/getPuTongYiZhuDy` 时，后端 `df-mic-yaokufang` `YiZhuSqdDslRepositoryImpl#getPageListYiZhuSqdDy`（`SP19` / `SP20` / `15.3` / `16.1` 四线一致）按 `SUBSTR(lingyaodfl, 1, 1) IN (...)` 查未发与已发双表，且入参含 `'3'` 时自动放行 `duLiFl IS NULL / ''` 的处方头行，无需改后端与 SQL。
- **发布线缺口**：`DFHIS-32400` 补 `'5'` 的提交合入 `15.3` 主线（`1d2791c7c`，2026-10-13 14:12）晚于 `SP20` 切线，因此 **`release_2.15.3_SP19_tag_260830` 与 `release_2.15.3_SP20_261013` 的 `ChuFangDaYin.vue` 仍停在 `lingYaoDanFlFirstCodeIn: ['3']`**；`RC_2.16.1_250514`（`2894443a2`）、`release_2.15.3_250515` 与 `release_2.15.3_SP21_261211` 均已为 `['3', '5']`。
- **错误做法**：① 仅看 `16.1` 或 `15.3` 主线源码见已有 `'5'` 就误判无法复现，未核对客户实际运行发布线；② 怀疑后端 SQL 不支持 `'5'` 或 `duLiFl` 拦掉了颗粒处方头而改动后端仓库；③ 在 `SP20` 单纯补查漏单的修复中顺带引入 `DFHIS-32400` 的独立颗粒模板参数改造。
- **正确做法**：先核客户所在发布线的 `ChuFangDaYin.vue#getCaoYaoChuFangList`，缺 `'5'` 时在客户基线仅将 `lingYaoDanFlFirstCodeIn` 从 `['3']` 补为 `['3', '5']`（纯前端改动，无后端及 SQL 变更），并用组件级单测覆验饮片＋颗粒归组排序、全额退药剔除、颗粒打印回写与埋点，以及普通药品页签 `['1', '2', '4']` 无回归。
- **16.1（`RC_2.16.1_250514`）合并复审发现与防坑（2026-12-12 实证）**：
  - `16.1` 的 `ChuFangDaYin.vue` 虽早已在历史提交 `2894443a2` 包含 `['3', '5']`，但该历史提交**掏空了 `src/utils/keLiJiCfDy.js` 中的 `fetchKeLiJiDanJuMc` 并残留 `console.log`**，导致既有纯 Node 单测 `tests/yaoPinQingLing/keLiJiCfDy.test.js`（9 项）在基线上直接红掉；同时 `16.1` 的 `ChuFangDaYin.vue` 结束日期校验残留 `debugger`，且 `queryDatas()` 无视 `isOtherBingqu` 直接拦截查询导致他科入口不可用。
  - **错误做法**：把 `SP20` 新增组件单测 `chuFangDaYinCaoYaoKeLi.spec.js` 直接 cherry-pick 进 `16.1` 不补全局桩（16.1 组件依赖 `window.DFhelper.CanShuHelper` 会报 `TypeError`）；或在 `ChuFangDaYin.vue` 裸调 `CanShuHelper` 而放任 `keLiJiCfDy.js` 被掏空与单测红掉。
  - **正确做法**：① 恢复 `fetchKeLiJiDanJuMc` 同时兼容 `window.DFhelper.CanShuHelper.getCanShuByKey` 与旧回调且异常回退空串、`resolveCaoYaoCfDanJuMc` 对空白参数补 `.trim()` 兜底、`ChuFangDaYin.vue` 打印模板参数改走该封装；② 清除残留 `debugger` / `console.log` 并补齐 `queryDatas()` 对 `isOtherBingqu` 的放行；③ `16.1` 单测适配 `window.DFhelper.CanShuHelper` 并在 `afterEach` 还原全局桩，复跑 `tests/yaoPinQingLing/` 全 5 组脚本（76/76 绿，含 `keLiJiCfDy.test.js` 9/9 从红转绿）。
- **证据边界（DFHIS-33558，2026-12-12 息县人民）**：
  - **SP20 定点分支**：已基于 `origin/release_2.15.3_SP20_261013`（`77c8c2847`）提交并推送 `feature-DFHIS-33558`（`a0c597e51`，`ChuFangDaYin.vue` + `tests/unit/chuFangDaYinCaoYaoKeLi.spec.js`），通过红转绿组件单测（7/7 + 请领回归 42/42）、ESLint、SP20 生产构建及 152 真实门户同源挂载本地 `dist` 直连真实后端 `getPuTongYiZhuDy` 零写 A/B 对照（回退 `['3']` 仅出 1 张饮片，修复 `['3', '5']` 同日同时出颗粒＋饮片 2 张），已交云效开发测试（评论 `25001121`，客户端变更登记 `df-web-zhuyuanhsz：feature-DFHIS-33558`）。
  - **16.1 合线**：已独立 Review 并合入推送 `RC_2.16.1_250514`（`b71c979c1`，3 文件含上述 P0/P1 存量缺陷收口），通过定向 Jest 9/9 + `tests/yaoPinQingLing/` 76/76 + ESLint 0 报错 + 生产构建 + 152 真门户挂 16.1 本地 `dist` 零写复测（云效评论 `25002494`）；16.1 钉钉合并通知因中断未落盘回执，待人工确认后按需补发。
  - **待复验项**：河南息县所在的 `release_2.15.3_SP20_261013`（及 `SP19`）尚未合线，物理打印预览（锐浪/MagicReport）及息县生产现场待合线部署后复验。

## 关联技能

- `dfhis-prescription-print-diagnosis`（同一 PRT 打印链路的诊断双字段口径）
- `dfhis-tongyong-baoka`（GY_DanJuPz 动态列配置）
- `yunxiao-requirement-archiver`（交付流程）
