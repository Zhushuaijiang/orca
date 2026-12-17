---
name: dfhis-wenshu-signature-dialog
description: DFHIS 病历文书签名格/签名确认弹窗归属与回车事件改造。用于住院医生站病历文书（健康教育评估单等 EMR 文书）签名格交互类需求：签名确认、职工验证、回车确定、CA 签名选人弹窗；触发词：签名框、签名格、签名确认、职工验证、回车、selectZhiGong、checkUserVerify、bingLiWenShu、病历文书签名。设计/修改/评审签名相关改动前先读本技能，避免按组件名改到 df-web-bui ca-sign 或 df-web-biaodanbjq df-ca-sign 等同名组件。
---

# 病历文书签名格弹窗归属与回车改造（DFHIS-32559）

来源：DFHIS-32559（海宁皮城康复医院：所有病历文书签名框不支持回车事件，2026-09-20 交付核实）。

## 归属判定（改前必查，三处同名签名组件）

EMR 病历文书（住院病人健康教育评估单、门诊健康教育文书等）经住院医生站 `df-web-zhuyuanysz` 的 bingLiWenShu 页（路由 `/bingLiWenShu`）iframe 渲染，**所有文书的签名格弹窗共用同两个文件**：

| 场景 | 真实文件 | 弹窗标题 |
|---|---|---|
| 无密码签名（选职工） | `df-web-zhuyuanysz/src/pages/bingRenTabs/bingLiWenShu/dialog/selectZhiGong.vue` | 签名确认 |
| 有密码签名（工号+密码） | `df-web-zhuyuanysz/src/pages/bingRenTabs/bingLiWenShu/dialog/checkUserVerify.vue` | 职工验证 |

**同名陷阱**（按文件名 grep/交给子代理探索会命中错误目标）：

| 候选 | 位置 | 何时才是真目标 |
|---|---|---|
| `ca-sign` 共享组件 | `df-web-bui/src/packages/components/ca-sign/` | 仅独立 CA 签名控件场景，不是文书签名格弹窗 |
| `df-ca-sign` 表单项别名 | `df-web-biaodanbjq/src/packages/components/BdForm/FormItem/defaultAlias.js` | 表单类病历（表单编辑器渲染）才走这条；EMR 文书不走 |
| 真身 | 上表 zhuyuanysz 两个弹窗 | EMR 文书（截图/录像里 iframe 文书）的签名格 |

特别注意：健康教育评估单是表格样式，**长得像表单类病历**，容易先入为主认定走 biaodanbjq 的 `df-ca-sign`——本次已证伪，它仍是 EMR 文书路径。判定方法：拿需求截图的弹窗标题/字段与候选 vue 模板逐字段比对，再由文书页反查弹窗 import，不要按组件名猜。

## 回车接线模式

- df 系输入组件（df-select/df-input）有 `enterKeyDown` 事件约定，弹窗内直接 `@enterKeyDown="onXxxEnter"` 接线；先例 `df-web-ruyuanzbzx/src/pages/home/yuruyuan/components/QianMing.vue`。
- `df-form` 必须同时加 `@submit.native.prevent`，否则回车触发原生 form 提交刷新页面。
- 判定逻辑抽纯函数 util + 单测（`bingLiWenShu/utils/qianMingQueRenEnter.js` + `tests/unit/qianMingQueRenEnter.spec.js`）。选人对象字段命名不统一（`ZHIGONGID`/`zhiGongId`/`ZHIGONGGH`/`zhiGongGh`），`hasSelectedSigner` 只认职工对象上的这些身份字段；输入框里的姓名字符串、空对象、数组都不算已选。
- Vue 接线必须尊重 helper 返回值。禁止 `if (action === 'submit' || this.showMiMa) this.submit()`：密码框可见时会在缺人/空密码时仍走 submit。密码框回车只有 `action === 'submit'`（人密都齐）才确认。
- 两个弹窗的 submit 都要 `loading` 防重入，不只改「签名确认」。

## 交互口径（本次验收基线）

- 无密码「签名确认」：已选职工回车=点确定；未选人回车不提交（no-op）。
- 有密码「职工验证」：只填工号回车→焦点跳密码框；人密都齐回车才确认；只填密码或密码为空时回车不提交。
- 无密码验证模式：工号已验证后人员框回车直接确定；工号尚未验证成功则不提交。

## 关联技能

- 前端单测基线与交付门禁：`dfhis-frontend-unit-test-guide`
- Node 18/22 工具链切换与内网环境：`dfhis-company-environment`（老 Vue CLI 前端 build 需 `NODE_OPTIONS=--openssl-legacy-provider`，详见 `yunxiao-requirement-archiver` references/verification-and-evidence.md）
- 通用流程与业务口径教训：`dfhis-reopen-lessons`
- 门诊医生站代码地图（另一站点归参照）：`dfhis-menzhenysz-frontend-map`
- 门诊毒麻精知情同意书自动生成/弹窗链路：`dfhis-dumajing-tongyishu`（复用 `bingLiWenShu` 与签名能力）
- CA 电子签名底层链路（`$yewugymk.caHelper` → WinForm → `CaApi.saveAllQianMingJl`）：`dfhis-ca-signature-chain`
