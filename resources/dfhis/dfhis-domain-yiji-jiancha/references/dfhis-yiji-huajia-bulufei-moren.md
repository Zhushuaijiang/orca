---
name: dfhis-yiji-huajia-bulufei-moren
description: 设计、修改或评审 DFHIS 医技划价/检查划价/门诊费用补录的费用录入新增行默认开单人、开单科室（参数「医技划价_补录费用默认开单人/开单科室」），以及费用执行科室默认值（参数「住院手术费用录入_执行科室取法」与收费项目默认执行科室守卫，DFHIS-32918）。覆盖 menZhenFeiYongLr 共用组件的多入口影响面、门诊与住院两套参数体系边界、参数化默认值的验证口径与身份可区分要求。注意区分近似名技能：医技划价「补费」列展示、补费行状态与补费执行/取消执行走 dfhis-yiji-huajia-bufei-lie，本技能只管补录新增行的默认开单人/开单科室。
---

# DFHIS 医技划价补录费用默认开单人/科室

来源：DFHIS-32814（2026-10-20 独立审核）。

## 稳定链路口径

- 门诊费用录入组件 `df-web-yijigl/src/components/base/menZhenFeiYongLr` 被 3 个入口共用，改组件内新增行默认逻辑（开单人/开单科室/执行科室）会同时影响：
  - 医技划价（门诊）：`pages/yiJiHuaJia/components/menZhenHuaJia/mzHuaJiaMingXi4ZhiXingXm.vue`
  - 检查划价（门诊）：`pages/jianChaHuaJia/components/menZhenHuaJia.vue`
  - 门诊费用补录：`pages/menZhenFeiYongBl/index.vue`
- 参数默认值按**入口级**接线生效（2026-10-20 终版实现）：`menZhenFeiYongLr` 新增 props `buLuKaiDanCsQiYong`（仅医技划价门诊入口传 true）与 `moRenKaiDanXx`（聚焦医嘱开单身份）；`luRuMethod.js` 中 `resolveShouHangKaiDan`/`applyKaiDanMoRenZhi` 只在 `buLuKaiDanCsQiYong=true` 时拿到真实 `canShuList`/`moRenKaiDanXx`，检查划价门诊与门诊费用补录入口传空对象、不响应这两个参数。曾按「组件级读取、无入口区分」理解，已过时。
- 「其他入口不响应」的回归（r2-d：检查划价门诊 JianChaHuaJiaMz、门诊费用补录 MenZhenFeiYongBl `diaoYongCs=13`，参数=2 时新增行仍=就诊医生/科室）本轮因 152 网关偶发登录超时未跑成，改这两个参数或共用组件前应补跑一次。
- 住院费用录入 `zhuYuanFeiYongLr/js/luRuMethod.js` 是独立参数体系（`住院手术费用录入_执行科室取法`、`医技划价_住院费用补录开单科室取法`），不读取门诊两个参数。云效需求只写「医技划价」未限定门诊/住院时，先与需求方确认范围；仅门诊时在交付说明中写明该已确认范围。
- 参数语义（以 `luRuMethod.js` 参数清单处代码注释为准）：`医技划价_补录费用默认开单人`/`_默认开单科室`，默认 `1`：
  - `1`＝就诊（医嘱开单）医生/科室，新增第二条跟上一条费用；
  - `2`＝当前登录人/登录科室（主管科室，取自门户位置状态 `currentKeShi`），不跟上一条。
- 新增行默认取就诊医生/科室的分支在 `menZhenFeiYongLr/js/luRuMethod.js:1913` 附近的 else 分支（`jiuZhenYsXm/jiuZhenKs`）。

## 已修复（原首审风险，2026-10-20 R2 复核通过）

- 原风险：医技划价入口 `mzHuaJiaMingXi4ZhiXingXm.vue` 未传选中医嘱的开单人/开单科室，参数 `1` 的「医嘱开单人」语义实际落在就诊医生。
- 修复落点：`menZhenFeiYongLr/js/kaiDanMoRenZhi.js` 纯函数——`resolveShouHangKaiDan`（参数=1 首行优先 `moRenKaiDanXx` 即聚焦医嘱开单身份，缺字段回退就诊医生/科室）与 `applyKaiDanMoRenZhi`（参数=2 覆盖为登录人/主管科室；关联手术与病案室复印费 `isTeShuLaiYuan` 不受参数影响）；`luRuMethod.js:1925`（首行）与 `luRuMethod.js:2137`（后续行）接线。
- 复核证据（r2-c 全 PASS，身份可区分数据）：医嘱开单人陶静静(113216) ≠ 就诊医生=登录人 CS系统管理员(DBA)，首行、`addRow(null)` 分支、保存后回读（`afterSave`）开单医生均=陶静静，开单科室=医嘱开单科室 176/耳鼻喉科门诊；新增第二条跟上一条（王洋洋）符合参数=1 语义。证据在 `yunxiao/DFHIS-32814/e2e/evidence/screenshots/DFHIS-32814-r2-c-result.json`。

## 验证口径

- 参数化默认行为的验证必须让各取值来源身份可区分：就诊医生、医嘱开单人、登录人（及已有行的医生）互不相同。参数全为默认值 `1` 且身份重合时，E2E `PASS` 无法证明取值来自医嘱、就诊、上一行还是登录人，不构成有效证据。
- 两参数分别取 `1`、`2`、混合档位验证首行与后续行，并验证到保存后查询回显，不只看页面新增。
- 种子 SQL 只提供默认值 `1` 时，不能作为目标医院已配置并读到 `2` 的证据。
- 参数 `2` 的「当前登录科室」取门户主管科室（勾选 `zhuGuanKsBz` 那条，多科室并存时的 `currentKeShi`）；E2E 验证时主管科室必须选一个 ≠ 医嘱开单科室/就诊科室的科室（r2 用骨科门诊 26326 ≠ 耳鼻喉 176），否则科室来源同样不可区分。
- 本地壳 E2E（`localhost:9000` qiankun 壳）的常态噪音不阻断判定：`ws://127.0.0.1:17790` 连接拒绝（dev 热更端点）、其他子应用（如 `df-web-yewugymk`）qiankun 生命周期报错、`/apps/NN` 拉取 CORS 失败。152 网关偶发「网络错误」会使登录 90s 不离开 `/login`（r2-d 实证），属偶发、直接重跑即可；登录成功的唯一判据是 URL 离开 `/login`，不要以 body 文本猜。

## 执行科室默认值：收费项目设置的默认科室（DFHIS-32918，2026-10-28）

- 执行科室口径：门诊/住院两 `js/luRuMethod.js` 的 `shouFeiXmKaiLi` 中，费用行执行科室由参数 `住院手术费用录入_执行科室取法` 决定（缺省 `1`＝登录科室；`2` 才读收费项目字典的 `ZHIXINGKSID`）。缺省参数下收费项目设置的默认执行科室永远不生效——医院报「默认科室没效果」先查该参数取值，不要先怀疑字典没保存。
- 已修复（岳西中医院，feature-DFHIS-32918 commit `ac2e62b`）：医技划价入口 `shouFeiXmKaiLi` 前置守卫——费用（非卫材）带收费项目默认执行科室则优先取，无配置回落原参数规则；门诊/住院两文件各 +5 行，卫材/药品/套餐/病案复印入口零改动，无 API/数据库/参数变更。
- 住院入口判定惯用法：`zhuYuanFeiYongLr` 没有 `shuJuLy` prop（DFHIS-32918 实施 worker 误用被核实驳回），医技划价入口用既有惯用法 `isYjHj && feiYongLrLx === '医技费用录入'`。
- dist 验证口径：守卫条件经压缩变为否定式（`!this.isYjHj||this.feiYongLrLx!=="医技费用录入"||…`），源码注释不进产物；证明「改动进包」要 grep 压缩后仍保留的中文字面量（如 `医技费用录入`），不要 grep 注释字符串。

## 关联技能

- 同仓患者列表分页/申请单身份：`dfhis-yiji-patient-group-pagination`。
- 同模块费用行「仅显示」与状态刷新：`dfhis-yiji-jin-xian-xianshi`。
- 门诊费用录入的新增费用「执行人默认为空」问题、补费列与补费行状态文案：`dfhis-yiji-huajia-bufei-lie`。
- 补录页搜出其他院区就诊记录（同页双查询漏传 `yuanQuId`）：`dfhis-yuanqu-cross-campus-leak`。
