---
name: dfhis-yizhu-kaili
description: DFHIS 住院医生站医嘱开立（yiZhuKaiLi，df-web-zhuyuanysz / df-mic-lc-zhuyuan）核心链路口径与改动铁律。用于开立/编辑/保存/删除医嘱、医嘱费用（bingRenYzFyList）、药品/辅药/给药方式、诊疗医嘱、成组医嘱（zuHao/主辅药）、皮试、医嘱提交等任何医嘱开立相关改动；也用于医嘱开立页签打开慢/白屏/性能优化（打开链路并行化已落地 DFHIS-32938 勿回退、DFHIS-29241 历史优化勿重做、YiZhuKaiLi 必须同步 import 陷阱）；含"改动必须编写测试用例"硬性规则、医嘱费用 dtoState 状态机与重复计费防护（洛宁 8.11 事故根因）、交付前强制校验场景矩阵；以及复制医嘱编辑勾选自费/加急标识不刷新（复制链清零/New 重建行绕过同步/费用控制尾部覆盖三层根因 + 费用控制空数组静默中断显性化，DFHIS-33150）与 RC 线全量套件既有失败漂移判别；以及卫材/药品开立单价与物品核销不一致（动态方案价 vs 属性接口字典价，DFHIS-32856）的三端覆盖口径；以及卫材保存/提交库存校验误报"库存不足"（父页面 checkKuCun 只取归属库房、漏实际二级库 kuCunYyId，与子表单 checkWeiCaiKuCun 优先链分裂，DFHIS-32995）的双字段及 UDI/SPD 显式选库口径、缺库存上下文回退传递；以及"已复核医嘱 XX 字段不允许修改"类编辑禁改需求（给药执行科室 geiYaoFsZhiXingKs 禁用矩阵 DFHIS-32981、formItemDisable *_inEdit、yiZhuZtEnum 双形态）；以及给药科室/执行科室跨院区候选过滤口径（参数"住院医嘱_允许跨院区开立医嘱"、inputs.js 科室半区联动放开、YUANQUID 严格相等、DFHIS-32317/zhiXingKsYuanQuFilter、现场跨院区异常四项取证归因，DFHIS-33009）；以及卫材选择后执行科室下拉空白（DFHIS-33293 初版 58dacc0a5 审核驳回、修正 db7d4c99d 复审通过、2c818f83d 补套餐同族类型失配：字典回参 kuCun1XxList/KUCUN1XXLIST 浅层大写契约与库存刷新，过滤回退不得绕过“不包含无库存”，名称补全不得静默换执行科室）。也用于右键合理用药点击无反应、审查结果弹窗、美康 Web/C# 回包分级（jinJiDj/jinJi）排障，以及 VTE 独立检验医嘱导入的组号与申请单关联（taoCan_jianYan）；以及输血/备血医嘱删除联动交叉配血检验医嘱（shuJuLy=22、已复核 2/3/4 名称提示阻断、未复核并入待删按 yiZhuId 去重、异常/插件失败不假成功、BFF 空撤销原因兜底，DFHIS-33230）；以及草药套用默认代煎的生效参数口径（只读“医嘱开立_草药代煎默认方式”，参数“医嘱开立_套用草药饮片医嘱默认代煎”无代码读取、配了不生效，现场与 199 表现不一致先比参数值再怀疑版本，DFHIS-33334）；以及护士站开立的医嘱在住院医生站医嘱开立、批量停止/提交/暂停/启用里仍显示或被误停（参数“医嘱开立_护士站开立卫材显示”、yz_bingrenyz.yingyongid 前两位 12、五处列表入口共用过滤纯函数、参数晚于列表返回的竞态，DFHIS-33343）；以及住院成组临时医嘱打印/续打顺序变动、主药被排至组尾（df-his-api mic-lc-zhuyuan-api LcZhuYuanUtil.yiZhuDySort 与界面 RefreshGridViewInfo 对齐、整组共用组首主医嘱顺序号 + fuYiZiD 空优先 + yiZhuId 兜底，DFHIS-33353）；以及麻醉科/手麻医嘱组套套用住院西药房临时西药跳到急诊药房与混药房组套串库（手麻归类实属 df-web-zhuyuanysz、taoCan_yaoPin.js 漏判 jingMaiPbZ 静配守卫、改执行科室后 zhiXingKsValue 无 KESHIID、getListYaoPinBatch 按各自目标药房分组查库及 AST 抽测零外部 import 约束，DFHIS-33556）。
---

# 医嘱开立（yiZhuKaiLi）核心链路口径与改动铁律

医嘱开立是 HIS 最容易出错、出错代价最高（直接涉及计费与用药安全）的核心链路。本技能是该模块的单一事实来源：改动铁律 + 各业务子模块口径 + 事故复盘。新的医嘱开立教训追加到对应小节，不要在其他技能重复维护。

## 硬性规则（用户明确要求，不可豁免）

**修改医嘱开立（yiZhuKaiLi）这块核心代码——不限于费用逻辑——必须同步编写测试用例，且数量不能少。**零测试交付一律不允许。执行口径：

- 测试放入仓库 `tests/<功能目录>/xxx.test.js`，遵循现有约定（纯 node + assert + fs 读源码，可 `node` 直接运行，参考 `tests/bingAnShouYeNew/` 与 `tests/yiZhuKaiLi/yiZhuFyDtoStateGuard.test.js`）。
- 覆盖必须包含：本次改动的主场景、每个被触碰分支的原有行为保留（防回归）、已知的边界形态（字符串/数字混用、空列表、成组医嘱、给药方式特例等）；能动态执行真实源码的优先动态执行，其次才用结构断言。
- 交付评论/汇报中写明测试文件路径、场景数和运行结果；"build 通过""eslint 通过"不能替代测试用例。

注：该硬性规则已推广为全 HIS 通用门禁（任何 HIS 模块改动缺单元测试都判不合格，会被后续 AI 扫描标记），权威条款见 `his-workflow-harness` 的 Unit Test Gate；本节是医嘱开立模块的更严口径，叠加适用。

## 模块地图（df-web-zhuyuanysz src/pages/bingRenTabs/yiZhuKaiLi/）

- `index.vue`：医嘱开立主页面，`validateErrorData` 保存前收口（dtoState 矫正、去重、校验）。
- `components/kaiZhu-F1/mixins/yaoPin.js`：药品医嘱（主辅药、给药方式费用、自费标志）。过敏提示、禁开和药品目录来源匹配见 [过敏史录入、医嘱校验与病案同步](../dfhis-guominshi-luru/SKILL.md)。
- `components/kaiZhu-F1/mixins/caiLiao.js`：卫材医嘱（实际二级库解析 kuCunYyId、归属库房字段、子表单库存校验 checkWeiCaiKuCun ~1040、UDI 一物一码，见下方"卫材保存库存校验"节）。
- `components/kaiZhu-F1/mixins/zhenLiao.js`：诊疗医嘱（费用重算、执行科室、编辑回塞）。
- `components/kaiZhu-F1/kaiZhu-zhiXingKeShi.md`：仓库内执行科室链路说明文档（开立/取科室链路）；做执行科室类需求先读它，但它**不含编辑态禁用矩阵**（见下方"给药执行科室编辑禁用"节）。
- `components/kaiZhu-list/mixins/yiZhuMultipleHelper.js`、`yiZhuDataManipulationHelper.js`：列表侧成组医嘱（zuHao）、批量处理。
- 通用约定：`xiangMuLy='3'` 是给药方式费用，各流程全程特例处理；dtoState 数字/字符串混用，判断必须双形态覆盖。

## 右键合理用药审查结果展示（DFHIS-33224）

病区医生站医嘱开立页右键「合理用药」无反馈、审查日志已有出参时，沿 `StepOfValidateHeLiYongYao` → `$yewugymk.heLiYongYaoAction` → 页面反馈检查。SP20 基线中 `yiZhuDxTableColumnConfig.js` 的两处右键菜单处理器都在 `await` 后丢弃了返回值。保存入口另有消费逻辑，用出参更新灯级并判定是否拦截保存。

- 两处手工菜单统一处理返回值。`heLiYaoInfoList` 有条目时优先展示药品、等级和说明，即使 `isSuccess=false` 也保留已有提示。无条目时按审查状态显示通过或错误，整个回包缺失时显示错误。列表经 `showHeLiYongYaoResult` 事件交给 `index.vue` 打开已有弹窗。手工入口未给弹窗设置 `resolve`，`closedEvent` 先判空再调用。
- Web 锚点 `HLYYSC_PLUGIN` 的等级字段是 `jinJiDj`，美康 C# 专用浏览器的 `resultStr` 用 `jinJi`。只读 `jinJiDj` 会使 C# 的提示级落入弹窗默认的「控制」。等级列和「继续」按钮共用 `normalizeJinJiDj` 取值，`jinJiDj` 缺失、为 `null` 或空串时回退到 `jinJi`。已核实 `'1'` 表示提示、`'2'` 表示控制。控制级条目禁用「继续」。
- `df-web-zhuyuanysz` SP20 修复 `8a91e5586` 的 `heLiYongYaoRightClickFeedback.test.js` 覆盖两种字段、反馈分支和两个菜单接线。152 灰度取证用真实菜单和外部审查出参桩覆盖弹窗、通过、错误三分支，并确认关闭弹窗无异常。现场调用模式参数值仍待确认。复用脚本见 [dfhis-e2e-reuse 的 DFHIS-33224 索引](../dfhis-e2e-reuse/references/keepers.md)。

## 业务小节：医嘱费用 dtoState 状态机与重复计费防护

来源事故：洛宁 2026-8-11 上线 `release_2.15.3_SP16_tag_260528`（HEAD `297bed05`，帅江"诊疗医嘱编辑旧费用未删除"修复）后频繁一条医嘱两条费用。

### dtoState 口径（单一事实）

- `dtoStateEnum`: New=0, Update=1, Delete=2, UnChange=3, Cancel=4；代码中字符串/数字混用，判断必须同时覆盖两种形态（`[dtoStateEnum.Delete, 'Delete'].includes(x.dtoState)`）。
- 后端按 dtoState 分流：New→插入新费用行；Delete→按 yiZhuFyId 作废旧行（对未入库 ID 是 0 行 no-op，无害）；Update→更新。

### 三层交互机制（df-web-zhuyuanysz 保存链）

1. **编辑回塞**：诊疗医嘱编辑完成时（`zhenLiao.js` 医嘱完成时），旧费用（`bingRenYzFyList_old`）标记 Delete 塞回 `bingRenYzFyList`，让后端作废旧行。
2. **保存前矫正**：`index.vue` `validateErrorData`（"矫正医嘱费用dtoState状态"段）中，**医嘱 dtoState=New 时**，循环把所有非给药方式费用（`xiangMuLy !== '3'` / `!isGeiYaoFsYiZhuFyForSave`）强制赋 New。此循环若不动 Delete 费用就会**把 Delete 复活成 New**——修复后必须带 Delete 跳过守卫（`66fc74c92`/`90ad56e7d`/`b77111774`/`517d76893`/`e442b86a7`）。
3. **单价求和**：`submit_zhenLiao` 末尾 `yiZhu.danJia = bingRenYzFyList.reduce(求和)` —— 诊疗医嘱单价 = 费用行合计而非项目单价（药品/材料不同：`yaoPin.js`/`caiLiao.js` 取 `yaoPin.DANJIA1` 不求和）。**求和必须跳过 dtoState=Delete 行**（三形态 `2/'2'/'Delete'`）——回塞的旧费用标 Delete 但仍在列表中，不排除则编辑已保存医嘱后单价翻倍（DFHIS-33225：343+343=686 写 `yz_bingrenyz.danjia`；组套路径 `taoCan_zhenLiao.js` 同求和同守卫）。**最终交付落点：SP20 线 `1454404`（base `release_2.15.3_SP20_261013`），只改 `zhenLiao.js`+`taoCan_zhenLiao.js` 两处（SP20 的 `index.vue` New 矫正本已带 Delete 守卫；注意 SP20 求和段含 `jiaShouLx===-1` 负项分支，守卫不能误伤负项）**，回归测试 `tests/yiZhuKaiLi/zhenLiaoDanJiaSumGuard.test.js`（14 场景）。作废版：XJBNH 线 `f160920/95b7e2e`（三处守卫 + `zhenLiaoDanJiaDedup.test.js` 16 场景）——基线识别错误重建，见下方教训节。
4. **去重**：`uniqByXiangMuId` 只对 `xiangMuLx < 10 且 ≠ 4` 的项目按 xiangMuId 去重；**护理(24)、常规针法(26)、治疗类等 xiangMuLx>=10 全部绕过去重**。另有保存收口兜底去重 `uniqYiZhuFyForSave`（同 xiangMuId 有效费用只留一条，优先留库中行）。

### 教训：回塞行参与下游计算的每一个出口（DFHIS-33225）

来源：DFHIS-33225（新疆白鸟湖"开医嘱点确认完价格会变成双倍"，2026-11-18，`hotfix-DFHIS-33225` 最终交付 `1454404`，基线 `release_2.15.3_SP20_261013`）。**基线识别错误附加教训**：第一版按"新疆白鸟湖"推 XJBNH 客户线交付（`f160920/95b7e2e`，base `release_2.15.3_XJBNH_250922`），用户指出白鸟湖现场实际走 SP20 线后整版重建——**医院名/缩写不是发布线证据**，切基线前先核实客户实际运行线（云效字段/近期交付记录/`his-release-merge` 多发布线节）；错误基线的云效评论不可删，最终留 3 条（24376644/24378615/24377934）。

- **缺陷模式**：编辑已保存诊疗医嘱→确认后 `yz_bingrenyz.danjia` 翻倍。`bingRenYzFyList` 是「费用行 + Delete 回塞行」混合列表，**任何对它的下游读取（求和 danJia、矫正、去重、取首行）都必须显式处理 Delete 行**——清单：`submit_zhenLiao` 求和、`taoCan_zhenLiao` 组套求和、`validateErrorData` New 矫正、`yiZhuFyZiFeiSyncCopyEdit` 首行镜像（`firstActiveYzFy`）。
- **范围边界**：仅诊疗类受影响（单价=费用合计）；药品/材料单价取项目单价不求和，不回塞旧费用行。
- **排障口诀**：症状"编辑后单价/费用翻倍"→ 先查 `bingRenYzFyList` 下游读取是否过滤 `dtoState` Delete 三形态，再查后端幂等（`deduplicateNewYiZhuFy` 在该发布线是否存在——XJBNH 无此幂等属老结构、SP20 有）。
- **多线暴露**：同求和段在 SP16/SP19/SP20/RC/hnxx 等发布线同样不跳过 Delete（机理同，修复可移植）；标准线已有 `yiZhuFyDtoStateGuard.test.js`/`zhenLiaoEditFeeConsistency.test.js` 可回补客户线。

### 事故根因链（复盘基准）

- 好版本 `4233f382`（2026-7-13）：回塞只覆盖 dtoState 为 UnChange/Delete 的旧费用；未保存医嘱重编辑时上轮费用（New）直接丢弃，已保存医嘱 dtoState=Update 不触发 New 矫正 → 无重复。
- `297bed05`（2026-8-7）：改为**无条件**把全部旧费用标 Delete 回塞（本身是为修"旧费用未删除"），与既有的 New 分支强制矫正叠加 → Delete 被复活为 New；xiangMuLx>=10 绕过去重 → 一次保存新旧两条费用同时插入。截图两种形态：换项目残留（同医嘱不同 xiangMuId 各一条，任何去重都挡不住）与同项目多次累积（yizhufyid 不相邻，每次保存插一条）。
- 教训：两层各自"正确"的逻辑（回塞为了删旧费、矫正为了保证新医嘱费用是 New）叠加出回归；改动其中一层时必须把另一层的交互列为回归点。

### 费用改动强制校验（交付前必做，缺一不放行）

改动触及费用生成/回塞/矫正/去重/删除任一层时：

1. **先锁定回归源再动手**：拿到"好版本"与"坏版本"号，`git log --oneline 好..坏 -- <医嘱费用目录>` + 逐文件 diff，确认改动文件清单与唯一费用生命周期改动；禁止只按"有重复行"的表象直接去重兜底（第一刀 `uniqYiZhuFyForSave` 只挡住同项目复活，没挡住换项目残留，就是反例）。
2. **场景矩阵逐个断言"保存后该医嘱有效费用行数 == 预期，Delete 行真实作废"**：仓库已入库回归测试 `df-web-zhuyuanysz/tests/yiZhuKaiLi/yiZhuFyDtoStateGuard.test.js`（SP16 `71c0ad867` / SP17 `a69eb5b68` / SP18 `569f28f52` / 15.3 `40ce641f9` / RC `bf425b324`，运行 `node tests/yiZhuKaiLi/yiZhuFyDtoStateGuard.test.js`）。它从 index.vue 真实源码抽取矫正代码块执行，覆盖换项目残留、重复编辑、给药方式特例、原有矫正保留、字符串 Delete、非 New 医嘱 6 场景；删除/绕过 Delete 守卫会立即失败（已对无守卫旧代码验证会报错）。改动费用代码后必须跑通该测试，并补充其未覆盖的场景：①新医嘱直接保存 ②未保存编辑后再保存 ③已保存编辑（换项目/改数量/改执行科室）再保存 ④同一医嘱连续保存两次 ⑤成组医嘱（主辅药/zuHao）编辑。
3. **改 dtoState 赋值的每一行，反问三个问题**：这行会不会把 Delete 复活？会不会把 UnChange 的库中行变成 New 再插一条？该费用类型的 xiangMuLx 是否 >=10（去重保护失效）？
4. **后端配套**：确认 `df-mic-lc-zhuyuan` 幂等去重（`deduplicateNewYiZhuFy`，0c6f9b75/DFHIS-31770）在目标分支存在；前端修复不替代后端幂等。
5. **存量与终极防线**：重复费用已产生的，清理 SQL 按 `(yizhuid, xiangmuid)` 分组作废，且必须同步处理 `zy_feiyong1` 多收费用；读-判-插并发窗口只能靠数据库唯一索引兜底，推动 DBA 落地。

## 业务小节：打开链路（性能/加载慢）口径

来源：DFHIS-32938（塔城人民医院，双击打开住院病人后医嘱开立页签白屏 4~8 秒，2026-10-29 取证并落地前端并行化改造）。改加载链前先读本节，避免重复取证或重做已落地的优化。

### 打开链路时序与已落地并行化（DFHIS-32938，hotfix-DFHIS-32938 分支，2026-10-29）

原始链路（优化前取证，用于理解各步依赖；串行点已按下述改造并行化，勿按此图当现状）：

```
index.vue created:
  1. getAllCanShuList()                  // 参数批量
  2. getYiZhuKaiLiInitData()             // 合并初始化接口（与 1 无数据依赖）
  3. await Promise.all([...字典/布局段]) // getFnAvailable/GetCpData 依赖 canShuList，必须排在 1 之后
  4. getListShouShuXxByBingRenZyId()     // 手术信息，与首屏表格无关
yiZhuList created: getCanShuList（又一轮参数批量）
yiZhuList mounted:
  5. getDatGridDataLayout1()             // 表格布局，主查询不依赖布局结果
  6. getListByBingRenZyId()              // 医嘱主数据
```

已落地改造（勿回退、勿重做）：

- ①② 并行：`Promise.all([getAllCanShuList(), getYiZhuKaiLiInitData()]).catch(...)`，单个失败不阻断初始化，字段走各方法内部默认值。
- ④ 手术信息移出关键路径：created 末尾 `initShouShuXxList()` 延后执行；shouShuXxList 是响应式数据，到位后手术提示浮层自动刷新。
- yiZhuList mounted：布局请求先发不等（与主查询并行）；会话缓存 filters 优先于布局配置；无会话缓存才 `await dataLayout1Promise` 且包 try/catch（布局失败不阻断主查询，filters 保持默认）；主查询前 `await this._canShuListReady.catch(() => {})` 门控——created 参数批次（会诊分支/列可见性读 this.canShuList）就绪后再刷列+发起主查询，失败不阻断。

守卫测试：`tests/yiZhuKaiLi/yiZhuKaiLiInitTiming.test.js`（15 场景，结构断言 + 真实源码动态执行，守住上述并行化结构）。改 created/mounted 链路必须跑通它。

双击入口在 `df-web-main` `bingRenListDrawer/index.vue` `handleDbClick`；每病人一个 `tablist/bingRen.vue` 实例。

### 加载慢类需求的运行时验证方法（DFHIS-32938 实证，2026-10-29）

**错误做法**：151 旧壳 + 本地子应用产物（dev 或 prod）+ Playwright route remap `/apps/10/**` 做新版实机验证——子应用能挂到病人列表，但双击病人后医嘱开立内容区永远卡"加载中…"（懒加载 chunk 返回 200 也一样，micro children 全不可见）：旧壳与新产物的 qiankun 懒加载/挂载协议集成差异，与业务改动无关。不要在此路径堆时间（本次烧掉数小时才止损）。

**正确做法**：
- 去掉 remap 直连 151 原生（线上旧版本）= 改前基线：`page.on('request'/'requestfinished')` 记录双击后 winbff-linchuangzy/datalayout/canShuXxWh 各接口时序，同时证明验证环境与脚本流程健康。
- 151 基线实测（2026-10-29 旧版）：双击→组件挂载约 630ms；参数批量约 157ms；合并接口约 175ms 且**串行于参数之后**；布局约 105ms；主数据约 386ms；双击→主数据完成约 1.25s；高 RTT 现场（塔城类）按每段 RTT 放大即视频中的 4~8s 白屏。
- 新版收益表达 = 结构守卫单测（见上节）+ 基线串行段消除量；新版实机渲染验证留给开发测试的真实部署形态，代理形态不得冒充实测证据。

**Playwright 脚本细节**：验证环境科室选"测试住院科室"（27 个测试病人）；登录配方复用 `dfhis-e2e-reuse` 的 `scripts/DFHIS-32044/e2e/lib.js`，凭据在 `~/.dfhis-e2e-env`；病人卡片"床号"与"床"是分离叶子节点，选卡片要向上找含"岁/住院号"的容器再用 `mouse.dblclick` 坐标双击（按 `^\d+床` 正则匹配会命中筛选标签）；判定"可交互"别匹配文本"加载中..."——实际 DOM 是"加载中"+中文省略号"…"，匹配 `.el-loading-mask` 或 dx loadPanel 更稳。

### 残余优化候选（下一轮）

- 后端 `df-bff-lingchuangzy` `BingRenYzController.getYiZhuKaiLiInitData` 内部 `panDuanSanJiQx` 按权限循环串行 RPC，可并行化。
- `getListByBingRenZyId` 中会诊医嘱逐条 `await getListByYiZhuId(item.yiZhuId)`（yiZhuList.vue），可合并批量。

### 已上线的历史优化（DFHIS-29241，2026-01，勿重做）

- 合并初始化接口 `getYiZhuKaiLiInitData`：后端 `df-bff-lingchuangzy` `BingRenYzController`（残余串行 RPC 候选见上节）。
- 仓库内有优化记录目录 `src/pages/bingRenTabs/yiZhuKaiLi/优化记录/`（filterTableData 单次遍历、字段白名单、按需加载、合并接口、虚拟滚动）。**做性能需求第一步先读这个目录**，再找残余候选。

### 陷阱

- **YiZhuKaiLi 页签必须保持同步 import**：`tablist/bingRen.vue` 中有注释"不要异步加载-不然打开的时候页面会有一点灰色的时间"。性能优化不能简单改回异步 import，只能做链路并行化/分帧渲染/延迟非关键区。
- "请先录入诊断!"警告是开立前置校验，不是加载链路缺陷，不要往加载慢上归因。
- 改 created/mounted 时序仍属"修改医嘱开立核心代码"：硬性测试规则适用，跑通 `tests/yiZhuKaiLi/yiZhuKaiLiInitTiming.test.js`（守住并行化结构）+ `tests/yiZhuKaiLi/yiZhuFyDtoStateGuard.test.js`（守住费用矫正）防回归。

## 业务小节：开立单价与物品核销一致（卫材/药品，DFHIS-32856）

来源：客户反馈"门诊医生站和住院医生站开立后卫材医嘱价格与物品核销实际卫材需要保持一致"（2026-10-30）。先读本节再查价差；**不要改 `getYaoPinSxXxbyJiaGeId` 的返回语义**。

### 价格口径三分（唯一事实）

| 环节 | 取价 | 数据来源 |
| --- | --- | --- |
| 下拉/动态方案查询 | 库存当前零售价 | `winbff-jichufw/DongTaiCx/getShuJuList`：卫材 `v_gy_cailiaokczt.danjia`（= `ejk_kucun1.danjia`），药品 `V_GY_YaoPinKCZT_LC.lingshoujia` |
| 选中后行单价（缺陷点） | 字典维护价 | `getYaoPinSxXxbyJiaGeId`（ykf-yaokufang）的 `danJia` ← `gy_yaopinjg`（`CHANDIJGLX=DANJIA` + 价格体系） |
| 发料/核销 | 批次零售价 | `piCiKcId` 对应批次的 `lingShouJia` |

动态方案行字段：卫材 `DANJIA`、药品 `DANJIA1`，行内 `YINGYONGID` = 库房/二级库应用 ID。入库调价后字典价未同步，就会出现"下拉价 ≠ 行单价"。

### 正确修复姿势（前端选中路径覆盖，取不到回退字典价）

`null` / 0 / 负数 / 非数字都视为取不到，保持原行为：

- 门诊 df-web-menzhenysz：`src/utils/dongTaiJiaGe.js` 的 `resolveDongTaiJiaGe(schemeRow)` 读 `DANJIA`；在 `cmpJianChaCz/mixinsEditTable.js` 调 `StepOfGetYaoPinSxXxbyJiaGeId` **之前**写 `CurrentResponseContext.ResponseEntity.lingShouJia`（复用西成药处方 `lingShouJia = 方案 DANJIA1` 的既有通道）；一物一码卫材路径同样写 `yiZhu.lingShouJia`。
- 住院 df-web-zhuyuanysz：`src/pages/bingRenTabs/yiZhuKaiLi/utils/kaiLiDanJia.js` 的 `resolveKaiLiDanJia(schemeRow, kuFangYyId)` 读 `DANJIA ?? DANJIA1`，**仅当方案行 `YINGYONGID` 与最终取属性用的库房 ID 字符串相等才采用**（防药房/二级库自动切换后混用他库价格）；在 `kaiZhu-F1/mixins/caiLiao.js`（卫材）、`yaoPin.js`（药品）取到属性后覆盖 `yaoPinShuXing.danJia`。
- 费用录入 df-web-zhuyuansf：`src/pages/feiYongCl/feiYongLr/utils/dongTaiDanJia.js` 的 `resolveDongTaiDanJia` 读 `DANJIA ?? DANJIA1`；在 `getYaoPinFeiYong1Xx` 内覆盖 `feiYong1.yaoPinMcCd.danJia`，且必须在计算结算价/标准价之前。

改动必带测试（三仓各一份）：menzhenysz `tests/unit/dongTaiJiaGe.spec.js`、zhuyuanysz `tests/unit/yiZhuKaiLi/kaiLiDanJia.spec.js`、zhuyuansf `tests/unit/dongTaiDanJia.spec.js`。覆盖：正常取方案价、缺失/0/负数/非法文本回退、药品 `DANJIA1` 兼容、住院库房不一致回退。

### 已知剩余差异（向产品/客户说明口径）

即使行单价已取库存当前价，核销按出库批次零售价；同一卫材多批次价格不同时仍会有批次差，彻底一致需做批次预占锁价（产品决策，不是前端 bug）。

## 业务小节：卫材保存库存校验库房口径（实际二级库 vs 归属库房，DFHIS-32995）

来源：DFHIS-32995（海宁皮城康复"耗材正常有库存提示库存不足无法开立"，2026-11-02 根因确认）。**症状签名**：开立界面按执行科室二级库显示库存充足（医学影像科 1300），保存/提交弹窗却按归属病区库房校验（康复八病区 0）拦截。凡"界面有库存、保存报不足"先查本节，不要先怀疑库存数据或后端。

### 双字段机制（唯一事实，代码注释原文口径）

caiLiao.js ~1358 注释："材料配置科室用于医嘱/费用归属；二级库应用只用于属性及库存查询。"

- `currentYaoPinShuXing.kuCunYyId` = 真实二级库（按参数 `公用_卫材开立默认执行科室规则`、erJiKuKsBq.ejkId、UDI erJiKu 解析）——普通材料与 UDI 的明确库存上下文；缺失与失效须分别处理，SPD 扫码库以其既有写入链路为准（见下）。
- 归属库房字段（同处 ~1360 设置、~454 存入医嘱，定位用该注释锚定）承担医嘱/费用归属，**不代表库存**。
- 卫材走 EJK 库存（HIS 事实卡 INP-187），与药房口径不同。

### 缺陷点（RC_2.16.1_250514@8e3900824 行号锚点）

- 子表单 `caiLiao.js checkWeiCaiKuCun`（~1040，~1053）：`kuFangYyId: item.yaoPinShuXing?.kuCunYyId || 归属字段 || 首费用kuFangYyId`——这是原子侧取值，只能证明与父侧不同；换科室后属性可能过期，不能将其无条件视为最终正确规则。
- 父页面 `index.vue checkKuCun`（~4866）卫材分支（~4871）：参数 `药品请领_药品请领模式` 1/2/3 三个分支全部 `kuFangYyId: item.归属字段 || item.bingRenYzFyList[0].kuFangYyId`——**漏 kuCunYyId 层**，与子表单不一致即缺陷；~5528 保存前调用，保存/提交共享此校验。药品分支（~4941 后）独立，不受影响。
- 判读返回时 kuCunYyId 对 `erJiKukeShiList` 显示库房名（~4925），可用来确认请求实际打了哪个库。

### 错误做法

- 以为界面显示库存 = 保存校验口径（两处口径分裂正是缺陷本身）。
- 改归属字段语义或"统一"成单一字段——会破坏医嘱/费用归属链。
- 凭空把校验库房改成当前病区；照搬 15.3 发布线的 `utils/weiCaiKuCunEjkId`（index.vue 4619/5290）整套 UDI 模式——RC 线无此文件，发布线逻辑差异大，禁止整套移植。

### 一科室多库：已证实的初版返工陷阱

2026-11-02 独立测试推翻了初版“优先对照首行即可”的方案，不能再将其当成最终落点。`df_zhushuju.ejk_keshidz` 的唯一约束仅为 `(ejkid, keshiid)`，152只读查询证实同一科室可同时映射三个二级库；后端 `getListEjkKsDz` 返回全表、保存无科室唯一性限制。因此多库是合法配置，不可称作罕见配置或数据错误。

- 展示 `getWeiCaiZhiXingKs` 可按当前材料有货批次把次库写入选项；父保存用 `dyEjkList.find(keShiId)` 却取首库，会重新出现“显示有货、保存误拦”。必须动态执行展示、子完成、父保存三处，断言同一行查询同一库；仅测试工具函数或仅测一科室一库会漏检。
- UDI 弹窗的实际 `erJiKu/kuCunYyId` 与材料归属应用允许不同，同一科室多库时更不能被首行映射覆盖。SPD 的 `spdSaoMaLx` 路径已把明确 warehouse 写入既有医嘱库房字段，库存解析优先沿该字段/原费用库，再回退属性；UDI 则优先属性真实库存库。两条显式选库路径均先于普通选项/科室映射处理，不能用统一的“属性总优先”覆盖 SPD 扫码结果；仍保留各自原库存检查适用范围。
- 父页面逐行库存上下文不能从当前F1全局选项猜测。子确认若保留最终库存上下文到既有医嘱属性，应复制属性对象，避免不同医嘱共享引用；必须覆盖两材料两库、换科室、复制编辑、显式选库及真实缺货不自动换库。
- **缺库存属性与旧库存上下文失效必须区分**（同会话补证后的修正合同）：场景是历史/复制行缺属性，或编辑换科室后原库存上下文失效。错误做法是因缺属性、只有一个映射库或缺对照就直接重新选库。正确做法：父保存缺属性时，无论单库/多库映射，均沿用本行原归属库房字段或首费用库房；子确认若有当前材料实际下拉中的明确选库，可保存该确定上下文供父层沿用；已有普通属性库命中当前科室任一映射时保留，对照缺失也保留已有属性。仅已有库存上下文已失效且当前科室映射唯一时重解析；失效且多库仍沿原行投影，不声称还原了历史真实选库。
- 编辑链 `handleEditWeiCai` 先 cloneDeep，随后刷新当前材料选项，再经子确认；应沿该已有路径取得换科室后的库房。回归须分别覆盖“缺属性+唯一映射”和“已有上下文失效+唯一映射”，两者不能共用“按映射重选”的期望；另测有效属性库非首行、无对照保留属性、调整映射顺序不改变已确定库。
- 库存接口桩须按请求库返回对应不足行。无条件返回其他库缺货会造成修复后假失败；修正桩时保留主业务断言和原失败证据。

当次反例与只读证据见需求归档 `testing-report.md`、`evidence/testing/ejk-multi-mapping-db-evidence.md`、`tests/yiZhuKaiLi/weiCaiMultiEjkWarehouseConsistency.test.js`。缺属性与失效上下文的兼容边界见 `requirement-discussion-final-evidence.md` 和最终 `REQUIREMENT_DISCUSSION.json`（会话 `1d39be97-23bd-4794-978f-dc8ca9e9a256`）；纠正实现及动态回归证据见 `evidence/implementation-correction/implementation-report.md`。讨论通过只代表可编码，局部动态测试不能替代独立 build/UI 与医院验收，也不能沿用初版通过记录作为修正后的交付结论。

### 子确认回退不能变成确定库存上下文

来源：2026-11-02 会话 `fd403563-f7c5-4c93-b774-9efa3f5c85d3` 纠正轮。证据等级：真实源码动态执行 + 合成库存接口桩，修正前后日志对照；不是医院在线复现。

- **场景**：子表单既无当前材料的明确库房选项，也无库存属性，只能沿本行归属/首费用库回退；父保存随后会按库存属性是否存在、是否失效分支解析。
- **错误做法**：把解析返回的回退值一律写成库存属性。这样把“无上下文”变成“已有但失效”，父层遇到唯一映射便再次换库；两处调用同一 helper 仍可能子查原库、父查映射库。
- **正确做法**：无选项且无库存上下文时保留无属性状态；仅当前实际选项、已有库存上下文或 UDI/SPD 明确选择才写回本行属性。回退值只用于此次请求，不能凭空提升为确定选库证据。
- **验证**：动态执行真实 `submit_weiCai` → 子校验 → submit 传父 → `checkKuCun`，同时断言属性是否存在、提交对象与两次实际请求库房。覆盖缺选项下的归属回退、费用回退、单库与多库；仅分别调用 helper 或预先补齐属性会漏检。失败锚点 `child-missing-context-before.log` 的 D1/D2/D3-child，修正后同一断言保留并通过。

### 同根因第二单：DFHIS-33003（2026-11-04，海宁皮城康复医院）

DFHIS-33003 与本节 DFHIS-32995 是同一父子双链路口径（子表单确认按真实二级库 `kuCunYyId`，父保存 `checkKuCun` 只按归属字段），不另立技能；以下只补复现与验收增量：

- **确定性复现**：用当前 RC 的真实 `checkKuCun` + 合成医嘱 + 按请求库分别返回的库存接口桩，三种请领模式各跑一次，对比「医嘱属性实际库房 A vs 保存库存请求库房 B」；三模式同向即坐实。无条件返回其他库缺货会造成修复后假失败。
- **患者级真实链路验收（152）**：选住院次前先只读核验「在床/当前住院次」并冻结基线（配方见 `dfhis-e2e-reuse` 的 152 合成患者节）；断言子确认与父保存的库存请求库房/材料价格/数量完全一致；新增医嘱保存后经正常业务入口删除并只读回读，基线零差异、新记录转正常删除态。
- **验证组合**：多库映射 54 场景 + 库存 22 场景 + SPD/UDI 回归；卫材 Jest 34 用例。该仓 utils 裸 node 直跑可能假失败，以 jest 为准绳。
- 护士站同类症状是另一仓另一链路：`dfhis-zhuyuanhsz-haocai-kucun-tishi`，先确认页面归属再选口径。

## 业务小节：给药执行科室（geiYaoFsZhiXingKs）编辑禁用矩阵

来源：DFHIS-32981（塔城人民医院"已复核医嘱的给药执行科室不允许修改"，2026-11-01 定位）。**场景**："已复核/已执行医嘱的某字段不允许修改"类缺陷。**错误做法**：只读仓库内 `kaiZhu-zhiXingKeShi.md`（只讲开立取科室链路，不含禁用矩阵）就以为链路已覆盖，或去后端找状态校验。**正确做法**：直接查编辑回填函数 `kaiZhu-F1/mixins/yaoPin.js setFormItemDisable_yaoPin_inEdit` 与 `caiLiao.js setFormItemDisable_caiLiao_inEdit` 的 `formItemDisable` 分支矩阵，前端锁。

### 口径（2026-11-01 代码核实）

- 字段链：`formData.geiYaoFsZhiXingKs`（kaiZhu.vue 表单项，提交映射 `yiZhu.geiYaoFsZxKsId/Mc`）受 `formItemDisable.geiYaoFsZhiXingKs` 控制。
- 矩阵盲点（缺陷根因）：两个 `*_inEdit` 的已确认/已执行/已停止/已撤销分支禁了 zhiXingKs、geiYaoFs 等一整排字段却**不锁 geiYaoFsZhiXingKs**；修复前全链路只有参数 `医嘱开立_用药科室使用方式`=1（0 不显示 / 1 按给药方式配置不可改 / 2 所有科室 / 3 所有病区 / 4 科室+病区）才统一禁用。caiLiao.js 新开立态函数（~1555 行）同款参数禁用无状态守卫属正常——新开立医嘱无已复核态。
- `yiZhuZtEnum`：0 已删除 / 1 未确认 / 2 已确认 / 3 已执行 / 4 已停止 / 5 已撤销；状态值数字/字符串双形态，守卫写法 `![yiZhuZtEnum.WeiQueRen, '1'].includes(yiZhuZt)`（与 dtoState 双形态约定同源）。
- 范围判定实证：草药编辑弹窗无给药科室字段，不涉及；后端 df-mic-lc-zhuyuan 仅 DTO 有字段、**无状态校验**——此类"禁改"需求必须前端锁，不能指望后端兜底；同类先例 DFHIS-23698（开始/停止时间禁改）同为 formItemDisable 前端修复，且其代码注释锚点就紧邻本次追加位（yaoPin.js ~698 / caiLiao.js ~288），新增守卫沿此惯例放参数=1 块之后。
- DFHIS-32981 修复落点：两个 `*_inEdit` 末尾追加状态守卫（yaoPin 追加在既有参数=1 块之后；caiLiao 原无参数=1 兜底，同位置**先补齐参数=1 统一禁用再追加守卫**，两入口行为对齐——此后卫材编辑入口参数=1 也会锁，属补齐的新行为非回归）+ 守卫测试 `tests/yiZhuKaiLi/geiYaoFsZxKsEditLock.test.js`（动态执行真实源码，38 场景：状态 2/3/4/5 双形态置 true、状态 1 不置、0/undefined fail-closed、参数=1 回归保留、既有禁用不回退、yiZhuEnum 源码交叉校验、草药/文本/诊疗不经过两函数的负例结构断言）。
- 解锁安全前提（2026-11-01 实施时核实）：`formItemDisable.geiYaoFsZhiXingKs` 全仓写入点全部 `=true`；`kaiZhu.vue` 的 `this.formItemDisable = getFormItemDisable()` 整体重置只发生在 `clearFormData`（会话末回新增模式），编辑流程内无任何路径把该键置回 false，守卫不会被洗掉。
- DFHIS-32981 实施状态（2026-11-01 会话收口，评审核实回执修正）：hotfix-DFHIS-32981 提交 `c751eb0c9`（yaoPin.js +4 / caiLiao.js +8 / 测试 +182，提交信息精确为需求 URL 无 trailer）并**已推送 origin**；两测试 node 直跑通过，且做过变异验证（删守卫→测试 exit 1→恢复→exit 0）。**运行时验证已收口**：152 四栈（9000+bui8034+8028+hsz8016）组件级运行时断言 PASS（12:37 回执：参数=2 缺陷形态，7 用例 zt≥2/0/undefined 双函数锁定、zt1 双形态可编辑；列表双击 UI 全链路因壳双帧与"不存在病区ID"环境问题未走通，编辑 wiring 属未改动既有代码，由单测+组件级断言覆盖，配方见 `dfhis-e2e-reuse` DFHIS-32981 行）。**云效回写已完成**（均独立回读确认）：附件 1291f79e（67KB）、交付评论 23976865、客户端变更字段追加、状态=开发测试、负责人/唯一参与人=陈体云（665ffde22067c6f595f49ef1）、竺帅江移出两字段；剩余仅发布后页面级复测（用下条锚点）与生产验收。
- 页面级复测锚点（2026-11-01 快照）：152 预发库参数 `医嘱开立_用药科室使用方式`=2（字段可见、缺陷可复现）；「测试住院科室」可用 SQL 筛出同时含执行中与未确认药品医嘱的病人（当日 4444444：35 条执行中 + 3 条未确认，应用归属 100101 医生站可双击编辑），恰好构成"锁定断言 + 可编辑对照"双场景。病人医嘱条数是快照数据，复测前重新查库。

## 业务小节：给药科室/执行科室跨院区过滤（住院医嘱_允许跨院区开立医嘱，DFHIS-32317）

来源：DFHIS-33009（巩留县医共体"住院医嘱给药科室按院区过滤"，2026-11-03 开发侧取证；上溯旧单 DFHIS-32317，提交 `ad66ee687`，2026-09-04，基线 `release_2.15.3_250515`@`b232ab958`）。**症状签名**：多院区客户截图反馈"给药科室/执行科室下拉能选出其他院区的同名科室"。凡"现场候选列表跨院区"先查本节——过滤代码可能早已在库，异常多半是现场版本/参数/字典数据问题，不是缺代码。

### 口径（2026-11-03 代码核实，单一事实）

- 过滤落点：kaiZhu-F1 `inputs.js` 861-866（给药科室半区）与 ~954-958（执行科室半区）。`canShuList['住院医嘱_允许跨院区开立医嘱'] === '1'` → 不过滤；否则 `filter(item => item.YUANQUID === activeApp.yuanQuId)`。**YUANQUID 缺失（字典找不到对应科室）视为不匹配当前院区，一并过滤**（严格相等，与门诊 mixinsEditTable 同口径）。
- 联动边界：参数=1 时给药科室与执行科室两个选择器的**科室半区同时放开**，读同一参数；**病区半区与材料执行科室在任意参数取值下始终限当前院区**。现行代码不存在"仅执行科室可跨院区"或"仅给药科室收紧"的中间语义——要这种粒度必须改代码。
- 参数解析链（后端 df-mic-jichufw `CanShuServiceImpl` 219-234/129-131）：应用级 → 系统前2位 → `'00'` → 前端声明默认 `'0'`（kaiZhu.vue ~1873-1877）。参数维护界面保存会自动清 Redis 缓存（`readCacheCanShuZhi/writeCacheCanShuZhi`，:417-420），改参数不用手动清缓存。
- 过滤只作用于**下拉候选**，历史医嘱保留已选值仍可查看；这是预期行为不是缺陷。
- 回归测试：`tests/<医嘱开立目录>/zhiXingKsYuanQuFilter.test.js`（10 场景 + 5 结构断言：科室/病区/混合、参数开关、给药方式接口二次过滤、异院区同名科室）。改这两个半区必须跑通它。

### 排障路径（现场异常归因顺序）

**错误做法**：看到"能选别的院区科室"就当缺功能开新单开发；或用 HIS MCP 查到预发参数=0 就断言现场也是 0。

**正确做法**：按四项现场取证归因，再决定动不动代码——①现场前端构建版本（是否含 2026-09-04 修复）②参数实际值（维护界面/只读 SQL 查 gy_canshu）③当前应用院区ID（appInfo.yuanQuId）④异常候选在字典里的 YUANQUID。旧版部署 / 参数配了 1 / 字典院区ID错配，三者都能造成同一截图异常，仅凭截图无法区分；MCP 只读参数只反映所连环境（预发 0、缺省 0、应用 00），**不能推出客户现场配置**。若现场要求"仅给药科室永远收紧、执行科室保留跨院区"，才是真实代码差，按联动边界评估。

## 业务小节：卫材执行科室下拉空白与库存刷新断链（DFHIS-33293，2026-11-20）

来源：DFHIS-33293（新疆巩留医共体，实际为 HIS 项目），df-web-zhuyuanysz SP20 基线 `release_2.15.3_SP20_261013`。**初版提交 `58dacc0a5` 已在同日独立代码审核中判为不通过，不得单独作为最终修复合入或移植。** 初版虽让空下拉出现选项，但未恢复字典选择后的库存刷新，并引入库存筛选和默认执行科室回归。修正提交 `db7d4c99d` 已独立复审 PASS 并推送到 `feature-DFHIS-33293`；证据为源码审查 + 定向/全量单测，现场 UI 与真实保存仍待开发测试验收。

### 已证实的首个分歧：字典回参没有触发库存刷新

- 触发入口为 `caiLiao.js checkWeiCaiKfSj` 清空执行科室并自动打开下拉，随后进入 `querySelect_caiLiaoZhiXingKs`；但“下拉为空”只是症状，不能据此直接把空列表过滤当成根因。
- SP20 字典弹窗用 `kuCun1XxList` 展示库存，开立端 `onChooseWeiCai` 却只从 `ZONGKUCUN` 取库房 ID 来触发库存刷新。审核用同一份合成响应走“弹窗确认→开立下拉”：库房映射有效、库存为 55，修复前后库存刷新调用均为 **0 次**；初版修复后虽有两个选项，库存仍为空。仅补入 `ZONGKUCUN` 作对照，基线与初版都能显示库存 55。
- 因此后续修复应先接通“字典回参→库房 ID→库存刷新→候选库存”的链路，不能再把现场现象直接归结为二级库映射缺失，也不能只以“下拉有选项”验收。

### 初版两项已证实回归，禁止复用

1. `inputs.js querySelect_caiLiaoZhiXingKs` 初版在“库存和关键字共同筛选后的结果为空”时回退为全部院区+关键字候选，等于撤销库存限制。同院区 A 有库存、B 库存为 0，保持“不包含无库存”并搜索 B：基线不返回 B，初版却返回 B，绕过 DFHIS-24223 既有规则。任何兜底都不能用搜索后的空结果触发库存过滤旁路。
2. `caiLiao.js onChooseWeiCai` 初版把名称解析失败与执行科室回退耦合：材料默认科室 C 有二级库映射但名称解析不到时，静默改用开单科室 A，后续库存校验库房也随之从 C 的库房变成 A 的库房。补显示名称和更换执行科室必须分开；默认科室不可用时应提示用户重选，而不是仅因名称缺失静默改科室。

### 最终修正（db7d4c99d，2026-11-21 独立复审 PASS）

- **字典回参契约**：`onChooseWeiCai` 在原 `ZONGKUCUN` 未提供库房列表时，读取 `val.kuCun1XxList`，并兼容 `val.KUCUN1XXLIST`；从明细取 `yingYongId` 后调用 `getWeiCaiZhiXingKs`，恢复候选库存。SP20 字典弹窗的大写化是**浅层行级变换**：两种列表键可指向同一数组，数组元素仍保留驼峰 `yingYongId/kuCunSl`，不要把元素也误读成全大写；该插件链路没有 `ZONGKUCUN`。原 `ZONGKUCUN` 分支保持优先，不能与字典列表重复触发刷新。
- **库存空列表的合法兜底边界**：`querySelect_caiLiaoZhiXingKs` 只在当前院区、执行科室范围预过滤后，**完全没有任何 `Number(KUCUNSL) > 0` 候选**时关闭库存过滤；不能因“库存 + 关键字”联合结果为空而回退。这样库存信息完全缺失时避免死局，同时直接搜索无库存科室仍返回空，守住“不包含无库存”。
- **名称解析与换科室解耦**：配置了材料默认执行科室但名称解析不到时，用未解析标记保留空科室并走既有“执行科室不能为空!”拦截，让用户重选；不得静默回退到开单科室。未配置材料默认科室时，原开单科室兜底和置顶排序不变。
- **验证证据**：定向测试 `S1-S13 + R1-R5` 与结构断言通过；`tests/yiZhuKaiLi/*.test.js` 34/34 通过；同一测试对初版 `58dacc0a5` 在搜索无库存科室负例 S2b 如期失败。定向 eslint 的 4 项均为基线已有，本轮零新增。复审无 important 级新问题；真实壳“字典选卫材→下拉→保存”未跑，不得写成 UI 已验收。

### 复用验收门

- 动态执行真实“字典确认→`onChooseWeiCai`→库存请求→`querySelect_caiLiaoZhiXingKs`”链路，至少断言：库存刷新实际调用次数、请求库房 ID、候选行库存、空下拉是否恢复，而不是只断言选项数量。
- 必带负例与既有行为保留：有库存候选时结果不变；“不包含无库存”下直接搜索无库存科室仍不返回；名称缺失不更换材料默认执行科室；默认科室确实不可用时给出重选提示。
- 初版 `tests/yiZhuKaiLi/weiCaiZhiXingKsKuCunFallback.test.js` 的 12 场景和既有 37 个回归全绿仍未覆盖上述关键链路，是“测试数量足够但鉴别力不足”的反例。修正测试必须加入库存刷新调用与搜索负例，并对基线/新版跑同一探针；测试绿不能替代完整链路审核。
- `checkWeiCaiKfSj` 注释所称“展示全部科室”不能当业务口径，仍需核对实际过滤条件。测试员截图中的基础字典维护页（离院方式）与本缺陷无关联，不能据此把问题归因成字典维护。

### 后续修正与边界复核（2c818f83d，2026-11-21）

- **套餐展开同族缺陷**：`taoCan.js setZhiXingKsAndKuFangYyId` 在套餐执行科室、病区均未命中二级库对照后，材料默认科室 `caiLiaoMrZxKs` 为数字 `8341`、对照表 `keShiId` 为字符串 `"8341"`，严格 `===` 失配导致套餐卫材行执行科室空白。该处查找已改为 `String(d.keShiId) === String(weiCaiZhiXingKs)`。同一测试对 `db7d4c99d` 对照失败 T1，追加提交后 S1-S13、R1-R6、T1-T6 和结构断言通过；36 个可直跑医嘱测试文件全过。追加提交 `2c818f83d` 已推送并通过独立复审，无 important 级新发现；验证仍限源码与单测，真实壳 UI 和真实保存尚未验收。
- **入口先于结论**：此前暂定“字典弹窗导致 `getConetKuCun` 悬浮库存网格恒空”不成立。模板调用只位于复合搜索建议表（index.vue:234/314），字典确认行不进入该入口；不能仅凭同一个 `ZONGKUCUN` 字段缺失就推断存在用户可见回归。先定位模板/事件实际调用者，再决定是否改代码。
- **药品路径的已证边界**：`onChooseYaoPin` 基线已优先读取 `ziDianXuanZeYaoFang`，选中库存行时药房可取；未选库存行时不自动切换库存，不等于本缺陷的执行科室空下拉。不能把所有 `ZONGKUCUN` 消费者不加区分地归为同一缺陷。
- **评审意见须动态证实**：关于 `if (mrZxKsMc)` 会把科室名 `'0'` 当未解析的意见是误报——非空字符串 `'0'` 为真值，`||` 链已跳过空串，既有真值判断与显式空判在这里语义相同。曾写入的无效加固已回退，R6 只作既有行为钉住。审查结论先跑最小探针，避免把评审建议直接变成无行为收益的代码改动。

## 关联技能

- 交付前自查与重打开复盘：`dfhis-reopen-lessons`
- 后端幂等与缓存一致性：`dfhis-rule-cache-consistency`
- 构建/发布验证：`his-workflow-harness`
- 医嘱套餐/组套切换时右侧明细旧响应覆盖新选中项（DFHIS-32907）：`dfhis-frontend-async-loading`
- 病区会诊医嘱保存链（会诊单先落库、医嘱状态冲突回滚只删新增单致 kezhixbz 残留）：`dfhis-consultation-orders`
- 住院药品医嘱撤销/停嘱的自动退药判定与给药方式附加费冲退上游（`shouldAutoReturnDrug`、自备/嘱托领药方式 3/4、DFHIS-33208）：见 `dfhis-tuiyao-qingling-chain`「上游：医生撤销/停嘱药品医嘱」节
- 医嘱列表右键菜单项过多被窗口裁切、没有滚动条（`generateRowMenu` → df-dx-table → DevExtreme ContextMenu）：`dfhis-devextreme-context-menu-clip`

## 草药限品种：编辑旧明细与新选药混合（DFHIS-32927，2026-11-02）

住院已存草药明细可没有 yaoPinLx，新选药通过 yiZhuUtils 填该字段。计味不能写“有任一行带类型就只统计带类型的行”：27味里26条旧明细+1条新明细会误算1味。插件222（弹窗）及17（按组合并）按有效药味明细计数，门诊分类字段口径独立保留。用同构假数据（全带类型或全不带类型）会漏掉此回归，必须加混合形态、肿瘤25/26、编辑27、自费、保存合并等例子。

iframe 子应用 main.js 的 runIndepent 将 Launcher 标志写到 window.isDfHisLauncherStart；门禁只读 window.chrome.isDfHisLauncherStart 会漏掉这种挂载。兼容宿主注入标志，测试不要为了通过先手动设 chrome 标志。真实宿主形态、源码条件回放、完整部署验收分别记录。关联灰色遮罩根因见 dfhis-frontend-async-loading 的同单小节。

该需求修复是前端+插件双件套交付：计味门禁在插件（haining-plugin/zhongYaoXianE.js，打 199/152 各自 zip 且保留各环境原锚点ID），空回调清理与弹窗生命周期在 df-web-zhuyuanysz。只发一件修复不完整——只有前端无法修复计味漏算，只有插件无法消除灰色遮罩。部署前核对 222/17/2 锚点绑定与院区范围，更新后须重新登录再复测。

## 业务小节：复制医嘱自费/加急标志同步与费用控制静默中断（DFHIS-33150，2026-11-12）

来源：2026-11-12 会话 `0e69ba8d-5ea2-4958-b789-adfecd88378b`。场景是复制未提交医嘱后，在开嘱面板勾选自费/加急并确认，列表标识没有变化。证据分为源码与定向回归、152 门户挂本地修复版的页面验证、受控空响应注入；未取得岳西现场实际费用控制报文，不能据此断言医院根因。

### 自费同步与提交中断分开取证

- **错误做法**：将“复制清零、New 行未同步、首费用行覆盖”直接写成医院已确认的三层根因，并要求三层都改；或凭列表未变化排除所有渲染问题。
- **正确做法**：复制链清零属于既有行为，保留它。编辑未落库复制行会重建 New 费用行，原自费同步只处理 UnChange，因而 New 行可能保留打开编辑时的旧标志；但后续费用控制正常处理仍可能补写标志。只有追踪费用控制实际走了哪个分支、尾部镜像哪条费用、是否最终 emit，才能判断此次丢失点。首行若为 Delete，裸取 `[0]` 又会把旧值镜像回医嘱；这与整次提交早退是两种不同机制。
- **取证顺序**：记录确认前后 `checkList`、医嘱与费用行标志、`dtoState`、费用控制实际返回及 submit 是否发出，再按 `yiZhuId` 对照列表行。自费与加急同时不变时检查提交是否 `return false`；没有 emit 的旧行不能仅凭外观判为刷新缓存错误。不同医院表现不同只能提示版本/配置/报文差异，不能直接归因为某院命中某条分支。

### 加急旧图标注释是迁移，不能恢复成双图标

- **场景**：`yiZhuList.vue` 的 `getYizhuGridview` 中加急图标 push 被注释，容易误判为“加急未实现”。
- **错误做法**：仅看到这行注释就取消注释，或把自费费用行同步缺陷直接套用为加急字段的根因。
- **正确做法**：查同文件的 `getJingShiIcon` 与 `formatTableRow` 调用链；加急已在医嘱名称前的警示图标中由 `row.jiZhenBz === 1` 生成“急”，恢复旧位置会重复显示。主药提交直接从 `checkList` 设置加急，检查完成提交后的字段与实际图标，并保留旧位置注释。会话中的只读历史分析及最终 C/D 页面验证均支持这一口径。

### 费用控制空数组与异常提示

`zhuangtai && feiYongKzJgList` 会对空数组 `[]` 放行，后续读取 `[0]` 的属性可抛 TypeError；外层仅 console 的 catch 会取消本次提交却无界面提示。这是代码可达的失败分支。受控空响应验证只能证明修复后能提示并阻止修改，不能证明医院当时返回空数组。

- 自费同步覆盖 New 行（`[dtoStateEnum.New,'New',0]`；勾选→2/1、未勾→0/0），保持 New 的 dtoState；UnChange 行仍同步并转 Update；Delete/null 跳过。保留费用状态机，不能为了刷新把 New 改为 Update 或复活 Delete。
- 尾部镜像第一条非 Delete 费用行（`firstActiveYzFy`），不再裸取 `[0]`。
- 空数组先检查长度，显示“费用控制返回结果为空, 已取消开立”并返回 false；费用控制与给药方式费用 catch 显示保存失败。`error === 'cancel'` 是用户主动取消，应豁免错误提示。
- 不顺带恢复已撤销的 DFHIS-33096 `KzJg.ziFeiBz` 判定；这次修复不重新定义费用控制成功时的业务规则。

### 回归与可复用页面配方

- `tests/yiZhuKaiLi/yiZhuFyZiFeiSyncCopyEdit.test.js` 从真实源码抽取同步/镜像代码块，覆盖 New 正反向、UnChange、Delete、首有效费用及空数组/catch 结构断言。改费用代码时同时跑 `yiZhuFyDtoStateGuard.test.js`；局部源码块通过不能代替完整提交与保存回读。
- 本次基线 `c71c232eb` 的全量医嘱套件有 6 个同样失败：caiLiaoKuFangConsistency / geiYaoFsWeiCaiYiCiYl / linShiChangQiPinCi / pinCiLingYaoLiangRecalc / weiCaiFyConvergence / xiYaoChuFangQuanBatch。下次须按明确基线重新对照，不沿用固定失败数，也不在提交后用浮动 HEAD 冒充修复前版本。
- 最终本地修复版完成四场景：真实响应下勾自费；空响应提示且行不变；恢复真实响应后自费和加急均显示；取消两项后医嘱及费用标志归零。该证据仅覆盖面板确认到列表，不含正式保存后落库/计费与医院发布验收。
- 已入库的脚本、HTTP `returnData` 与 BUI `feiYongKzJgList` 区别、API 缓存跳过、门户层提示定位，统一复用 [dfhis-e2e-reuse 配方](../dfhis-e2e-reuse/scripts/DFHIS-33150/e2e/README.md)，不要重新按旧“E2E 未跑通”记录编写脚本。

## 业务小节：医嘱套用→检查分类弹窗多申请单分组并发打开（DFHIS-33159，2026-11-15）

来源：15.3 分支"医嘱套用-选择医嘱套用后检查检验弹出检查分类界面，同一组套同样医嘱每次套用显示的项目不一致"。**症状签名**：套用含多个申请单分组（`shenQingDanXmZh`）的检查组套时，弹窗每次只显示其中一个分组且随每次套用变化（录屏：第一次只显示心电图 42 元，第二次只显示 2 个 CT 402 元）——不是数据缺失，是弹窗显示项不稳定。

- **根因链（代码核实）**：套用链 `parentEventYiZhuTcTaoYong` → `taoYongPl`（taoCan_jianCha.js 导入检查）→ `submitV2` → `handleKaiZhuSubmitV2` → `openJianChaShenQingXx`（bingRenTabs `index.vue` ~4490）。该方法把检查医嘱按 `shenQingDanXmZh` 分组成 `obj{种号:[医嘱]}`，`for (const key in obj)` 里 **fire-and-forget** `this.handleEditJianCha(row)`（不 await）→ mixin `jianCha.js editJianCha` 守卫后 `$bus.$emit('openJianYanJc', yiZhu)`。检查分类弹窗是**单实例异步组件**（`getJianYanJianChaInstanceAsync` 挂载 `<JianYanJianCha ref="jianYanJcRef">`），多个并发 `open()` 互相覆盖 `jianChaSqdArr`/`yiZhuTableData`/`currentEditJianChaYz`，异步 `getJianChaSqd` 网络往返竞争，最终只剩一组存活且哪组随机。
- **修复口径（已验证落地）**：弹窗内部 FIFO 打开队列 `utils/jianChaSqdOpenQueue.js`（`request/release/clear` 闭包）：`open()` 时 `opening` 则入队返回；首个立即 `startOpen`（原 open 体）。`watch dialogVisible` 关闭后 `openNextJianChaSqd` 用 `$nextTick` 依次 `startOpen` 下一组；`deactivated/beforeDestroy` `clear()`。不改 bus 签名、不改父页分组循环、不合并申请单——门诊先例 `menZhenjiuZhenHelper.js` 就是逐组 `await jianYanJcRef.open()` 顺序弹，住院弹窗 `open` 在点击时即 `resolve(true)`（门诊在确认后 resolve），父侧 await 拿不到完成信号，队列只能落在弹窗内。
- **回归测试**：`tests/jianYanJianCha/jianChaSqdOpenQueue.test.js`（7 场景：单次请求、双组 FIFO、三组 FIFO+耗尽、undefined item 用 `hasNext`+`hasOwnProperty('item')` 保留、clear 清队、release 幂等、对 index.vue 的结构断言——import/created 初始化/request 调用/dialogVisible watch/生命周期 clear）。
- **E2E/运行时验证配方**（已收 `dfhis-e2e-reuse` `scripts/DFHIS-33159/e2e/verify-33159.cjs` + keeper 行）：152 真门户 + devDebug 挂本地修复版/基线 worktree 双 dev server 做 A/B；选择科室弹窗是 `.df-dialog`+`.df-table__row`（非 DevExtreme `.dx-data-row`）、病人 `.card-item` 卡片 `mouse.dblclick`；字段名（医嘱状态/`dtoJianChaSqd` 申请单 dto）**不能写死**——webpack 转译后浏览器侧 `fn.toString()` 正则失效，由 Node 读 `src/pages/*/index.vue` 源码反查后传入页面构造合成 New 行；新增检查医嘱的弹窗取消按钮 `v-show` 隐藏，关闭必须调弹窗 `handleClose()`。截图里"不存在病区ID为7652的病区"提示是 152 环境噪声，两模式一致。
- **node_modules 借用坑（本次踩实）**：跨需求 worktree 复用 `node_modules` 时必须同时核 `package.json` 与 `yarn.lock` 双 md5——本次 package.json md5 相同但 yarn.lock 不同、vue 版本 2.6.12 vs 分支 pin 的 2.7.14，`build/vue-native-prop-types-loader.cjs` 直接 `throw "Revalidate the native prop type adaptation..."`；换到双 md5 一致的 worktree 才过。且后台 build 包装 `echo EXIT=$?` 会谎报 exit 0，构建结果必须读日志 `DONE Build complete` 判定，不信 task 退出码。

## 独立检验导入的组号与申请单关联

住院医生站从 VTE 导入单项检验时，原生生成接口已返回医嘱和申请单草稿，列表仍未追加。`taoCan_jianYan.js` 的 `newTaoCanJianYanYiZhuPl` 把独立来源 `shuJuLy=11` 也送进旧来源组号查找，取不到来源行时读取 `tcItem.zuHao` 抛错，整批导入中断。

- 查到来源行才继承组号。组套 `12` 用 `zuTaoYzId`，历史医嘱 `13` 用 `yiZhuId`，临床路径 `32` 用 `bingRenLjXmId` 匹配生成结果的 `shuJuLyId`。查不到来源行时跳过这一行的组号继承，保留生成结果的 `zuHao` 和申请单关联。
- 回归覆盖两条独立项目保留各自组号、三种既有来源仍可成组、来源组号为空时各自独立。用医嘱与申请单的 `yiZhuBh` 核对关联，真实门户验收到医嘱待提交列表。

依据为会话 `01a1ee05` 第 26572、26579、26837 行。医生站修复 `27037b642` 在 152 以真实发布映射通过检验导入和申请单关联复验。

## VTE 同项目检查医嘱的措施来源映射（2026-11-22 第二轮独立复审）

**场景**：两个 VTE 预防措施关联同一检查项目，住院 BFF 一次返回一份汇总生成结果，并为各条医嘱生成新 ID。

- **错误做法**：只按检查项目 ID 从汇总结果取第一条，或让测试 mock 按每个输入分别构造响应。前者会让两条医嘱共用/串用 `shuJuLyId`，后者与真实聚合响应形状不一致，即使既有专项测试全绿也抓不到。
- **正确做法**：按本次请求与生成结果的一一对应关系逐条回写措施来源，不能把项目 ID 当唯一键。回归必须用真实汇总响应形状，覆盖「两条同项目医嘱 + 后端生成新 ID + 返回换序」，逐条断言保存 DTO 的 `shuJuLyId` 属于自己的预防措施。
- **证据**：复审会话 `01a20234-7952-7ed1-9ada-4df7a51b2756` 独立复现换序后 A/B 来源互换；当时修复尚未复核，不能把本节前后的其他测试 PASS 当作该场景已闭环。

## 业务小节：给药方式费用 taoCan 生成链防重复（复制/套用入口，DFHIS-33156，2026-11-12）

来源：永州四院"复制药品医嘱后给药方式关联注射费重复生成"（现场患者 7 条复制医嘱各多一条 5 元注射费）。**症状签名**："手工新增费用正常、复制/套用后同一给药方式费用出多条"先查本节——手工路径(yaoPin.js getGeiYaoFsYiZhuFy)在收集环节即按年龄单配置命中，复制/组套套用路径(taoCan_yaoPin.js)是"收集按年龄筛项目 ID、生成循环仅按项目 ID 命中"，同一收费项目绑多条年龄条件(如 7-150 与 0-6)时每条配置行各生成一条 xiangMuLy='3' 费用，必发。

- **修复模式（生成循环内两道防线，SP20 575e503e6/DFHIS-31741 同款）**：①逐条 GeiYaoFsSfXmIsFuHeNl_taoCan(配置行年龄条件, 患者住院年龄) 不符 continue（该函数空条件/空年龄返回 true，未配置年龄条件的医院零影响；年龄条件非法格式"非空无-"返回 false，修复后会跳过——附带行为变化要写交付说明）；②同 key 去重兜底：收费项目|jiFeiFs|首次执行计费|接瓶使用 四要素 String 归一，排除 Delete 态、限 xiangMuLy='3'，已存在则 continue。去重 key 四要素必须与循环内 yzFy 赋值字段逐一配对（显示层脱敏会吞 fy. 前缀造成"幽灵字段"假象，判同一性用 node 读真实字节，见记忆 display-placeholder-not-ground-truth）。
- **发布线覆盖**：SP20(261013)与 15.3(250515) 已有防线；hnxx_260122/SP19(260830)/RC_2.16.1(250514) 于 2026-11-12 hotfix-DFHIS-33156 系列补齐（每线独立 clone，guard 块三线字节一致）。SP20 另有 rebuildGeiYaoFsYiZhuFyList_taoCan 幂等重建属 31741 范围（成组重算/保存链），复制链先清后算不依赖；成组链路再报重复按 31741 模式跟进，勿盲目移植。多线交付流程（每线独立 clone、以该线 tip 为基线、推送直接回发布线、远端 tip 前进改 cherry-pick 到最新 tip）见 `his-release-merge`「多发布线并行交付」节。
- **测试**：tests/yiZhuKaiLi/geiYaoFsFyNianLingDedupGuard.test.js（16 场景，真实源码动态提取判定块/年龄函数执行 + key 与 yzFy 赋值字段配对防漂移断言；纯 node 直跑）。hnxx 现场线无 tests/ 基础设施属常态，新增目录按 SP19/RC 同款纯 node 风格即可。
**Why**：两道防线各挡一半（年龄过滤挡"多年龄条件配置"，去重兜底挡残留/重叠区间），只修一道都会被另一形态绕过；收集/生成两阶段口径不一致正是缺陷根源，修复必须让生成阶段复用同一年龄函数而不是复制判断逻辑。
**How to apply**：动 taoCan_yaoPin.js 生成循环前先跑该测试；给其他发布线同步修复时用"生成循环内 isGeiYaoFsYiZhuFy/hasExistedGeiYaoFsFy/年龄校验计数为 0"快速判定缺失；存量重复费用按 (yizhuid, xiangmuid) 分组作废并同步 zy_feiyong1（SQL 模板见 DFHIS-33156 数据变更字段）。

## 业务小节：输血医嘱删除联动交叉配血检验（已复核阻断与假成功，DFHIS-33230，2026-11-22）

来源：DFHIS-33230（永州四院输血医嘱删除优化，独立复审 PASS；feature-DFHIS-33230：df-web-zhuyuanysz `4a70dbbe` / df-bff-lingchuangzy `d43d3019`，基线 RC_2.16.1_250514）。**症状签名**：删除新开立输血/备血医嘱并确认同步删除关联检验时，界面同时弹「医嘱删除成功!」与「请求数据有误：撤销类型不能为空」——关联交叉配血检验医嘱已被护士复核、后端撤销被参数校验拒绝，前端却继续走成功提示（假成功）。凡"删除成功 + 撤销类型/原因为空报错同屏"先查本节。

### 口径

- 识别条件：`Number(item.shuJuLy) === 22`（交叉配血）且 `Number(item.yiZhuZt)` ∈ 1/2/3/4；0（已删除）/5（已撤销）不参与。状态语义同上文 `yiZhuZtEnum`，数字/字符串双形态。
- 确认同步删除：已复核（2/3/4）按 `yiZhuMc` 名称去重（`、`连接）提示「XX检验医嘱已复核不能删除！」并整体阻断，不发起空撤销原因请求；全部未复核（1）才并入待删列表，且**按 `yiZhuId` 去重**——关联查询 `guanLianDataList` 会把父输血医嘱本身一并返回，不能整表 push（历史缺陷即重复删父医嘱）。
- 取消：仅删选中的输血医嘱，关联检验不动。
- 两个前端删除入口都要改：`yiZhuMultipleHelper.js#handleDeleteSaved`（批量）与 `yiZhuDataManipulationHelper.js#executeYiZhuDelte`（单条）；共享判定抽 `utils/jiaoChaPeiXueDeleteGuard.js`。
- BFF 兜底：`df-bff-lingchuangzy BingRenYzServiceImpl` 撤销链对「空撤销类型/原因 + 库中最新状态已复核」的检验医嘱，在下游撤销调用**之前**抛同文案 BusinessException（以库中状态为准，不信前端传参）；正常带原因撤销只传已复核 `cheXiaoIdList`。UI 实际走 `cheXiaoYzListNew` 端点，单测以公开 `cheXiaoYzList` 为 seam 驱动同一私有实现。
- 异常不假成功：`cheXiaoYzListNew` 异常与锚点插件失败都必须 `return false` 收敛——原实现内层 catch 只 `console.warn + $emit('clearLoading')`、插件失败无负返回，二者都会落穿到「医嘱删除成功！」toast。

### 教训：关联医嘱联动不得以客户端表格可见性为依据（独立 review 才发现）

单条入口初版沿用 `filteredTableData.find(...)`（客户端当前可见行）决定是否撤关联检验，且是 `forEach(async ...)` fire-and-forget。用户筛选非检验分类（如只勾「其它」）隐藏检验行时**漏删本应同步删除的检验医嘱**——PRD 主角色价值本就写了"未刷新页面或仅筛选非检验分类"，实现与首批 15 场景测试仍漏。正确做法：按服务端返回的 `guanLianDataList` 驱动 + `for...of` 顺序 `await`，任一关联删除失败即中止并阻断父医嘱。reviewer 补「筛选隐藏行」场景后修复前 1/16 红、修复后 16/16 绿。联动类需求要把 PRD 里的界面筛选/未刷新场景显式转成测试用例，别只测默认视图。

### 测试与验收边界

- 前端 `tests/yiZhuKaiLi/jiaoChaPeiXueDeleteGuard.test.js` 16 场景：从真实 mixin 源码提取方法动态执行，只 stub API/组件上下文；后端聚焦 4/4（测试类既有 3 个无关 UDI NPE 基线失败，勿误修）。独立 reviewer 复审 PASS（发现项 1 修复闭环；名称全空时提示缺名称前缀为非阻断保留边界）。
- UI 8 场景因远程沙箱无当前住院测试病人（本人/科室范围均「暂无数据」）全部 blocked，云效保持「待开发」未流转；脚本已存 `<yunxiao-workspace>/DFHIS-33230/evidence/DFHIS-33230/automation/`，有测试数据后直接重跑。

## 业务小节：护士站开立医嘱在住院医生站隔离显示（参数 医嘱开立_护士站开立卫材显示，DFHIS-33343，2026-11-26）

来源：DFHIS-33343（【海宁皮城康复医院】病区护士站开的记费/卫材医嘱被住院医生停掉）。交付自述：`df-web-zhuyuanysz` `feature-DFHIS-33343` 提交 `938d0b9ab`（基线 `origin/RC_2.16.1_250514`），`tests/yiZhuKaiLi/nurseStationOrderVisibility.test.js` 12/12、生产构建通过。评审只读核验工位源码，未读 diff、未跑测试、未做联机验证。

**口径**

- `src/pages/bingRenTabs/yiZhuKaiLi/` 一套页面被住院医生站（`xiTongId='10'`）、病区护士站（`'12'`）、手术室（`'18'`）共用。医嘱由哪个应用开立看 `yz_bingrenyz.yingyongid` 前两位，`12` 开头即护士站开立。
- 参数 `医嘱开立_护士站开立卫材显示`：`1`（缺省）保持现状，`0` 时在非护士站应用隐藏 `12` 开头的医嘱，护士站自身不受影响。数据变更是 `df_zhushuju.gy_canshu` 的幂等插入（`yingyongid='00'`）。
- 页面内有 **5 处**各自拉取并展示医嘱列表，必须共用同一过滤纯函数 `yiZhuKaiLi/utils/nurseStationOrderVisibility.js`；漏一处，医生就仍能在那个弹窗里停掉或提交护士站医嘱：
  - 主列表 `components/kaiZhu-list/yiZhuList.vue`（`filterTableData`）
  - `dialog/piLiangTingZhi.vue` 批量停止
  - `components/kaiZhu-list/dialog/yiZhuTiJiao.vue` 医嘱提交
  - `dialog/piLiangZanTing.vue` 批量暂停
  - `dialog/piLiangQiYong.vue` 批量启用

**易错点**

- **错误做法**：只改主列表，或只在取数后过滤一次。**正确做法**：五处都接同一过滤；主列表在 `created()` 里发参数请求但不等待、`mounted()` 就拉医嘱列表，参数晚于列表返回时，要在参数返回后（`getCanShuList(...).then()` 内、列表已有数据时）重新跑一次过滤。
- 给弹窗加「按当前应用/参数过滤」这类规则时，先用 `getListByBingRenZyId|getListAndFyByBingRenZyId` 在 `yiZhuKaiLi/` 下 Grep 一遍取数点，再补查不走这两个接口的弹窗。

**核验边界**：前 3 处按源码 import/方法行核实（`yiZhuList.vue:1038/3077`、`piLiangTingZhi.vue:194/472`、`yiZhuTiJiao.vue:75/366`）；批量暂停、批量启用两个弹窗对这两个接口名零命中，取数方式与过滤接线未读；接口已带回 `yingYongId`、竞态修法均为 PRD 与交付说明自述。联机验证参数 `1`/`0` 切换待发版后进行。

## 业务小节：草药套用默认代煎的生效参数（参数配错名，不是版本问题，DFHIS-33334，2026-11-26）

来源：病区医生站 F3 套用草药饮片处方后仍是「水煎服,自煎」，现场已把参数【医嘱开立_套用草药饮片医嘱默认代煎】设为 1；产品在 199 预发看到默认代煎，怀疑现场版本缺修复。**症状签名**：“参数设了不生效”“199 与现场表现不一致”“是不是版本问题”同时出现时先查本节。

### 口径

- 病区医生站套用草药的默认代煎只由 **【医嘱开立_草药代煎默认方式】** 控制，应用 `00`（全部）或 `10`（病区医生站）。取值：`0` 默认自煎可选代煎，`1` 默认代煎可改成自煎，`2` 默认代煎且不允许修改。
- **【医嘱开立_套用草药饮片医嘱默认代煎】是无效参数**：`gy_canshu` 里有这一行，但没有任何代码读取它。DFHIS-32665 验收用例第 23 条已注明“该参数按现状不参与判断，本期不改动”。
- 读取点在 `src/pages/bingRenTabs/yiZhuKaiLi/dialog/caoYaoDialog/mixins/kaiChuFangInit.js`，套用链 `taoYong()` → `zhuanFang()` → `createChuFangData()`：`const daiJianMs = this.canShuDic['医嘱开立_草药代煎默认方式']; this.daiJianBz = daiJianMs === '0' ? 0 : 1;`。按判定式，只有字符串 `'0'` 判自煎，参数行缺失或值为空都落到代煎（推断，未实测）。
- 199 默认代煎，是因为 199 库里【医嘱开立_草药代煎默认方式】应用 `00`、`10` 两行现值都是 `1`（标准缺省 `0`），不是 199 的版本多修了什么。

### 错误做法 / 正确做法

- **错误做法**：现场与 199 表现不一致就按版本差异排查（比对分支、找“缺失的修复提交”）；或直接在代码里把无效参数接上，让两个参数并存。
- **正确做法**：①按参数名在相关仓和全历史检索，确认有没有读取点；②沿实际入口（F3 套用）找到真正读取的参数和判定式；③只读比对 199/预发库 `df_zhushuju.gy_canshu` 里生效参数的现值和缺省值；④按“配置差异”回写，指导现场把生效参数设为 `1`。
- **处置先例**（用户 2026-11-26 确认方案 A）：不改代码，配置收敛。只有现场确需“手工开立默认自煎、仅套用时默认代煎”的差异化行为，才走方案 B（代码接入）；方案 B 未实施。

### 证据等级与边界

- 已复核：DFHIS-32665 验收用例第 23 条原文，`<yunxiao-workspace>/_index-audit-20261112/verified/metadata/581501205a54a4369c678871b4_comment_23662576.txt` 第 274–280 行。
- 记录自述、未复核：零引用检索范围（`df-web-zhuyuanysz` 的 SP15_260924_YA / release_2.15.3_250515 / RC_2.16.1_250514 及全历史、`df-web-menzhenysz`、`df-web-cunyigzz`、`df-mic-lc-zhuyuan`、`df-bff-lingchuanggy`、`df-agg-service`）、读取点行号（SP15_260924_YA L460、250515 L486）、199 库现值，出处为 `DFHIS-33334/PRD_AND_CODE_ANALYSIS.md` §1.3 与同目录 `CONTINUITY.md`。沉淀时未重读源码、未连库。
- 待回传：现场库【医嘱开立_草药代煎默认方式】现值推断为 `0`，现场改参复测后才能确认。

## 业务小节：住院成组医嘱打印/续打排序与界面一致性口径（DFHIS-33353，2026-11-27）

来源：DFHIS-33353（【塔城市人民医院】成组临时医嘱、医嘱续打时、顺序变动——界面主药/溶媒在组首，续打纸质单中主药被排至组尾；`df-his-api` `hotfix-DFHIS-33353` 提交 `1ef63df179`）。

**场景**：住院成组医嘱（特别是成组临时医嘱主药/溶媒 `shunXuHao` 为空或大于子药时）在病区医生站界面顺序正常，但在打印或续打纸质医嘱单时主药被排到组尾、与界面顺序不一致。

**错误做法**：
- 只查前端或去改 `df-mic-lc-zhuyuan` 里已注释的本地 `mic-lc-zhuyuan-api` 副本，忽略打印排序实际位于共享契约仓 `df-his-api`。
- 在 `yiZhuDySort` 里按单条医嘱各自的 `shunXuHao`（空置后）排在 `zuHao`/`fuYiZiD` 之前、用 `Integer.valueOf(yiZhuId)` 篡改空的 `shunXuHao`（破坏入参且雪花长 ID 易解析异常），或省略 `yiZhuId` 兜底排序与空 `zuHao` 容错。

**正确做法（真实归属与排序口径）**：
- **入口归属**：`df-mic-lc-zhuyuan` `YiZhuDyServiceImpl` 的打印/续打全量排序调用的是共享契约仓 `df-his-api`（`mic-lc-zhuyuan-api`）的 `LcZhuYuanUtil.yiZhuDySort(List<DTO_YZ_YiZhuDy>)`（`df-mic-lc-zhuyuan` `settings.gradle` 已注释本地 api 模块，消费 Maven `com.df.cbhis:mic-lc-zhuyuan-api:3.0.0-SNAPSHOT`）。修改后须推送 `df-his-api`、`gradle :mic-lc-zhuyuan-api:uploadArchives` 发布 SNAPSHOT，并在 `df-mic-lc-zhuyuan` 执行 `--refresh-dependencies` 编译 + `javap` 核对消费到新字节码（契约仓发布规则见 `dfhis-shared-api-contract`）。
- **与界面 `RefreshGridViewInfo`（`LcZhuYuanUtil.java:218-268`）对齐的排序口径**（`LcZhuYuanUtil.java:308-367`）：
  1. 空/null 输入返回 `Collections.emptyList()`；拷贝到新列表，不篡改入参 DTO 的 `shunXuHao`。
  2. 先按 `kaiShiSj(nullsLast) -> zuHao(nullsLast) -> normalizeFuYiZiD(nullsFirst) -> yiZhuId(nullsLast)` 预排序，把 `fuYiZiD` 为 `null` 或空白字符串的医嘱统一归一为 `null`（主医嘱排组首）。
  3. 记录每个非空 `zuHao` 首条（主医嘱）的 `shunXuHao`（允许为 `null`，不得被同组子医嘱覆盖）。
  4. 再按 `kaiShiSj(nullsLast) -> resolveGroupShunXuHao(nullsLast) -> zuHao(nullsLast) -> normalizeFuYiZiD(nullsFirst) -> yiZhuId(nullsLast)` 排序，并按非空 `zuHao` 聚合输出（`zuHao` 为空/空白的医嘱分配独立临时 key 防 NPE）。
- **回归测试**：`mic-lc-zhuyuan-api/.../LcZhuYuanUtilYiZhuDySortTest.java`（5 场景：主药 `shunXuHao=null`、主药 `shunXuHao` 大于子药、多组与 `RefreshGridViewInfo` 一致性对照、`yiZhuId` 兜底、空集合/空白 `fuYiZiD`/空 `zuHao`）。

**证据等级与边界**：直接核读 `df-his-api` worktree `df-his-api1` reflog `1ef63df179`、`LcZhuYuanUtil.java:218-367`、`LcZhuYuanUtilYiZhuDySortTest.java` 及 `DFHIS-33353/{PRD_AND_CODE_ANALYSIS,evidence/yunxiao-comment}.md`；Gradle 编译、5 场景单测、`uploadArchives`、消费方 `--refresh-dependencies` + `javap` 核验与远端合入 `dev` 引自交付记录（主仓本地 `refs/heads/dev` reflog 未追平，属 worktree 直推远端），发版部署 `df-mic-lc-zhuyuan` 后的现场续打复测仍待完成。

## 业务小节：医嘱组套套用临时西药误切急诊药房与混药房串库（DFHIS-33556，2026-12-12）

来源：`DFHIS-33556`（广丰区人民医院，父单 `ORIGIN-11958`，`df-web-zhuyuanysz` `feature-DFHIS-33556` 提交 `b64f0b48`，基线 `origin/release_2.15.3_SP20_261013`，已转 `开发测试`；`release_2.15.3_250515` 与 `RC_2.16.1_250514` 同缺陷待跨线同步）。

**症状签名与归属陷阱**：
- 云效工单「系统」字段归类为 `手麻管理`、现场称「仅麻醉科套用住院西药房组套时，几个常见药（如氯化钠、右美托咪定、间羟胺）自动跳急诊药房，住院药房明明有药，怀疑库存算错」——**UI 真实归属为 `df-web-zhuyuanysz`**（住院医生站 `yiZhuKaiLi/index.vue` 与 `zyYiZhuTaoCan/components/yiZhuTaoCanMain.vue`），并非 `df-web-shoumagl`。
- 并非库存算错：麻醉科同时对应急诊药房与住院西药房且急诊药房为默认/排前，仅急诊药房恰好有库存的常见药被覆写抢走，其余麻醉专用药因急诊无货顺延落回住院西药房；普通病区默认药房本来就是住院西药房因而未暴露。

**三处关联根因（同文件 `components/kaiZhu-F1/mixins/taoCan_yaoPin.js`）**：
1. **`newTaoCanYaoPinYiZhu` 临时西药无条件覆写非静配药房**：参数 `医嘱开立_临时医嘱默认非静脉配药房` 默认值即为 `'1'`；该分支原实现未判定当前已选药房是否为静脉配药房，直接按默认西药执行科室把 `yingYongIdList` 排序后取首个有库存非静配药房覆盖。此前 `DFHIS-29475`（`4b8137b1f`）仅在单条开立 `yaoPin.js` 补了静配守卫，漏改组套 `taoCan_yaoPin.js`（兄弟入口漏改）。
2. **`newTaoCanYaoPinYiZhu` 组套刚改执行科室漏识别**：组套明细修改药品执行科室时（`yiZhuTaoCanMxPuTong.vue#handleYaoPinZhiXingKsChange`），`row.zhiXingKsValue` 变为 `{ zxKsId, zxKsMc, yaoFangYyId, kuCunSl }` 不再带 `KESHIID`；原守卫仅判 `!taoCan.zhiXingKsValue?.KESHIID`，导致改完执行科室立刻套用误判“未指定执行科室”，在静配自动切换参数开启时强切静配后再落入临时非静配分支跳急诊药房。
3. **`getListYaoPinBatch` 整批借用首条药房查库存**：原实现仅取 `taoCanList[0].yaoFangYyId` 作为整批 `kuCunYyId` 查属性与校验库存，混药房组套会让后续条目去首条药房查库，无货时被改写药房。

**错误做法 / 正确做法**：
- **错误做法**：按工单系统归类去查 `df-web-shoumagl`；只改单条开立 `yaoPin.js` 药房守卫不检查 `taoCan_yaoPin.js`；判断组套是否指定执行科室只看 `zhiXingKsValue?.KESHIID`；批量查库整批共用 `taoCanList[0]` 药房；在被 AST 抽测的方法里新增外部模块 import 导致既有测试崩溃。
- **正确做法**：
  1. 临时非静配分支增加 `['1', 1].includes(yiZhu.jingMaiPbZ)` 守卫（兼容数字/字符串双形态），仅当前药房确为静配药房时切非静配，已选非静配药房完整保留；
  2. 组套已指定执行科室判定同时兼容 `taoCan.zhiXingKsValue?.KESHIID || taoCan.zhiXingKsValue?.zxKsId || taoCan.zhiXingKsId`（并给 `dtoYingYong?.jingMaiPbZ !== 1` 补可选链防空）；
  3. `getListYaoPinBatch` 对非皮试联动条目逐条解析目标 `itemKuCunYyId`，按 `itemKuCunYyId` 分组调用 `getListYaoPinSxXxbyJiaGeId`（同药房仍合并为 1 次批量请求），再从各自药房结果集按 `jiaGeId` 匹配回填；
  4. **AST 抽测约束**：`getListYaoPinBatch` 与 `newTaoCanYaoPinYiZhu` 被 `tests/yiZhuKaiLi/piShiYaoFangGuard.test.js` 等既有测试用 `@babel/parser` 直接抽取执行，改动两处方法勿新增外部模块 import，保持既有 AST 抽测零破坏。

**证据等级与边界**：直接核读工位 reflog `b64f0b48`、`taoCan_yaoPin.js` 最终源码与 `tests/yiZhuKaiLi/taoCanLinShiYaoFangGuard.test.js`；红转绿单测（8/8 场景，含 13 药核心复现、顺序优先、改执行科室无 `KESHIID`、双形态标志、静配正例保留、混药房分组查库）、7 个既有回归套件通过及 Node 18 `yarn build` 通过引自工单交付记录；本地无广丰麻醉科实库，真实页面与 SP20／15.3／16.1 合线发布待现场验收。

## 业务小节：编辑已开立在用医嘱查询药品属性报「住院无权限」/停用/作废与免校验分流（DFHIS-33557，2026-12-12）

来源：`DFHIS-33557`（南阳市口腔医院，父单 `ORIGIN-11960` 中医保事前总费用 4 位小数已拆单不涉及）；`df-mic-yaokufang` `feature-DFHIS-33557`（`572fbb128` -> R2 `1487d75fb`）与 `df-web-zhuyuanysz` `feature-DFHIS-33557`（`dbab5b054` -> R2 `8c8e443a2`）经两轮独立复审（R1 `CHANGES_REQUESTED` 拦下 2 P0 + 4 P1 + P2 -> R2 `PASS`）并已 cherry-pick 推入 `RC_2.16.1_250514`（后端 `9930be856`/`6e7736021`，前端 `d23a3f9a8`/`e81434b3c`），已转「开发测试」并通知钉钉；测试环境双端联调与客户 15.3 线合线待后续安排。

**症状签名与误导点**：
- 工单标题常写成「病区医生站停止医嘱提交提示住院无权限」，实测右键「停止」与「批量停止」均不报错，**唯一触发点是医嘱列表右键「编辑」**（例如修改已执行多日长期医嘱的停止时间）时，该药品开立后被药房关闭住院启用权限、停用/作废或清零库存，编辑回查 `/ykf-jichuyw/yaoKuFangYwCx/getYaoPinSxXxbyJiaGeId` 在 `ChuRuKuGyServiceImpl#checkXiangMuKlQx` 被拦死。

**错误做法**：
- 在前端用 `yiZhuZt >= 1` 拼不完整假 `yaoPinShuXing` 跳过药房接口（`RC_2.16.1` `DFHIS-27344` 遗留补丁）：`>= 1` 把 `yiZhuZt == 1`（未确认新开立）也误跳过了，且假对象缺失单位对照/取整等真实字典属性、遗漏辅药/卫材/草药兄弟入口。
- 仅在前端传 `isPrint=true` 复用原接口：`isPrint=true` 只跳过 `checkXiangMuKlQx`，遇到已停用/已作废药品或规格、无库存/SPD、小规格缺失、产地缺失时仍照常抛错。
- 仅为前端 HTTP 查询去改动共享契约 `df-his-api`（`GetYaoPinSxXxReq`），引入不必要的跨仓 SNAPSHOT 发包风险。
- 只改西药 `handleEditYaoPin`，漏掉独立复审首轮暴露的后端作废规格及前端辅药/卫材/草药/遮罩释放点。

**正确做法（双仓口径 + R1 独立复审防坑清单）**：
1. **药库房后端（`df-mic-yaokufang`）新增独立免校验端点**：暴露 `POST /ykf-jichuyw/yaoKuFangYwCx/getYaoPinSxXxNoCheckByJiaGeId`，内部委托 `getYaoPinSxXxListByConditions(req, true)`；原 `getYaoPinSxXxbyJiaGeId` 保持 100% 严格不变（保住新开立/门诊/SAPI 校验）。免校验分支必须覆盖全部 5 类隐性抛错：
   - **已作废规格（R1 P0）**：`YaoPinZdServiceImpl#getYaoPinMcGgListByGuiGeIdList` 增加 `ignoreZuoFei` 重载，免校验模式下放行 `zuoFeiBz=1` 或缺失规格，并对警示标志位串长度不一致安全降级（单测若只 mock `yaoPinZdService` 会漏检此点，须用真实 `YaoPinZdServiceImpl` 覆盖）；
   - **权限与应用**：跳过 `checkXiangMuKlQx`（住院/门诊权限与黑白名单）与 `yingYongGlApi.getById` 存在性拦截；
   - **库存与使用频率**：查询传 `zuoFeiBz=null, tingYongBz=null`，库存查询、SPD 卫材库存与 `setYaoFangYyIdList`（含小规格/二级库默认科室异常）均 `try/catch` 降级为 `0`/空列表；
   - **空库房/缺字典/空包装量兜底（R1 P1）**：`kuCunYyId` 为空时跳过院区应用与库存警戒线查询、`医嘱_针剂类型` 参数改查 `"00"` 并 `try/catch` 兜底 `"25"`；缺失产地/产地类别不抛错；库存警戒线乘法对 `daGuiGeBzl` 做 `defaultIfNull(..., BigDecimal.ONE)` 防 NPE；
   - **底线**：仅当 `jiaGeId` 在 `gy_yaopinmccd` 中物理不存在时仍抛未找到异常。
2. **病区医生站前端（`df-web-zhuyuanysz`）按 `yiZhuZt != 1` 统一分流**：
   - 新增纯函数策略模块 `yiZhuKaiLi/utils/yaoPinShuXingQueryPolicy.js`：`shouldIgnoreDrugCheckForOrder(yiZhu)` 判定 `yiZhuZt` 非空且 `![1, '1'].includes(yiZhu.yiZhuZt)`（兼容数字/字符串双形态），移除 `yiZhuZt >= 1` 假对象补丁；
   - **全兄弟入口对齐**：`mixins/yaoPin.js`（`getYaoPinXxData({ ignoreCheck })`、`handleEditYaoPin`、`submit_yaoPin` 主药补查/二次校验跳过/辅药补查、主药编辑同步辅药方法且属性查询置于 `try` 块内、`AddGeiYaoFsClJf`）；**R1 P0** `mixins/caiLiao.js`（`handleEditWeiCai` 透传 `ignoreCheck`，且 `buildYiZhu_caiLiao_inEdit` 对 `yiZhuZt != 1` 跳过 `getWeiCaiZhiXingKs` 二级库强校验库存刷新，免得已作废或 SPD 异常在用卫材被拦）；**R1 P1** `dialog/caoYaoDialog/kaiChuFang.vue`（在用草药确认走免校验，且 `kuCunValidate` 过滤 `yiZhuZt != 1` 跳过 `panDuanYaoPinKc`）与 `dialog/caoYaoDialog/mixins/yiZhuUtils.js`（`jiLiangChange`、`handleJiLiangDwFocus`）；
   - **提交补查细节（R1 P1）**：`submit_yaoPin` 首次补查属性须透传出院带药标志、从 `shangPinMing` 首段补齐 `yaoPinBm` 并加 `try/catch` 调用 `clearLoading()`，防未确认医嘱查询报错时卡死遮罩；
   - **新开立严格校验防退化**：`onChooseYaoPin`、`drugCheckWhenCopy`、`yiZhuZt == 1` 未确认编辑、`checkKuCun` 与 `index.vue` 保存前新开立校验必须继续走原 `getYaoPinSxXxbyJiaGeId`。
3. **部署与跨线合并纪律**：先发或同步发 `df-mic-yaokufang`（`mic-ykf-jichuyw`）再发 `df-web-zhuyuanysz`；从 `RC_2.16.1` cherry-pick 至 `15.3` 时注意 `15.3` 的 `yaoPin.js` 无 `DFHIS-27344` 补丁，需核对 `handleEditYaoPin`/`submit_yaoPin` 上下文。

**证据等级与边界**：直接核读两仓工位与 `RC_2.16.1` 合并副本 reflog、最终源码（`ChuRuKuGyServiceImpl.java`、`YaoPinZdServiceImpl.java`、`yaoPinShuXingQueryPolicy.js`、`yaoPin.js`、`caiLiao.js`、`kaiChuFang.vue`）及单测源码（`ChuRuKuGyYaoPinSxXxNoCheckTest.java`、`yaoPinShuXingEditQueryPolicy.test.js`）；后端 101/101 JUnit（含真实 `YaoPinZdServiceImpl` 作废规格用例）与前端 5 套件回归 + Node 18 构建 PASS 引自 `DFHIS-33557/CONTINUITY.md`；`runtime_ui: not_verified`（测试环境尚未部署新接口做真机联调）。
