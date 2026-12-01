---
name: dfhis-zhuyuanhsz-haocai-kucun-tishi
description: DFHIS 住院护士站「医嘱处理」开立耗材保存时误弹「库存不足」或提示库房名不对的链路口径。用于 df-web-zhuyuanhsz 的 YiZhuChuLi/YiZhuGuanLiVxe、GuanLiTable buildYiZhu 解析 kuCunYyId、ejk_keshidz（EJK_KeShiDz 二级库科室对照）缺行导致 fallback 用病区ID当库房ID、panDuanYaoPinKc 返回 dangQianKcSl=0、弹框固定取 ejkKsDzList[0].ejkMc 显示错误，"开立耗材提示库存不足""库房指向别的病区""库存不足提示显示不正确"类需求或排障时使用。来源 DFHIS-32850（2026-10-22，海宁皮城康复医院）。
---

# 住院护士站医嘱处理：耗材开立库存校验与「库存不足」提示

## 场景与症状

- 页面：病区护士站 → 医嘱处理（`df-web-zhuyuanhsz`，`src/pages/YiZhuChuLi/YiZhuGuanLiVxe/`）。基线常用 `RC_2.16.1_250514`，不要用 master（2021 占位）。
- 症状 A（误报）：某病区开立耗材保存即弹「库存不足」，但该耗材在业务对应库房实际有库存。
- 症状 B（显示错）：弹框「库房：」写的是另一个病区或固定某个库房名，与实际校验对象无关。

## 链路（按符号定位；行号基于 RC_2.16.1_250514，漂移后 grep）

1. `GuanLiTable.vue` 的 `buildYiZhu`：由 `ejkKsDzList` 先按 `keShiId === zyBingRenXx.dangQianKsId`、再按 `dangQianBqId` 找对照取 `ejkId` 作为 `kuCunYyId`；两者都不命中时 fallback 到 `dangQianKsId || dangQianBqId`——**科室/病区 ID 被当成二级库 ID 使用**。
2. `index.vue` 的 `panDuanKuCun`：以 `kuFangYyId = kuCunYyId` POST `/api/ykf-jichuyw/yaoKuFangYwCx/panDuanYaoPinKc`；响应含 `isYaoPinKc`、`dangQianKcSl`、`kuCunYyId`。
3. 提示文案 `库房：${kuFangMc}`：原实现取 `this.ejkKsDzList[0]?.ejkMc`（对照列表首行），与被校验的 `kuCunYyId` 无关。
4. 对照数据：`ejk_keshidz`（实体 `EJK_KeShiDz`，列 ejkdzid / ejk_id / ejk_mc / keshi_id / keshi_mc；后端 `mic-gy-jichufw`）。前端 `getListEjkKsDz()` 无参返回全量。

## 两种根因（常同时存在）

- **配置缺失 → 误报**：医院未维护「本病区/科室 → 实际二级库」对照（如五/六病区应指向八病区库房），fallback 把病区 ID 传给后端 → 查不到库存 → 0 → 弹库存不足。
- **文案写死 → 显示错**：提示固定取对照首行库房名，校验 ID 是别的库房时照样显示首行名。

## 排障步骤

1. 先看 HAR 的 `panDuanYaoPinKc` 请求：`kuFangYyId` 是否等于病区 ID（用 `getWeiRukeBr` 返回的 `bingQuId/dangQianBqId` 对照），响应 `kuCunYyId` 与请求一致且 `dangQianKcSl=0` 即坐实查错库房。
2. 查现场 `ejk_keshidz` 是否有该 `keshi_id`（科室/病区）的对照行；**HAR 里没有 `getListEjkKsDz` 请求不等于对照存在**（录制可能从输入码搜索才开始），不要凭缺失请求下结论。
3. 核对弹框库房名是否等于对照首行 `ejk_mc`，即可区分是 P1 误报还是 P2 文案问题。

## 修复口径

- **代码**：提示库房名按实际校验 ID 反查，不取首行——
  `kuFangMc = this.ejkKsDzList.find(d => String(d.ejkId) === String(item.kuCunYyId))?.ejkMc || item.kuCunYyId`。
- **数据**：幂等补 `ejk_keshidz` 对照。用 `ejk_mc LIKE '%<库房名>%'` 与科室/病区主数据 lookup 生成行，**不要硬编码未现场核实的 ejkId**；主键用 `max+row_number` 之类可重跑写法，配 `where not exists` 保证幂等。PG 列名按小写 snake 写，先对现场库 `information_schema` 核列名。
- 不要只改文案收口：误报仍会弹框；也不要只补数据：显示错误依旧。
- 后端缓存：数据变更后需重启 `gy-jichufw`（或等价缓存失效），否则改了数据也不生效。

## 验证与交付

- 前端单测：`tests/YiZhuChuLi/*.test.js` 纯 node 断言，`node --test tests/.../xxx.test.js` 可直跑；覆盖「按实际 ID 匹配」与「不再固定取首行」两个行为，见 [[dfhis-frontend-unit-test-guide]]。
- 构建：该仓 `vue-cli-service build`（Node 22 实测可用）；提交前还原 build 改写的 `public/config.json`。
- 数据变更：云效「数据变更」字段内联 SQL、附件逐字一致，见 [[dfhis-data-change-sql]]。
- 发布后验证：执行 SQL → 缓存失效 → 五/六病区开立该耗材保存，HAR/日志中 `kuFangYyId` 应等于八病区二级库 `ejk_id`；真实不足时弹框库房名与实际校验库房一致。
- 依赖：锁定 `@df_scope/df-utils` 版本被私服回收时，"用最新包"只作本地验证；不要把 package.json 单方面升级提交而不同步 yarn.lock，见 [[dfhis-company-environment]]。

## 关联

- 住院医生站卫材开立同源症状与医嘱开立铁律（不同仓、不同链路）：[[dfhis-yizhu-kaili]]（原 [[dfhis-zhuyuanysz-weicai-kucun-koujing]] 已于 2026-11-10 并入）
- 门诊预占库存「查错库房/过滤条件」同类模式：[[dfhis-menzhen-yuzhan-price-filter]]
- 卫材发料与核销：[[dfhis-weicai-faliao-auto-execute]]
