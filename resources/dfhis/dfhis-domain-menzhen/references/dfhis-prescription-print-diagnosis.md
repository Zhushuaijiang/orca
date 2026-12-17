---
name: dfhis-prescription-print-diagnosis
description: DFHIS 门诊处方打印"临床诊断 linChuangZhenDuan / 绑定诊断 linChuangBdZhenDuan"双字段链路口径，与处方笺医师 CA 签名图（Akaidanys）渲染链路。用于门诊/药房处方笺打印缺诊断、外配处方上传 PDF 诊断空白、绑定诊断与临床诊断不一致、mz_yizhu_zdgx 医嘱诊断关系为空、chuFangDaYin 外配处方上传和打印界面诊断被覆盖、PRT_GY_MenZhenFyDy_* 模板诊断回落、处方签/处方笺医师签名为空（签名图片不显示、多药品时空白）、Akaidanys/阿凯盾 CA 签名、Grid++ 模板渲染类需求或排障；也覆盖慢病/规定病种医嘱未绑定诊断的保存阻断校验（StepOfGuiDingBzZdGxValidate）、医保信息弹窗 yi-bao-xx-ba 默认主诊断、绑定关系丢失根因排查。来源 DFHIS-32390（2026-09-08）、DFHIS-32883（2026-10-26）、DFHIS-32973（2026-11-01 签名图链路），关联 DFHIS-28607/29401/30974。触发词：linchuangBdZhenDuan 为空、慢病没有绑定上诊断、规定病种未绑定诊断、请先绑定、绑定模式、默认主诊断、医师签名空白、签名图片不显示、akaidanys。
---

# DFHIS 门诊处方打印诊断一致性

## 双字段链路（df-web-yewugymk 打印模板）

`PRT_GY_MenZhenFyDy_*` / `PRT_GY_CaoYaoDy_*` / `PRT_GY_MenZhenWp` 等药房打印模板 Master 中：

- `param.linChuangZhenDuan`（临床诊断）= `chuFangXx.zhenDuanMc` 按逗号拆分加序号（"1.xxx 2.xxx"）。
- `param.linChuangBdZhenDuan`（绑定诊断）= `getZhenDuanMcByMzYiZhuZdGxList(yiZhuXx)`（`src/utils/zhenDuanMcResolver.js` 纯函数，common.js 委托）：
  - 医嘱全部**无** `mzYiZhuZdGxList` 属性（`DTO_MZ_YiZhu_Kl` 契约无该字段，重查链路常态）→ 重查 `lc-menzhenjz/menZhenBl/getYiZhuZdGxListByConditions`（mz_yizhu_zdgx，过滤 zuoFeiBz=1）
  - **无任何记录 → null**（医嘱从未绑定诊断，如外配处方），模板层 `?? lczd` 回落临床诊断（DFHIS-32390 恢复 28607/29401 设计）
  - **有记录但全作废 → ''**，不回落（保持 DFHIS-30974 佳音"作废处方不显示绑定诊断"）
  - 有效记录 → 按序号拼接
  - 医嘱带 `mzYiZhuZdGxList` 属性（开单界面内存，规定病种才生成，见 `getMzYiZhuZdGxList`）→ 直接拼内存值不重查（DFHIS-29401）
- `linChuangZhenDuanZy/Xy/Zxy` 直接透传行数据（后端 `initChuFangKl` 按 jiuZhenId 从就诊诊断填充，与 zhenDuanMc 同源同值）。

**判别技巧**：payload 若 `linChuangZhenDuanXy/Zxy` 有值而 `zhenDuanMc` 空 → 数据被医生站前端覆盖（见下），不是后端查询问题；药房链路三者同源，不可能出现该组合。

## 历史演进（改回落逻辑前必读）

- DFHIS-28607（07ad399d）引入 `|| lczd` 回落；DFHIS-29401（b94583da）改 async 重查并保留回落；DFHIS-30974（30889f02，2026-05-25）**移除全部 17 个模板的回落**并过滤作废——由此无关系记录的处方（含外配）绑定诊断变空，是 32390 的引入点。
- **禁止全局恢复 `|| lczd`**：会使全作废场景回落显示临床诊断（文本常与绑定诊断相同），回归 30974。必须用"无记录 null / 全作废 ''"区分 + 模板层 `??`。

## 医生站外配处方打印陷阱（df-web-menzhenysz）

`src/pages/chuFangDaYin/index.vue`（"外配处方上传和打印"，`queryCfData` 固定 `isWaiPei: 1`）`printXiChengCf`/`printCaoYaoCf` 曾用 `if (bingRenJzXx && bingRenJzXx.list && bingRenJzXx.length > 0)` 判空——`getBingRenJzXx` 返回 `{list:[...]}`，外层无 length 恒 false，且 `bingRenJzXx.list.zhuZhenDuan` 对数组取属性错误，随后**空值覆盖**行数据 zhenDuanMc（后端 `getListChuFangDetailsByConditions` 已填充）。修复后口径：`zhenDuanMc = (list[0]?.zhuZhenDuan || '') || 行数据 zhenDuanMc`。同仓引用 `getBingRenJzXx` 结果时一律 `list[0]` 取值（参照 getGuaHaoLsh）。

## 绑定关系丢失根因与未绑定阻断（DFHIS-32883，2026-10-26）

慢病/规定病种医嘱"没有绑定上诊断"（打印 `linchuangBdZhenDuan` 空的下游表象）= mz_yizhuzdgx 无有效记录。两条丢失链路（排查绑定丢失从这两处入手）：

1. **未持久化绑定被丢弃**：诊断更新后 `updateMzYiZhuZdGx`（cmpJianChaCz.vue:1497、cmpXiChengCf.vue:1520、cmpXiChengCfNewTemp.vue:1858）按当前诊断 zhenDuanId 过滤关系；医生删诊断重录后 zhenDuanId 变化，无 yiZhuZdGxId 的旧绑定直接丢弃，新诊断从未生成关系。
2. **已持久化绑定被作废**：绑定对应诊断被删 → `dtoState=Delete` → 后端 `MzYiZhuZdGxServiceImpl` 置 zuoFeiBz=1（记录在但全作废，打印不回落，见上文双字段口径）。

**修复口径（纯前端两仓，hotfix-DFHIS-32883：menzhenysz 3d48f293f/c28af05、df-web-bui 7e93e4b）**：

- **保存阻断**（df-web-menzhenysz）：`src/assets/utils/guiDingBzZhenDuanValidate.js`（零依赖 CommonJS）+ mixin 新增 `StepOfGuiDingBzZdGxValidate`，挂在 `StepOfValidateMzBl` 管道 `StepOfManTeBingValidate` 之后。命中条件（全部满足才阻断）：参数 `门诊病历_启用医嘱与诊断绑定模式`==='1'；医嘱非删除（**dtoState 删除态数值=2**，判断用 `[2,'Delete']`）；`guiDingBzBz` 首字符'1'（'10'=规定病种；'01'=生育不命中）；`shouFeiBz1 ∈ [0,'0','',null,undefined]`（未收费）；`mzYiZhuZdGxList` 无非删除绑定。扫描三来源：`dtoMzYiZhus` + `dtoMzXiChengCf[].dtoMzYiZhuKlList` + `dtoMzCaoYaoCf[].dtoMzYiZhuKlList`。提示 `「{guiDingBzZd}病种 未绑定诊断，请先绑定」`（病种名=guiDingBzZd，多病种去重顿号合并一条）。
- **默认主诊断**（df-web-bui `yi-bao-xx-ba/src/index.vue` `changePageSelect`）：`val.length===1` 放宽为 `>=1`，仅当前无任何主诊断（hasZhuZhenDuan 前置保留）时默认 val[0]，已有主诊断不重置；放宽后必须调 `changeCheckbox` 同步下拉字典，否则回显与提交数据不一致。该组件为多站共享微前端 bundle（门诊医生站/挂号收费/住院收费/村医工作站共用 df-yi-bao-xx-ba），行为语义只能放宽不能扩大。
- **绑定模式参数**：`canShuList['门诊病历_启用医嘱与诊断绑定模式']==='1'`，规定病种标志与绑定生成在 `mengZhenCommonHelper.js` `getMzYiZhuZdGxList`/`setTableGuiDingBzBz`（guiDingBzBh=病种编号、guiDingBzZd=病种名称、jiuZhenLx=1 规定病种）。

**验证取证口径**：151 测试环境没有"已备案规定病种"的患者，端到端点击链正例（备案→开方→完成→阻断提示）无法构造，注入 tableData 伪造 guiDingBzBz 也不可靠（setTableGuiDingBzBz 依赖 store activePatient 等真实状态）。取证降级路径=真实浏览器 + 真实 bundle + 真实组件实例上构造 ResponseEntity 驱动真实 `StepOfGuiDingBzZdGxValidate` 断言提示文案；B（默认主诊断）可完整真实点击链。测试锚点 `tests/DFHIS-32883/*`（两仓 jest testMatch 均不覆盖该目录，用 node 直跑 .cjs，勿为收编改 testMatch）。

## 医师签名图（CA 签名）链路与"签名空白"判定（DFHIS-32973，2026-11-01）

场景：处方笺打印医师签名图片空白（库尔勒医共体案例=同处方 2+ 药品时空白、1 个药品正常），或任何签名图渲染异常。

**渲染管线**（诊断与签名共用）：调用方（门诊医生站 df-web-menzhenysz 等）→ df-web-yewugymk `src/components/print/index.vue` 按 `prtFunctionList[danJuDxLm]` 动态载变体 JS → 变体组 `{Master, Detail, danJuId}` → `prtPrintService` POST `/jd-api/print/prtPrint_<变体名>`（jd.dfhis.com 云打印 MagicAPI 脚本，域名仅客户内网解析，公司侧不可见）→ `gy_danjuxx` 取模板行（getByDanJuId：院区行→通用 0→res[0] 兜底）→ 客户端 DF.HIS.Launcher（Grid++/锐浪）渲染。**Master[0] 映射 Grid++ 参数（参数名=Master 字段名），Detail[] 映射明细记录集**；`getChormeFuncParams` 会把 `params.data.imageList` 从数据 JSON 剥出单独传壳。

**签名机制两派**：多数变体（XinJiangYm/HuangYan/YiYang/RenAn/Wp）由前端 `getZhiGongQianMing(kaiDanYs)`（common.js，`gy_zhigongxx.caWenJianId`→OSS 下载）取图逐行注入 `kaiDanYsXm`；**BaoYuan 变体前端不注入，唯一依赖云脚本回填 `Akaidanys`（阿凯盾 CA 签名 base64，Master[0] + 每 Detail 行）**。

**判定法（二分取数 vs 渲染）**：抓 `prtPrint_*` 响应报文，对比异常/正常两份的 `Akaidanys` 完整性。报文完整而打印空白 ⇒ 故障在生产模板行/云打印脚本/启动器渲染侧——三件套公司侧均不可见，应产出取证结论 + 运维核对清单（模板行导出、云脚本导出、按 1/2/3+ 药品及跨页验收）转运维协调，不要盲改前端。

**错误做法**：见签名空白就给前端加"兜底注入签名"。辅助模型讨论裁定：前端注入对报文已完整的数据是空操作；且把 `kaiDanYsXm` 覆盖成 base64 会打崩按文本渲染该字段的标准模板使用方（萧山宝苑等）。

**环境边界**：152 开发库与 199.102 库尔勒预发库（df_zhushuju，标准种子）都没有客户专属模板行——预发全部模板无图片控件，测试处方不在预发库即可证报文来自客户生产；预发无法复现此类模板渲染缺陷。docker 本地 `postgres:16-alpine` 可当 psql 客户端直连 199.102 查证。报文 JSON 混有内网口令（miMa 等），转述/附件/云效评论必须剥离。

## 数据侧已知缺口

外配处方开立时绑定的诊断未落库 mz_yizhu_zdgx（医生站 `getMzYiZhuZdGxList` 仅规定病种生成关系）；打印回落可修复显示。规定病种链路已由 32883 的保存阻断 + 默认主诊断引导缓解（不自动落库，医生重新绑定后保存），外配处方精确落库仍需产品单独立项。

## 关联技能

- `yunxiao-requirement-archiver`（交付流程）；`dfhis-outpatient-amount-consistency`（同为门诊单据一致性主题）。
- `dfhis-outpatient-mantebing`（病人栏慢特病显示是另一条链路；医保信息弹窗 yi-bao-xx-ba 的绑定诊断操作属本技能 32883 节）。
- `dfhis-frontend-unit-test-guide`（yi-bao-xx-ba 表格 formatter 的 this 捕获坑、df-utils 下架时 node_modules 复用见其与 dfhis-company-environment runtime-toolchain）。
- `dfhis-granule-prescription-print`（同一 PRT 打印链路的颗粒剂/饮片单据分流口径，DFHIS-32400）。
- 签名图链路（32973 节）同源记录在 Claude auto-memory `dfhis-chufang-sign-print-chain`；正文以本技能为正本。
- 重打开自查（`{list}.length`、无记录 vs 全作废回落）：`dfhis-reopen-lessons`
