---
name: dfhis-devextreme-datebox-empty-value
description: 诊断/修改 DFHIS 前端（df-web-*、qiankun 壳 df-web-main 全局注册 DevExtreme 22.1.8 / devextreme-vue 22.2.3）中 DxDateBox "控件为空时点选日历选不上/不回填" 类问题时使用。根因口径：DateBox 绑定值必须是 Date 或 null，空字符串 '' 会导致点选无法提交（input 不回填、value-changed 不触发、控制台报 getFullYear is not a function）。来源 DFHIS-32518（2026-09-17，西安儿童医院入院登记出生日期）。
---

# DevExtreme DateBox 空值口径（DFHIS 前端）

## 结论（先读这段）

- DevExtreme DateBox 的 `value` 空值必须传 **null**，禁止传空字符串 `''`。DevExpress 官方支持单 T1256931 / T1202689 同口径。
- 症状三连：日历点选+确定后 input 仍为空、`@value-changed`/`v-model` 不触发、控制台报 `getFullYear is not a function`。
- 常见于 HIS 表单模型字段初始化为 `''` 的页面（入院登记 chuShengRq 等），2024 年为支持手工输入引入 `use-mask-behavior` 后更容易踩到。

## 修复模式（已验证）

模型字段保持字符串口径，控件绑定走计算属性代理：

```js
// utils（纯函数，可 node 直测）
function toChuShengRqDateValue (chuShengRq) {
  return chuShengRq ? new Date(chuShengRq) : null   // 空 -> null，不是 ''
}
function fromChuShengRqDateValue (value, formatDate) {
  if (!value) return ''
  return formatDate(value, 'yyyy-MM-dd HH:mm:ss')  // 回写保持字符串口径
}
```

模板：`v-model="chuShengRqValue"`，删掉冗余的 `:value` 直绑。不要去掉 `use-mask-behavior`（会回退手工输入能力），不要升级/改 devextreme 依赖（红线）。

## 快速复现/验证方法（无需起整个 HIS）

1. 从 `df-web-main/node_modules` 拿 `devextreme/dist/js/dx.all.js`、`dx.light.css` 和 `vue/dist/vue.js`、`devextreme-vue/date-box`。
2. esbuild 打包一个 Vue 小页面（`--alias:vue/devextreme/devextreme-vue` 指向主仓 node_modules），三个对照：`value:''`、`value:null`、computed 代理。
3. Playwright 驱动：点开控件 → 点日历日期 → 点 `.dx-button.dx-popup-done`（datetime 类型默认 applyValueMode=useButtons，必须点确定）→ 断言 input 值与 value-changed 是否触发。
4. 参考样本：`yunxiao/DFHIS-32518/repro/vue/`（app.js / run.js）。

## 注意

- DxDateBox 由 qiankun 壳 df-web-main `src/plugins/devextreme.js` 全局注册，子应用页面里看不到 import，属正常。
- 构建脚本 `build/version.js` 会改写 package.json（packageManager 字段）和 public/config.json，提交前必须 `git checkout --` 还原。
- `tests/ruYuanDj/*.test.js` 为 node:assert 直跑用例（非 jest），新逻辑按 `utils/*.js`（module.exports）+ 同目录测试文件的惯例沉淀。

## 通用诊断入口

先按 `devextreme-diagnostics` 锁定控件、版本、输入和运行时证据；本技能只维护该专项根因与修复，不复制通用诊断流程。
