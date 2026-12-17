---
name: dfhis-df-ui-component-reuse
description: DFHIS 前端（df-web-*、Vue 2.x）新建/改造页面与表单时优先复用现有组件库的纪律。默认交互控件一律用 `@df_scope/df-ui`（df-button/df-select/df-input/df-checkbox/df-switch/df-date-picker/df-tag/df-empty/df-form/df-form-item）；表格/签名/报告卡/诊断/会诊/出院等业务组件先查 `df-web-bui`（`web/base/df-web-bui/src/packages/components/`，qiankun 子应用形态、不是普通 npm 依赖）；df-web-vte 维护主表必须走主壳 `window.DFBuiUtils` 注册的 `<df-dx-table>`，不得新增 BUI/DevExtreme 依赖或退回原生表格；打印单据、W70 要求 mounted 主动聚焦且首次打开即可 Esc 关闭的弹窗外壳，可以保留原生但必须先有证据。触发词：df-ui、df-bui、df-button、df-select、dx-table、DFBuiUtils、df-search-bar、检索条、维护页版式、原生控件、组件库、重复造轮子、别手写控件、表格组件、表格空壳、表格没数据、操作列空白、cellTemplate、DxDataGrid 未知元素、原型链组件继承。
---

# DFHIS 前端组件库复用纪律

用户在 df-web-vte 评审中明确点名「df-ui 里有很多组件库的组件你都没用上，你得用上啊」；追加口径（先误说 df-bui 随后纠正为 df-web-bui）：业务封装组件同样不许重复造轮子。整条纪律适用于 **所有 df-web-* 前端仓**（不限于 vte）。

## 默认动作（新建/改造表单/列表/弹窗时按此顺序检查）

1. **先看 `package.json`**：当前仓装了哪些组件库。`@df_scope/df-ui` 是东昉私有 npm 包，element-ui 移植，已具名 df-button/df-select/df-input/df-checkbox/df-switch/df-date-picker/df-tag/df-empty/df-form/df-form-item/df-table/df-dialog 等。
2. **交互控件**：默认全部走 df-ui。原生 `<button>/<input>/<select>/<textarea>/<option>/<form>` 必须能给出证据理由才能保留（见「故意保留原生的例外」）。
3. **业务组件**（患者信息、报告卡、诊断、签名、会诊、出院、表格、表单设置等）：先查 `web/base/df-web-bui/src/packages/components/`（约 70 个，如 DfBingRenXx / DfCardReader / DfZhenDuanForm / DfHuiZhenSq / DfJianYanBg / DfShouShuSq / DfCaSign / DfDxTable / DfPainDialog / DfCommonForm / DfPatientInfoPopover / dx-table）。
4. **df-web-bui 不是 npm 包**：`package.json` 找不到它很正常——它以 qiankun 子应用形式存在（`xiTongId '00'`，由 df-web-main 常驻挂载 `web-gymk-bui-view.vue` + `plugins/df-bui.js`，工具函数走 `window.DFBuiUtils` 全局代理）。接入方式：要么经主壳挂载路径复用，要么复刻组件源码进当前仓——**先确认主壳消费形态再决定**，不要盲引源码或造一个不存在的 npm 依赖名。
5. **表格**：dx-table（DevExtreme `DxDataGrid` 封装）在 df-web-bui 里现成。对 **df-web-vte 维护表格**，用户已明确必须走主壳加载的 df-web-bui：`src/plugins/df-bui.js` 通过 `window.DFBuiUtils.install(Vue, 'df-web-vte')` 注册，页面使用 `<df-dx-table>`；禁止在 VTE 新增 `@df_scope/df-bui` 或 DevExtreme 依赖，也不得再以行级 E2E 锚点为由退回原生表格或 df-table。VTE 自己打包 Vue，必须显式传自己的 Vue 构造函数，不能照抄共享主壳 Vue 项目的无参 `install()`；主壳 BUI 缺失时显示明确不可用，不静默降级。其他仓先核主壳是否实际提供 `window.DFBuiUtils` 及其消费契约，再决定接入方式。

## 故意保留原生的例外（保留前必须能举证）

| 例外 | 证据要求 |
|---|---|
| 打印单据表（PrintPreview / DocumentDraftPanel） | 打印语义必须原生 `<table>` |
| 弹窗外壳需 mounted 即聚焦 + 首次打开即可 Esc 关闭 | W70 a11y 门禁实测：外层 v-if 创建时 visible 已为 true，df-dialog 的 visible watcher 不触发聚焦 |
| 现成组件不支持的语义（如「不明/不适用」四态、签名回显只读） | 单测证明现成组件无法承载 |

## df-ui 用法坑（勿凭印象）

- `df-button` 只发 `click`；要拦 `@keydown.esc` 必须写 `.native`。
- `df-button` 默认 500ms leading 防抖；要保留原"连点"语义须 `:debounce="0"`。
- **防抖期内的点击会漏到外层可点击容器**（df-web-vte 事件卡实证，2026-11-22）：`df-button` 的 leading 防抖吞掉重复点击，但被吞掉的那次原生点击仍会冒泡——卡片/行整体带 `@click` 时，第二次点按钮会触发卡片的动作（点「标记已处理」变成「打开评估」）。正确做法：按钮同时写 `@click.native.stop`（拦原生冒泡）与 `@click.stop`（拦组件 click），需要每次都响应的动作再加 `:debounce="0"`。单测断言真实编译 VNode 的 `nativeOn.click` 会 `stopPropagation`，不要只断言组件 listeners。
- `df-input`/`df-select`/`df-date-picker` 都 `inheritAttrs:false` 并把 `$attrs` 透传到内部真实 `<input>` —— `id`/`min`/`max`/`data-testid` 都能落到输入框，不必担心选不中。
- **`df-select` 开 `allow-create` 不能当「可选可填」用**（df-web-bingangl 病历复印手工登记实证，`@df_scope/df-ui@1.7.550`，2026-12-09）：输入一个不在列表里的值后直接失焦，输入会被清空；下拉列表为空时更无法创建。需要「能下拉选本院名称、也能自由输入老系统名称」时改用 `df-autocomplete`（自由输入失焦后保留，空列表照常录入）。详见 `dfhis-domain-bingli-bingan/references/dfhis-bingan-fuyin-dj.md`「首版被独立复审打回的 10 处」。
- Vue 2 scoped CSS 不支持 `:deep()`，要用 `::v-deep`。
- df-table/df-table-column/df-dialog 在 `src/ui.js` 里通常已注册，要用就先用；如担心主包体积（df-table ~430 KiB）再单独提。

## 子应用消费主壳 df-dx-table 的最小契约（df-web-vte 实证）

- **注册（`src/plugins/df-bui.js`）**：先置 `Vue.prototype.$vteBuiTableReady = false`；`window.DFBuiUtils` 存在且 `install` 是函数时调 `hostBui.install(Vue, '<本应用标识>')`（显式传本仓 Vue 构造器），随后用 `Vue.options.components.DfDxTable` 是否存在回填 ready 标记；注册抛错只 `console.error`，页面据此显示「表格组件不可用」提示，不静默退回原生表格。**装完 BUI 还必须继承主壳 DevExtreme 组件**（`inheritDevExtremeComponents(Vue)`），否则表格只有空壳——见下节第 1 条。
- **页面用法**：`<df-dx-table key-expr="id" :grid-view-name="..." :data-list="rows" :grid-data-columns="columns" :use-fetch="false" :has-page="false" :allow-column-config="false" :focused-row-enabled="true" @row-prepared="...">`；自定义操作列的 `cellTemplate` **必须传函数，不是模板名字符串**（旧写法 `cellTemplate: 'maintRowActions'` + `#maintRowActions` 具名插槽在跨 Vue 组件链下产出空 `<td>`，见下节第 2 条）。
- **E2E 行锚点**：`@row-prepared` 里只对 `rowType === 'data'` 的行 `rowElement.setAttribute('data-testid', ...)`，不要给表头/分组行加。
- **可编辑明细的 `key-expr` 不能用未保存行为空的库主键**：新增行落库前主键是空串，多条未保存行共享同一个键会串行、模板里的 `data.data` 指到别的行；用前端 `uuid` 做行键。空白行守卫判业务外键（如已选人员 ID）而不是主键，否则「新增」会被静默拦截。完整对错对照与 152 挂本地包 A/B 配方见 `dfhis-kangfuzl-quyu-therapist-add`（DFHIS-33493，2026-12-09）。
- **检索条**：后台维护页优先用 df-ui 的 `df-search-bar`/`df-search-bar-item`（df-web-zhushujugl 同款），按钮放 `slot="buttons"`，不要自绘查询区。

## 子应用自带 Vue 时消费主壳 df-dx-table 的三个真实坑（152 实证，2026-11-16）

前提：VTE 打包自己的 Vue 2.7.14，与主壳 `window.Vue` **不是同一个构造函数**（版本号相同也不行）。凡是「主壳注册、子应用使用」的组件都会踩下面几条。兄弟应用 `df-web-zhuyuanhsz`/`df-web-menzhenysz` 靠 webpack external 共享主壳 Vue 规避了这些，自带 Vue 的仓不能照抄它们的写法。

1. **`Dx*` 在主壳 Vue 的组件原型链上，`Object.keys()` 枚举不到**。Vue 2 的 `mergeAssets` 用 `Object.create(parentComponents)` 合并组件注册表；152 现场 `Object.keys(window.Vue.options.components)` 只看到 65 个自有 `Df*`，而 `DxDataGrid` 等 51 个 `Dx*` 全在原型链上。**错误做法**：`Object.keys(host).filter(n => n.startsWith('Dx'))` → 返回 0 个，`<DxDataGrid>` 变未知元素 `<dxdatagrid>`，生产构建不报错，页面只是空壳。**正确做法**：`for (const name in hostComponents)`（同时覆盖自有与可继承属性），目标侧查重也按 `targetComponents[name]`（原型链查找）判断，避免覆盖同名组件；逐组件 `try/catch`，单个失败只记录、不阻断应用启动。注册要在两个时机各做一次：`plugins/df-bui.js` 安装 BUI 后一次，维护页 `created()` 再兜底一次（主壳 Vue 可能晚于插件就绪）。样板：`src/plugins/host-components.mjs`。
2. **命名插槽形式的 `cellTemplate` 不产出单元格内容**。现场：分类表 8 行数据正常、`table.$scopedSlots` 里确实有 `maintRowActions`、`@row-prepared` 加的行 testid 也在，但操作列 `<td>` 全空、按钮数 0。**正确做法**：`cellTemplate` 直接传函数 `(container, cellInfo) => {...}`（`devextreme-vue` 的 `DxColumn` 声明是 `cellTemplate: {}`，不限字符串）。函数里用 `document.createElement` + `textContent` + `setAttribute` 生成按钮，不要 `innerHTML` 拼行数据；容器可能是 jQuery 包装对象（`.jquery` 为真时取 `[0]`）。点击用事件委托（`closest('button[data-…]')` + `boundary.contains(target)`）按 `kind + id` 回查行，不要给函数生成的按钮挂 Vue 事件；手工生成的 DOM 没有 scoped 属性，样式要用 `::v-deep`。样板：`src/views/maintenance/action-cell.mjs`。
3. **现场探针取子应用 Vue 句柄**：`.vte-app.vte-embedded` 元素的 `__vue__.$root.constructor`；`[data-vte-root].__vue__` 取不到。改了 `cellTemplate` 后要 `$forceUpdate()` 并 `instance.option('columns', cols)` 才看得到生效。

**验收口径**：表格「有行」不等于通过。维护写路径必须跑到 draft → 列表回读出新行 → 编辑 → 作废 → 审计回读，每步响应都 `returnCode === 1`（HTTP 200 不算成功）；`npm run check` 全绿、单测 610 项全绿都不证明真实主壳与真实 DevExtreme。



- 不要因为"原生控件写起来快"就跳过组件库——用户视之为重复造轮子。
- 不要把"这是我新建的项目"当作从头手写控件的理由——df-ui 的封装就是为了统一交互/视觉，自绘是破坏了这份统一。
- 不要照搬其他 df-web-* 仓的"那个项目就是这么写的"——那些仓的历史包袱不代表新仓也要背，新项目默认从 df-ui/df-web-bui 起步。
- 不要把 df-web-bui 当成 npm 包去 `npm install`——它是 qiankun 子应用，接入路径完全不同（见上）。

## 证据等级

- 本规则来自 2026-11-14 df-web-vte 用户纠正 + 当日会话实际完成的 ~30 SFC 迁移；2026-11-15 用户进一步明确「表格就要使用 dx-table，就要使用 df-web-bui」，覆盖此前「配置维护表可保留原生」的例外。
- 打印表与 4 个弹窗外壳保留原生，分别有打印语义与 `tests/unit/a11y.test.mjs` 门禁依据；维护表已改为主壳 `<df-dx-table>`。本地 `window.DFBuiUtils` 契约替身只证明安装、行数据、插槽与行操作接线，不证明真实 DevExtreme 外观、真实主壳或 152 集成。
- 2026-11-15 用户点名「参考 df-web-zhushujugl 的 UI 规范，重新做，现在做的都是些什么玩意儿」后，维护页按该应用约定重排（检索条＋左表＋右常驻编辑卡、卡片式页签）；子应用消费 df-dx-table 的注册/插槽/行锚点契约见上节。
- 2026-11-16 152 真实门户（真实登录 → 系统 82 → 真实 BFF）实测：六个维护页签与配置列表接口（18 次 `returnCode=1`）通过，系统设置按服务端 `readOnly`/`writeHint` 呈现。**表格空壳与操作列空 `<td>` 两个问题只在真实主壳下暴露**：本地 `window.DFBuiUtils` 契约替身、580+ 单测、`npm run check` 全绿都抓不到。修复：`6b6464a`（原型链继承）、`c963329`（函数 `cellTemplate`）。写路径当时只证明到 `prevention-group/draft` 返回 `returnCode=1`，draft→void→审计回读全链路复跑通过前，不得写「维护页已交付」。

## 关联

- `dfhis-frontend-unit-test-guide` — Vue 2 单测基线（Vue.extend + `compiler.compile` 直接跑 SFC render）。
- `dfhis-vte-system` — VTE 工作台的事件卡/事件处理接线与验收口径（P3 `event/process` 见其 2026-11-22 节）。
- `ui-spec-review` — 28 条 UI 视觉规范（间距/颜色/字号/弹窗尺寸），与本技能的"组件选择"是不同维度。
- `dfhis-bui-form-setting` — 表单/列设置持久化机制（form-setting、key-name、grid-view-name、新增列默认隐藏）。
- `dfhis-richedit-qiankun-sandbox` — qiankun 沙箱下动态加载 JS 的 var 困陷阱（与「df-web-bui 是 qiankun 子应用」同源的接入陷阱家族）。
