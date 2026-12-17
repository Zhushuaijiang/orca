---
name: dfhis-datetime-picker-constraint
description: DFHIS 前端 df-date-picker（df-ui 的 Element 分支，type=datetime）做时间约束的正确做法与 selectableRange 陷阱。用于「某时间不能早于/不能晚于另一时间」「限制可选日期或时刻」「诊断时间不晚于报告时间、出院不早于入院、结束时间不早于开始时间」类需求，或已用 picker-options selectableRange 后出现改日期时时间被重置成零点、手工输入不生效、时刻面板置灰但校验异常的排障。给出 disabledDate + 取值纠正 + 提交校验的三层写法、只用日期级约束的原因、以及在线门户挂本地构建包做修复前后对照的验证方法。触发词：日期时间选择器、datetime、df-date-picker、picker-options、pickerOptions、disabledDate、selectableRange、时刻范围、时间上限、时间下限、不能早于、不能晚于、回到零点、时间被重置、手输不生效、isValidValue。
---

# df-date-picker（datetime）时间约束

来源：DFHIS-33298（【新疆巩留医共体】传染病报卡选项功能需求），前端 `df-web-chuanranbingbk`，2026-11-24 交付。运行时组件为宿主注入的 df-ui（`window.DfUi`），口径按 df-ui `RC_2.16.1_250514` 源码核对，并在 152 门户用最终构建包做过修复前后对照；其他 df-ui 版本未验证。

## 组件归属与可用能力（已证实）

- `df-date-picker` 不在业务仓打包，由主壳 / df-web-bui 运行时注入（业务仓 `src/plugins/df-ui.js` 取 `window.DfUi`）。业务仓只能传 props，改不了组件内部行为。
- `picker-options` 被深度监听（`picker.vue` 对 `pickerOptions` 做 `$watch(..., {deep: true})`），可随表单值动态变化。
- `disabledDate(date)` 既控制日期格是否可选，也参与手工输入的合法性校验；`input` 事件在每次取值时都发（点日期格、调时刻、手输生效），`change` 只在下拉关闭或清空时发。取值纠正要挂在 `input` 上。
- 值是 `value-format` 约定的字符串（通常 `yyyy-MM-dd HH:mm:ss`）。批量渲染的表单（`v-model="form[item.key]"`）里改值用 `$set`。

## 不要用 selectableRange 限制时刻（已证实）

`selectableRange` 能让时刻面板的小时置灰，看起来生效，但同一份范围会被组件拿去做别的判定，出两类问题：

1. 改日期时时间被重置：已有值的情况下点另一个日期，时间直接变成零点。
2. 手工输入不生效：在输入框键入任何时间都不落地。

根因：日期面板的 `checkDateWithinRange` 用 `this.format || 'HH:mm:ss'` 调 `timeWithinRange`，datetime 类型下 `format` 是完整日期时间格式，于是拿「完整日期时间」去和「仅按时刻解析出的范围」（基准日在 1 月 1 日）比较，任何一天都被判为超范围。改日期走「回到范围起点」分支，手输走合法性校验失败分支。

证据：运行态记录选择器的 `input` 事件序列，点日期格只发出零点值、纠正函数未被调用；去掉范围后同一操作先发出带时刻的值、再由纠正函数处理。152 只读核对与源码位置见归档 `DFHIS-33298/PRD_AND_CODE_ANALYSIS.md` 决策 D-007。

## 正确写法：三层

1. **日期级可选范围**：`pickerOptions = { disabledDate: date => date.getTime() > 基准日 endOf('day').valueOf() }`。基准值为空时返回 `{}`，不做限制。
2. **取值纠正**：监听 `input`，值违反规则时改回合法值并提示。例：所选日期为基准当日且时刻更晚，回到当日零点。同一次操作组件可能连发两次取值，提示要做约 1.5 秒节流，否则叠出两条相同提示。
3. **提交校验**：给该表单项的 `rules` 追加 `validator`，提示文案写清两个字段的关系。手输、事后修改基准时间、编辑历史数据都靠这一层拦住。

只约束需求点名的那个字段的可选范围，另一侧靠提交校验；两侧都加可选范围会互相锁死。纯函数（先后判断、纠正、选项生成）抽到 `utils` 下便于单测。

参考实现：`df-web-chuanranbingbk` 的 `src/pages/chuanRanBingBk/chuanRanBingGl/utils/zhenDuanShiJian.js`、`components/dynamicForm.vue`（把 `item.pickerOptions` 透传给选择器，并把取值以事件发出）、`components/chuanRanBingBkForm.vue`（纠正与校验）。

## 需求是「只允许改日期、时间部分锁定」时

不要在单个 `df-date-picker type="datetime"` 上想办法限制时刻：`selectableRange` 有上面两类缺陷，而且合并框无法只禁用时间部分。做法是拆成「`df-date-picker type="date"` ＋ `DxDateBox type="time"`」两个控件，时间框用 `:disabled` 单独锁，对外仍拼回一个日期时间字符串。现成范式位置与业务出处见 `dfhis-domain-yaoku-weicai/references/dfhis-tuiyao-qingling-chain.md`「药品请领截止时间的构成与「只改日期、时间锁定」」节（DFHIS-33486，方案阶段，未实机验证）。

## 验证方法

- 在线门户 + 本地最终构建包，同源静态映射：在浏览器上下文里只拦截门户同源的一个前缀并用构建包原字节应答，导航前向门户源注入 `devDebug=test` 与子应用入口，保持浏览器默认同源保护。未命中的资源一律 404，不用 `index.html` 假装成功。
- 同一脚本先跑基线构建包（复现原问题），再跑修复包（通过），两份结果对照才是证据。
- 日期格是否可选看单元格类名是否含 `available`；时刻面板项在 `.df-time-spinner__item`，禁用项带 `disabled`。
- 弹窗内不要按 Escape 收起弹层：`df-dialog` 默认按 Escape 关闭，会把整个弹窗关掉。收起弹层改为点击弹窗标题。
- 选择器对一次操作连发取值时，判断「是我的纠正函数改的值」还是「组件自己改的值」要靠事件序列或消息调用记录，不能只看最终值。

关联技能：`dfhis-tongyong-baoka`（本口径的业务出处）、`dfhis-devextreme-datebox-empty-value`（DevExtreme DateBox，另一个组件）、`dfhis-e2e-reuse`（页面验证脚本）。
