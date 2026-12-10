---
name: dfhis-maodian-anchor-plugin
description: 开发或排障 DFHIS 锚点/第三方插件宿主机制时使用。覆盖锚点出入参契约字典（Nextcloud「A1-锚点出入参规则说明.md」~230 锚点，定位与字段/书写陷阱）、gy_maodian 锚点登记三件套（MaoDianEnum 枚举+SQL+宿主接入）、interruptType 阻断语义、插件超时兜底 executeAnchorPluginAction、插件使用范围 filterChaJian/isPluginScopeMatched 与 fanWeiLx、锚点查重（字典已有锚点但前端未触发的形态）、检验检查开单锚点落点与各仓 maoDianLxEnum 取码差异、病案首页 CA 签名动作与签名完成通知的锚点分离及锚点41二次调用。来源 DFHIS-32533（2026-09-22 新安住院证锚点）、DFHIS-32561（2026-09-23 宁远插件超时阻塞医嘱提交）、DFHIS-32628（2026-09-28 察县多院区范围不生效）、DFHIS-32941（2026-10-29 阿勒泰互认插件开单锚点）、DFHIS-33180（2026-11-15 运城口腔病案首页签名后插件误调用）。触发词：锚点、锚点出入参、maoDianDm、xiTongId、A1-锚点、gy_maodian、MaoDianEnum、插件绑定、interruptType、插件超时、插件不可达、executeAnchorPluginAction、医嘱无法提交、插件多院区不生效、fanWeiLx、互认插件、检验检查开单锚点、maoDianLxEnum、病案首页签名、CA签名成功但插件失败、锚点41、住院医生站病案首页签名时。
---

# 锚点/插件宿主机制

## 权威契约字典：A1-锚点出入参规则说明.md

需要某个锚点的**精确入参/出参 JSON** 时，查 Nextcloud 知识库（不是代码库）：

- 路径：`/东昉协作/1.HIS锚点插件开发规范/A1-锚点出入参规则说明.md`（经 `mcp__nextcloud-kb__kb_search/kb_read`）。
- 约 6788 行 / ~230 个编号锚点（1–143、150–199、212–233，**编号不连续**：144–149、200–211 缺失；138 标「保留字段·待填写」）。
- 每个锚点固定结构：功能说明（"比如"业务场景）→ 锚点代码（数字字符串）→ 入参 javascript JSON → 出参 JSON。
- 统一调用约定：字段全拼音；入参骨架 `{maoDianDm, xiTongId, bingRenId(病人ID), jiuZhenId(就诊ID) 或 bingRenZyId(住院ID), recordSet{...}}`；出参外壳 `{result:{...}, returnMsg:"", status:"success"|"error"}`；`result` 里 `writeBack*` 字段回灌 HIS（`writeBackHeLiYyResult` 合理用药 returnCode 蓝/黑/红/橙/黄灯、`writeBackJianYanHrResult` 检验互认、`writeBackCaQmResult` CA签名）；链接类锚点返回 `result.diZhi`/`result.url`；扩展按钮用 `daiMaLb`（999xx）。
- `xiTongId` 标子系统：00 通用、04 门诊医生站、05 药房、10 住院医生站、11 住院收费、12 护士站、23 收费等。
- **照抄前必核对**：文档编辑质量一般，有编号与内容错位（119 写"字符199"、150 的 maoDianDm 写 '15'、164 写 '163'、195/196 两段重复）、占位符未填实值（"对应的锚点代码"、"当前系统编号"）、全角逗号/中文冒号/中文混入代码等非合法 JSON。以知识库文档定入参出参字段，以代码/字典定真实锚点号与 xiTongId。

## 新增锚点三件套（DFHIS-32533）

1. df-web-yewugymk `MaoDianEnum` 登记枚举（如「住院证保存前」=221）。
2. `gy_maodian` 幂等插入 SQL（xitongid=00 公用、maodianlx=1 前端锚点、18 位主键需先查活库未占用）——SQL 不执行则插件管理绑不到锚点。
3. 宿主接入：如 df-web-menzhenysz `/yuYueZhuYuan`（页面在功能点仓不在壳仓）`baoCunClick` 在 `$loading` 前 await 锚点，`isSuccess===false` 或抛错不调保存接口；无插件/未注入 gymk 放行。

插件 `interruptType=0` 阻断 / 1 继续；业务判断（如出院未满24小时）由二开插件实现，产品只供钩子。

## 插件超时兜底（DFHIS-32561）

根因：df-web-yewugymk `executeAnchorPluginAction` 仓内已有 `timeout` 配置与 `validateTimeOut` 但**执行链未接入**，插件 Promise 不结束宿主一直 await（宁远"医保智能预警平台"不可达→医嘱无法提交）。

修复口径：对每个插件调用做超时竞速；超时提示「【插件名】调用超时无返回，已跳过，业务可继续」并返回 isSuccess=true 放行；真实失败仍按 interruptType；未配置/非法 timeout 回落 60 秒、**禁止 timeout=0**。实现 `src/utils/pluginTimeout.js`，一处修复覆盖锚点 17(保存)/184/199(提交)/109(护士站医嘱处理)/108(费用录入) 全部调用方。

## 使用范围判定（DFHIS-32628）

- 触发链路：App.vue `executeAnchorPluginAction` → vuex `config/getPluginList` → `filterChaJian`（store/modules/config.js）按 `chaJianSyFwList` 过滤；后端 `getChaJianListByMdDm` 原样返回全部范围行，**范围判定纯前端**。
- 范围行 fanWeiLx：0=公用、2=院区（1 租户/3 科室/4 病区注释保留），院区行带 yuanQuId（DTO String）。配置界面 df-web-zhushujugl `waiBuZiDianGl/chaJianGlCopy`（fanWeiTableDialog.vue）。
- 32628 根因：旧 findIndex 只比对第一条院区行，多院区时其余全不生效。修复抽纯函数 `isPluginScopeMatched`（src/utils/anchorPluginPrecheck.js）：任一院区行命中即生效 + yuanQuId String 归一；当前院区为空时院区行不命中、公用行仍放行。范围行级 qiYongBz 目前前端不消费。
- 「简搭平台」是 HIS 栈壳的部署品牌，插件锚点代码全在 HIS 栈；YGT profile 工单先 grep 验证再定仓。

## 先查重再登记：「数据已配、前端未接」形态（DFHIS-32941）

需求写「新增锚点」≠ 真要新登记。锚点编码来自字典（gy_daima「基础公用代码_锚点类别」）+ `df_zhushuju.gy_maodian`，绑定关系在插件管理侧。32941（互认插件新增【门诊/住院打开检验检查开单前】锚点）实证：

- 住院锚点 **111「住院开立检验检查前」早已存在于字典和 gy_maodian，且已绑定新疆互认插件**，但前端从未触发——需求实质是补前端接线，不是登记新锚点。正确动作：先 `run_readonly_sql` 查 gy_daima + gy_maodian（按名称 ILIKE 与相近编码），再查该锚点下已绑插件，最后 grep 前端是否已有 `executeAnchorPluginAction('111')` 触发；三者齐了再决定新增还是复用。
- 最终只新增门诊锚点 **234**（顺延现有最大码）；住院复用 111。SQL 种子 `gy_daima`+`gy_maodian` 各 1 条 INSERT，归档在需求目录 sql/ 不自行执行。
- **gy_maodian.xitongid 按锚点归属系统填，不是一律 00**：00=公用、04=门诊（锚点 69/234 先例）、10=住院医生站（锚点 111 先例）；宿主 `resolveMaoDianXx`（anchorPluginPrecheck.js）按 [当前应用 xiTongId, '00'] 匹配，系统码填错则插件绑定不生效。maodianid 18 位主键与同类存量行同构（221='239825330000000221' → 234='239825330000000234'）；gy_daima 行标志位（mojibz=1/zuofeibz=0/各端可用=1/tenantid='0'）逐项照抄同类存量锚点行；gy_maodian 关键列 qiyongbz=1、maodianlx=1、banben='1.0'，neizhibz 可空可不列。查重口径：线上只读库 gy_daima/gy_maodian 需带 `df_zhushuju.` schema 前缀，先按 daimalb='99999' 查当前最大锚点码再顺延。

## 检验检查开单锚点落点与各仓取码差异（DFHIS-32941）

- 门诊入口：df-web-menzhenysz `src/pages/menZhenBl/components/cmpJianChaCz/cmpJianChaCz.vue`（**目录版**，非同名平铺副本）`btnJianChFl`（检查分类按钮）打开弹窗前插锚点。
- 住院入口：df-web-zhuyuanysz `src/pages/bingRenTabs/yiZhuKaiLi/index.vue` `buttonClick_jianCha`（F2 检查）。
- **锚点类别枚举取码路径各仓不同，模板照抄必错**：menzhenysz 用仓内 `maoDianLxEnum` + `maoDianLx` computed；zhuyuanysz 必须用 `$maoDianLxEnum` + `maoDianLxList`（不带 `$` 前缀的全局在该仓不存在）。落码前按仓 grep 证实字段名。
- 住院锚点入参可参照已有锚点 16（病区医生站）的调用参数作模型；宿主匹配逻辑 `resolveMaoDianXx`（df-web-yewugymk），枚举在 `src/components/thirdPartyAnchor/components/utils/maoDianEnum.js`。
- 插件配置侧（df-web-zhushujugl `waiBuZiDianGl/chaJianGlCopy`）有 `utils/mockAnchorParams.js`，定义各锚点模拟入参——新锚点的入参契约先对照它和已发布插件脚本。
- 两仓均无 node_modules 时 lint 不可行：抽取 .vue 的 script 块跑 `node --check` 做语法验证替代。

## 病案首页签名动作与完成通知必须分锚点（DFHIS-33180）

**识别形态**：病案首页签名记录已经保存成功，却又提示「锚点【41】插件调用失败」时，不要先判 CA 设备或签名接口失败。2026-11-15 证据链为当前代码、152 真实「宁远医生签名」插件语句、151 同后端页面前后对照：真正 CA 签名给锚点 41 的入参含 `{职工信息, 签名数据列表}`；保存签名记录后的完成通知只有病案首页数据、没有职工信息，若再投锚点 41，签名插件会被第二次调用并在读取职工信息时抛 TypeError。

**宿主接入口径**：

- 签名动作继续使用「医患签名」锚点；签名完成通知按名称解析独立锚点「住院医生站病案首页签名时」，通知 payload 保持原结构，不为迁就签名插件补职工信息。
- `df-web-zhuyuanysz` 用 `$maoDianLxEnum` + `maoDianLxList` 解析运行时字典。未配置独立锚点、或解析出的代码同时被其他锚点名称占用时，必须跳过通知，禁止回退 41，也禁止把静态枚举里的 65 当成安全默认值。
- 共享静态枚举曾把「住院医生站病案首页签名时」与「用户登录时」都映射为 65；未修共享包前，运行时冲突守卫是必要防线，避免误触发登录插件。新病案首页提前返回前还要复位签名 loading。
- 现场若确有通知类插件，应配置并绑定独立锚点；不要把 CA 签名插件改绑到通知锚点。未配置独立锚点时跳过通知是设计行为，不影响签名记录保存。
- 两个页面副本 `bingAnShouYe` 与 `bingAnShouYeNew` 要同时核对，避免只修动态表单的一条版本线。病案首页还有第三套菜单页 `bing-an-shou-ye`，字段级改动须三面同步——见 `dfhis-binganshouye-zidian-lock`。

**验证边界**：定向测试至少覆盖未配置、独立配置、数字代码归一、与 41/65 冲突及两个 SFC 接线；页面验证需同时断言真实签名记录接口成功与通知投递次数。账户签名路径、真实 CA 厂商联调、取消签名和发布后现场验收是不同证据，不得互相冒充。页面复现脚本及 iframe/组件触发配方只在 `dfhis-e2e-reuse` 的 DFHIS-33180 keeper 条目维护。

## 工程口径（32628 实证）

- df-web-yewugymk 无 jest，`test/*.test.js` 用 node 直跑（babel transform + vm 加载，DFHIS-30395 先例）；构建 `NODE_OPTIONS=--openssl-legacy-provider yarn build`。构建会改写 `public/config.json`（version.js 副产品），**不要提交**。前端发布基线取最新 SP tag 分支，本地克隆可能停在旧 SP，先 ls-remote 确认。

## 关联技能

- 云效/交付流程：`yunxiao-requirement-archiver`、`his-workflow-harness`；环境：`dfhis-company-environment`。
- 插件侧开发（2026-11-01 分工：本技能管宿主侧机制，那边管插件侧开发与部署）：DfApp.plugin SDK、插件配置注入陷阱、插件包 zip 上传/同名停用替换、门禁锚点 payload 字段口径、mockAnchorParams，见 `dfhis-company-environment` 的 `references/dfhis-platform-development.md`「锚点插件系统」节。
