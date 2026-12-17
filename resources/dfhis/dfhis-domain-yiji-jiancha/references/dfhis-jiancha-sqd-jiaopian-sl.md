---
name: dfhis-jiancha-sqd-jiaopian-sl
description: DFHIS 检查申请单模板「胶片数量」提取与写入链路口径。用于排查或修改门诊/住院医生站检查申请单（BUI RichEdit 模板）胶片数量空白、占位符「胶片数量」未回填、勾选或取消勾选胶片后数量不刷新，以及给检查申请单模板新增取值字段时使用。覆盖门诊 jianChaSqdCom.vue 与住院 jianChaSqd.vue 两套 setDocData 独立实现必须同步、住院按费用行 jiaoPianFbZ===1 汇总数量、正文与页眉双写且须早于后置 shuJuBangDingArr、模板元素名以现场模板占位符字面量为准。触发词：胶片数量、胶片数量未提取到、jianChaSqd、setDocData、jianChaSqdMbData、getJiaoPianSl、setSqdJiaoPianSl、jiaoPianFbZ、DFHIS-32726、DFHIS-33532、续修评审补漏（空 bingRenYzFyList 不回退 yiZhuFyList、dtoState 字符串删除态、胶片标志精确匹配、源码抽取单测跨发布线符号注入）。
---

# 检查申请单模板「胶片数量」提取链（门诊/住院双实现）

## 场景（DFHIS-33532，广丰区人民医院，2026-12-11）

住院医生站开检查医嘱并勾选胶片后，生成的 DR 检查申请单里金额、项目、检查地点都已回填，唯独「胶片数量」停在空白占位符；门诊用同一模板显示正常。

## 已证实链路（来源：工单 CONTINUITY / PRD 自述与工位源码；评审未连现场）

1. 后端 `df-bff-lingchuangzy` `AbstractYiZhuStrategy` 已写 `fy.setJiaoPianFbZ(...)`；`BaseJianChaYiZhuStrategy` 在未勾选胶片时自动剔除 `jiaoPianFbZ == 1` 的费用行。
2. 住院前端 `df-web-zhuyuanysz`：`jianYanJianCha/mixins/model.js`、`heBingJianCha.js`、`taoCan_jianCha.js` 均以 `{ ...fy }` 透传，`jiaoPianFbZ` 不丢。
3. 取数落点在申请单组件：`src/pages/bingRenTabs/yiZhuKaiLi/dialog/jianChaSqd.vue` 的 `setDocData`，只填了总金额等元素，没有「胶片数量」。
4. 门诊对照 `df-web-menzhenysz`（`DFHIS-32726`，SP20 `5713cf975` / 16.1 `a7941999a`）：`src/utils/jianChaSqdMbData.js` 的 `getJiaoPianSl` 按费用行 `parseInt(fy.jiaoPianFbZ) === 1` 汇总数量，以元素名 `胶片数量` 写入正文与页眉。
5. `df_bingli.mb_shujubd` 的 `JianChaSQ` 模板没有胶片绑定项，取数只在前端，无需数据变更。

## 根因

门诊在 `DFHIS-32726` 加了胶片数量提取，住院的 `jianChaSqd.vue` 是另一套独立实现，没有同步；修复前 SP20 / 15.3 / 16.1 三条线的住院组件均缺。

## 错误做法与正确做法

- **错误做法**：只改门诊（或只改住院）一侧的申请单组件；或去后端加字段、改模板绑定表。
- **正确做法**：
  - 模板类申请单新增或修复取值字段时，先搜两站的申请单组件（门诊 `jianChaSqdCom.vue`、住院 `jianChaSqd.vue`），两套 `setDocData` 都要落。
  - 住院修复落点：`setDocData` 内总金额之后、`shuJuBangDingArr` 洗地之前，调 `setSqdJiaoPianSl(doc, headerDoc, ...)` 向正文 `doc` 与页眉 `headerDoc` 的 `胶片数量` 元素写 `String(jiaoPianSl)`，避免被后置洗地覆盖成空。
  - 汇总逻辑放纯函数模块 `src/utils/jianChaSqdMbData.js`（`getSqdYiZhuList`、`getJiaoPianSl`）：按 `zuHao` 分组取本单医嘱、过滤删除行、未勾选胶片不误计、小数去噪。
  - 元素名以现场模板占位符字面量为准（本单截图为 `[胶片数量]`，与门诊同名），换院先看模板再对元素名。

## 续修评审补漏（提交 `e1a6f2ac9`，2026-12-11 17:25）

触发原因：工位 `<gitdir>/COMMIT_EDITMSG` 正文写明「Code review 修复」，属评审补漏，不是测试打回。以下按工位源码直读 `src/utils/jianChaSqdMbData.js`：

1. **费用行数组存在即为权威，空数组不回退旧字段**。`bingRenYzFyList` 是数组（哪怕是空数组）就用它，只有它不是数组时才退到 `yiZhuFyList`。原实现在 `bingRenYzFyList` 为空时回退到带残留行的 `yiZhuFyList`（据提交说明，旧代码未读）；未勾选胶片时后端已剔除胶片费用行，回退到残留数组会把数量数进去（推断，未复现）。
2. **删除态兼容字符串**：`dtoState` 为数字 `2`、字符串 `'2'` 或 `'Delete'` 都算已删除，医嘱行与费用行都按此过滤。
3. **胶片标志精确匹配**：医嘱层显式取消勾选（标志为 `0`／`'0'`／`false`）整单不计；费用层只在标志严格等于 `1`／`'1'` 时计入，不用真值判断。
4. **医嘱行匹配顺序**：先按 `zuHao`，无命中再回退 `yiZhuBh`／`yiZhuId`（均转字符串后比较）。
5. 单测补了两类用例（提交说明自述，测试文件未读）：源码抽取式单测跨发布线（16.1／15.3）运行时的符号注入；模板无页眉或存在多个同名元素时的写入。

**教训**：从源码抽方法进沙箱的单测，换一条发布线的源码跑之前要先核该线源码引用了哪些符号；「旧字段兜底」在双写期会把已剔除的行捞回来，下游读医嘱费用一律以 `bingRenYzFyList` 为准并过滤删除态（状态机口径见 `dfhis-yizhu-kaili`）。

## 交付状态与证据边界（2026-12-11 18 点后核对）

- feature 分支两条提交均已推：`fa3213f07`（首版）、`e1a6f2ac9`（续修），基线 `release_2.15.3_SP20_261013` `20541144e`。
- **16.1 合线在途、未核到推送**：工单目录合并副本 `his-release-merge/20261211-16.1/web/df-web-zhuyuanysz` 已把两条提交 cherry-pick 到 `merge/20261211-16.1/df-web-zhuyuanysz`（`9f243f63f`、`587938a6b`，17:26），副本未清理；推送 `RC_2.16.1_250514`、钉钉通知、云效回写均未见落盘，`CONTINUITY.md` 与交付评论仍是首版内容。
- 15.3／SP21 线只做过只读 `merge-tree` 无冲突预检（`release_2.15.3_SP21_261211`、`release_2.15.3_250515`、`RC_2.16.1_250514` 均 0 冲突），未见合入——这些线的医院用模板类住院检查申请单仍会缺胶片数量，同症状报障先核现场 `/apps/<应用号>` 构建戳与所在发布线。
- 续修后的测试数量与结果未落盘。
- 验证为源码抽取红绿单测（6 场景）＋关联回归＋构建；真实 DR 模板预览/打印、保存后重打/批打待合并发版后现场复验。

## 关联技能

- `dfhis-inspection-order-grouping`：检查申请单模板数据绑定入参。
- `dfhis-jiancha-buwei-sqd-consistency`：检查部位与申请单一致性。
- `dfhis-domain-feiyong-yibao` 的 `dfhis-feiyongkz-non-drug-reprice`：胶片费用行剔除与单价口径。
- `his-release-merge`：合入其他发布线。
