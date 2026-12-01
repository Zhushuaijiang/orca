---
name: dfhis-zhenjian-payment-shake
description: 诊断或修改 DFHIS 门诊医生站诊间支付弹窗晃动、费用主从表高度来回变、血压超范围后弹窗出现滚动条。覆盖 df-zhen-jian-jie-suan 明细表 height auto、结算步剩余高度。触发词：诊间支付晃动、诊间结算晃、费用明细追高、血压红字撑出弹窗、zhen-jian-jie-suan。
---

# 诊间支付弹窗晃动

门诊医生站诊间支付弹窗会上下抖，血压超出范围时对话框右侧还会多出滚动条。这是两处布局环，要一起改。只发布门诊医生站，费用明细仍会互相追高。

页面壳在 `df-web-menzhenysz` 的 `src/components/MenZhen/jieSuanDialog/index.vue`。结算表格不在这个仓里，`jieSuan.vue` 渲染的是 `df-web-bui` 的 `df-zhen-jian-jie-suan`（`src/packages/components/zhen-jian-jie-suan/src/index.vue`）。

## 明细表按内容高度

主从行的高度由明细内容决定。明细 `df-dx-table` 写成 `style="height: calc(100% - 24px)"` 且 `grid-style="height:100%"` 时，DevExtreme 22.2 把非 `auto` 的 `style.height` 当成已指定高度，`_updateDimensionsCore` 会改行高。`df-dx-table` 的 ResizeObserver 在高度变化达到 1px 时再调用 `updateDimensions`。部分结算打开「删除」时，`onContentReady` 还会把滚动节流到 `updateDimensions`。高度来回变，表格和弹窗一起晃。

明细的外层 `style` 和 `grid-style` 都要是 `height: auto`。只改外层、`grid-style` 仍是 `100%` 时，DevExtreme 仍认为高度已指定。外层费用表保持父级 `height: 100%`。15.3 的 `df-dx-table` 没有 `scrollingMode`，不要为这个晃动加虚拟滚动。

回归看 `tests/unit/zhenJianDetailGridHeight.spec.js`：切出 `#master-detail` 片段，要有 `height: auto` 和 `grid-style="height: auto"`，不能再有 `calc(100% - 24px)` 或 `grid-style="height:100%"`。

## 血压红字只压缩费用表

血压组件是 df-ui 的 `blood-pressure-input`。超范围提示在文档流里。结算步把 `.step-content_listJieSuan` 写成 `height: calc(100% - 40px)`，红字超过预留的 40px 后，对话框正文（`flex: 1; overflow: auto`）出现滚动条。

只在结算步给病历/结算共用盒子加上 `jie-suan-pane`：纵向 flex，表单 `flex: 0 0 auto`，`.step-content_listJieSuan` 为 `flex: 1 1 0; min-height: 0; height: auto; overflow: hidden`。病历预览的 `.step-content_list` 不要套这套 flex。

回归看 `tests/unit/jieSuanDialogLayout.spec.js`。门诊医生站单测用 Node 16，且不要把 `--openssl-legacy-provider` 放进 `NODE_OPTIONS`。

## 已推送的 15.3

2026-09-29 推到 `release_2.15.3_250515`，作者 zhushuaijiang：

- `df-web-menzhenysz`：`930c388da..f43f9a9dc`
- `df-web-bui`：`2471510..2cbb9a1`

医院已发布的页面要等两个包都发出去才会变。15.3 改在 `/tmp/df-web-menzhenysz-2153` 和 `/tmp/df-web-bui-2153`，不要切主检出。

## 已推送的 16.1

2026-09-29 从上面两笔原提交拣到 `RC_2.16.1_250514`，无冲突：

- `df-web-menzhenysz`：`d4d104460..1908bf334`（cherry-pick `f43f9a9dc`）
- `df-web-bui`：`f5571f3..c2c25aa`（cherry-pick `2cbb9a1`）

本地主检出当时仍停在门诊 `7429ad9c8`、组件库 `34e9c99`，上面有别的未提交改动，没有拿来推送。

## 关联技能

- `dfhis-devextreme-keepalive-mosaic`：切换菜单后的灰条。诊间支付这张明细表在 15.3 上不是那条虚拟滚动。
- `dfhis-menzhenysz-frontend-map`：门诊医生站页面归属和 `jieSuanDialog` 其他口径。
