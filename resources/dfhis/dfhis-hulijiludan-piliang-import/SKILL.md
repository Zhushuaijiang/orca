---
name: dfhis-hulijiludan-piliang-import
description: DFHIS 病区护士站「护理记录单批量录入」页病情单元格缺陷口径：空格点导入医嘱/检验报告/检查报告/护理模板/历史病历/特殊字符无反应（必须先手敲字符）、导入或录入保存后行内病情列不显示（要点查询才出现）、内容长时编辑框上方入口被裁，以及二轮评审发现的 Vue 2 缺键直接赋值不触发响应式、列字段与模板字段未同步、复制/粘贴漏走同一口径、空模板内容拼入 null、连续导入光标错位。用于处理该页导入、回显、编辑格布局类缺陷，或排查页面归属（旧批量页 hui-li-ji-lu-dan-pi-liang / 表格版 hu-li-ji-lu-dan-table / 旧非批量页 hu-li-ji-lu-dan）、gy_hulidj.pilianglrpz 配置漂移、df-fast-table 编辑格内容超高被裁、199 已部署包只读复现、修复包挂 199 门户复测或真实保存后核对持久化时使用。触发词：护理记录单批量录入、导入医嘱没反应、病情列不显示、reading 'slice'、pilianglrpz、editingComponents、getformatterkey、bingqingjlnr、Vue 2 $set、连续导入光标。来源 DFHIS-33346（2026-12-01，199 预发环境问题）。
---

# 护理记录单批量录入页病情格：导入、回显、入口裁切

口径以本文件为唯一来源。首轮修复方案已随 DFHIS-33346 交付（2026-12-01 13:03 推送并回写云效「开发测试」），实际改法与验证见第 6 节；首轮后的全链路审查又发现写入旁路与连续导入边界缺口，见第 7 节，不能把首轮提交视为已覆盖全部边界。其他未关闭项见「证据与边界」。

## 1. 先确认是哪一页

病区护士站（/apps/12）→ 患者护理文书汇总 iframe `/apps/12/zy_<住院次>/hu-li-wen-shu-hui-zong` → 目录树「护理记录单 → 一般护理记录单」。同名「护理记录单」有三套实现，分属 `df-web-zhuyuanhsz` 的不同目录：

| 页面 | 目录 | 识别特征 |
|---|---|---|
| 旧批量页（本技能） | `src/pages/hui-li-ji-lu-dan-pi-liang/`（路由同名，`src/router/system/index.js`） | 工具栏有 回车方式/近三天/出入量汇总/同步体温单，无「多行病情」；病情格弹层是 6 个白色链接 + 「请输入内容」文本域 |
| 表格版 | `hu-li-ji-lu-dan-table/`（`FloatingEditor.vue`） | 单元格编辑器没有导入链接 |
| 旧非批量页 | `hu-li-ji-lu-dan/`（`xinZeng.vue` 的 `insertContent`） | 非批量录入 |

- **错误做法**：按工单里的「护理记录单」字样或截图标题直接去改表格版。
- **正确做法**：用工具栏文案和单元格弹层形态判别，再在环境已部署包里确认——先 `curl http://192.168.199.101:8015/apps/12/config.json` 取 branch/commit/构建时间，再在对应 chunk 里搜同一段渲染代码（199 本次为 `chunk-5533d308`）。

旧批量页关键文件：`index.vue`（列显示、保存）、`components/loadTable.vue`（`exportSave`、`func1`、`showDialog`）、`components/editingComponents.vue`（`editLx='10'` 分支：6 个 `df-link` + `df-input[type=textarea]`）、`dialog/daoRuYz.vue`。

## 2. 配置核查：列字段、模板字段、行模板键要一致

记录单配置在 `df_bingli.gy_hulidj.pilianglrpz`（查库用 `df_bingli` 账号），病情格涉及三处：

- `clonum[].field`：列显示读的键（`index.vue` `getformatterkey()` `case '10'` 取 `row.$row[column.field]`）。
- `templates[].config.field`：编辑器绑定、写入和保存取值用的键（病情槽 `editLx='10'`）。
- `rowTemplate`：新增行自带的键。

设计器（`df-web-zhushujugl` `huLiZiDian/tiZhengWh/children/piLiangBiaoge.vue` `onChangeField`）新建列时前两者同值，所以**不相等即配置漂移**。199 实测：「一般护理记录单」hulidjid=1105 的病情列 `clonum[16].field='bingqingjlnr'`，模板 `templates[12].config.field='asd'`，`rowTemplate` 有 `bingqingjlnr` 没有 `asd`；含病情槽的另外 5 个记录单（1001/1004/1006/1009/1013）三处一致。

- **错误做法**：只修 199 这一份配置数据。
- **正确做法**：代码对漂移容错（其他环境有同类漂移仍会复现，且下面第 1、3 条与配置无关）；设计器保存时校验「列字段 == 模板字段」是后续完整方案，不在缺陷单里做。

## 3. 三条根因

**（1）空格点导入没反应。** `created()` 里 `formValue = row.$row[config.field]`。漂移配置下新增行没有模板键，取到 `undefined`；存量记录 `hl_hulijl.bingqingjlnr` 为 NULL 时取到 `null`。`upData()` 和 `choseSpecialCharacters()` 直接对它 `.slice`，抛 `TypeError: Cannot read properties of undefined (reading 'slice')`（`a.upData` ← `a.exportSave`）。异常在事件处理器内被框架捕获，界面没有任何提示；手敲一个字符后 v-model 把它变成字符串，才不抛。6 个入口走同一行代码，全部受影响。

- **错误做法**：看到「先敲字符就成功」就去查导入接口或弹窗返回值。
- **正确做法**：先看控制台 pageerror，再看行数据上有没有模板键。

**（2）保存后病情列不显示。** 回填链 `loadTable.vue` `exportSave` → `editing[0].upData()` → `$emit('input')` → `func1()` 写的是 `tableData[index][config.field]`（模板字段）；保存 `saveHuLiJlNew` 的病情取 `getbingQingJlNr(item)=item[templates[i].config.field]`，所以**库里是对的，不是丢数据**；单病人模式保存后 `handleSaveData()` 保留本地行不重查，列显示仍读列字段，点查询后 `getHistroyRow` 回填才出现。

- **正确做法**：病情列显示优先读模板字段（仅当模板字段与列字段不一致且行上有该键），其余保持读列字段。

**（3）内容长时入口被裁。** 编辑格 `td.df-fast-td.edit` 高 200px、`overflow:hidden`，但仍是滚动容器。编辑器 = 入口链接（180px 列宽下折成 3 行，约 94px）+ `df-input`（200px）= 294px；内容变长后浏览器为保持光标可见把 td 滚动（实测 `scrollTop=62`），前两行入口被滚出可视区，按原坐标点击弹窗打不开。

- **正确做法**：editLx='10' 编辑器改纵向弹性布局——入口块固定在顶部，文本域占剩余高度并内部滚动，总高不超过 200px。jsdom 单测证明不了布局，以真实页面挂本地修复包的截图和几何量为准。

## 4. 199 已部署包只读复现

- 被测包：199 `/apps/12/config.json` → `release_2.15.3_250515` @ `758b4efd`（工作项版本 `15.3_SP21`）。写复现脚本前先核对这一步，不要测本地 dev 构建。
- 做法：真实门户登录，测试病人取「测试病区」首个测试患者卡片；`MODE=baseline` 不保存任何数据；「保存后回显」用组件级模拟 `closeEdit()` + `handleSaveData()`（与 `save()` 成功后的处理一致）。结果落 `result.json`，按步骤记 PASS/FAIL 与截图。
- 截图右侧会带壳内其他患者的提示，上传云效前裁剪。
- 复现与验收脚本已收入 `dfhis-e2e-reuse/scripts/DFHIS-33346/e2e/`（`repro-199.cjs`、`persist-199.cjs`、`lib*.cjs`、`pg199.py`）；登录偶发「使用范围不能为空」、护理表单 iframe 句柄会重建、导入必须先点「生成文本」、新增行在最后一行、成功提示是瞬时的等配方，以该目录 `README.md` 为唯一来源。`MODE=fixed DIST=<本地 dist>` 把 `/apps/12/` 静态资源换成本地构建后跑同一流程，`SAVE=1` 才真实保存。评审轮未读脚本，用前先适配环境与依赖。

## 5. 多发布线注意

该页 8 个文件在 199 构建提交与 15.3 线 tip（`d22ca89ab`）逐 blob 相同；`index.vue`、`editingComponents.vue` 与 RC（16.1）也相同，**`loadTable.vue` 在 RC 有差异**——往 RC 或其他线移植时这个文件要单独核对。截至 2026-12-01 远端没有 SP21 分支，基线用 `release_2.15.3_250515`。

## 6. 修法与验证

修复已交付（2026-12-01 首轮 `c2eb2895`、二轮 `aff6439a0`、三轮深度审查闭环 `752aa4b50`）：分支 `hotfix-DFHIS-33346` @ `752aa4b50`，共涉及 4 个文件：

| 文件 | 改法 | 对应根因 / 审查边界 |
|---|---|---|
| `editingComponents.vue` | `readRowFieldValue()` 在 `editLx === '10'` 缺模板字段自有属性时回退读取 `row.column.field`（`created`/`setFromAte` 共用）；`insertBingQingContent()` + `restoreBingQingCursor()` 供 `upData` 与 `choseSpecialCharacters` 共用（空值/类型归一、未锚定存量默认追加文末、`selectionIndex` 夹紧至 `[0, text.length]`、清除易泄露的 `onChoseSpecialCharacters` 并在 `$nextTick` 恢复光标）；`focus()` 首开判空并置于文末；editLx=10 纵向 flex 布局 | 第 1、3 条 + 四阶段同源/连选光标 |
| `index.vue` | `getformatterkey()` `case '10'`：模板字段与列字段不一致且行上有模板字段时读模板字段，其余仍读列字段 | 第 2 条 |
| `loadTable.vue` | `func1()` 用 `this.$set` 写 `config.field` 并同步 `editLx === '10'` 漂移列字段，且限定仅 `config.field === 'ceLiangSj'` 时更新 `historyCeLiangSjTimeList`（防病情文本覆盖单病人测量时间判重数组）；`getbingQingJlNr()` 缺模板字段时回退 `tempName`；`headerClickMenu` 移除残留 `debugger`，「填充」修正 `nowIndex`、用 `this.$set` 同步双字段与 `dtoState`；`clickMenu` / `clickMenuTop` 漂移复制粘贴同步并用 `this.$set` 写回 | 漂移四阶段闭环与时间判重隔离 |
| `tests/unit/huiLiJiLuDanPiLiangBingQing.spec.js`（新增） | 28 例（ESLint `--max-warnings 0` 零警告，`extractMethod` 跳过单/多行注释，`df-input` 替身对齐真实 `div.df-textarea > textarea.df-textarea__inner`）；另配仓外 `contract-checks/bingQing.contract.spec.js` 13 例 | 区分力与可维护性 |

- 缺陷由来：原代码把清空写成 `this.textarea = ''`（应为 `this.formValue = ''`）。兄弟弹窗 `hu-li-ji-lu-dan/dialog/xinZeng.vue`、`hu-li-ji-lu-dan-table/dialog/xinZeng.vue` 的同类拼接自带空值保护，批量页是唯一漏保护处。RC（16.1）线该文件与 15.3 相同、同样有此缺陷，本单未处理——往 RC 移植时连同第 5 节的 `loadTable.vue` 差异一起核对。
- 影响面（15.3 基线行号）：`upData` 只有 `loadTable.vue:483` 的 `exportSave` 调用；`getformatterkey` 只在 `index.vue:971/988` 使用；`editingComponents.vue` 只被该页路由引用。改这两个函数不会波及别的页面。
- 验证结果：交付工作区新 spec + 相关 3 套件 68 例、全量 `jest` 45 套件 521 例通过（Node v22.23.3，按 15.3 锁文件 `yarn install --frozen-lockfile`）；仓外合同 spec 12 例通过；`vue-cli-service build` 通过（`public/config.json` 已还原）。原型 dist 挂 199 门户复测 7/7（其中「保存后显示」是组件级模拟 `handleSaveData`）；交付构建挂 199 真实门户复测 8/8；真实保存 1 次后行内病情列显示 307 字符，重新查询命中同一记录，库 `hl_hulijl.bingqingjlnr` 回读同为 307 字符。
- 共享环境上的写库验证只做一次：真实保存后结果文件里出现 FAIL，先分清是产品问题还是断言脚本问题（本次 2 项 FAIL 是成功提示没捕获到、记录按前缀匹配所致）。是脚本问题就修脚本，再用只读脚本（`persist-199.cjs`）加库回读补齐持久化证据，不为补证据再写一条记录。
- 仓外合同检查：`contract-checks/bingQing.contract.spec.js` + `jest.contract.config.js` 放在仓库外、对候选检出运行，在 `his-deliver` 同款 `sandbox-exec` 写限制下可跑——候选仓只读时用它验证，不必往候选里加文件。
- 挂 199 门户复测修复包：`repro-199.cjs` 加 `MODE=fixed DIST=<本地 dist>`。route 只回源 `/apps/12/` 入口、`index.html`、`config.json` 与带扩展名的静态资源；**无扩展名路径不要拦**（那是壳路由页，交给真实门户），否则门户自身路由会断。
- 先做仓外临时原型再进流水线：原型是 15.3 tip 的独立克隆，用同一份 spec 证明「基线红、原型绿」后再写计划；**交付候选必须来自 `his-deliver`，不从原型拷贝**。
- 工具坑：`editingComponents.vue` 在未修改基线上就会让 ESLint 核心规则 `template-curly-spacing` 崩溃（仓库 `lintOnSave: false`），对它跑 ESLint 没有结果属工具既有问题，不是改动引入；`index.vue` 基线与候选同为 15 条既有问题，比对条数判有无新增。

验收矩阵（AC-01～AC-07）：

| ID | 场景 |
|---|---|
| AC-01 | 空病情格直接导入，文本写入且无控制台报错 |
| AC-02 | 存量 `bingqingjlnr` 为 NULL 的记录导入 |
| AC-03 | 已有文本时按光标位置插入，原文保留 |
| AC-04 | 空格选特殊字符 |
| AC-05 | 保存后行内病情列立即显示 |
| AC-06 | 列字段 == 模板字段的一致配置行为不变 |
| AC-07 | 长内容时 6 个入口可见可点 |

- 流水线独立评审提过的风险「**新空记录导入并保存后可能未持久化**」已在 199 用交付构建关闭：空病情格直接导入（未预先手输）→ 真实保存后不点查询，行内即显示 → 工具栏重新查询命中同一记录 → 库回读一致。以后验这类「保存后回显」缺陷仍按这四步走，不能只看保存后行内显示。AC-02（存量 NULL 记录）、AC-03（光标位置插入）、AC-04（特殊字符）、AC-06（一致配置不回归）目前只有单测证据，发版后复测时补。

## 7. 二轮评审补充：主路径通过不等于写入链完整

2026-12-01 对首轮提交 `c2eb2895` 做全链路代码审查后，又证实以下边界缺陷。仓外合同检查扩到 15 例，在 `c2eb2895` 上为 6 红 9 绿，能区分这些缺口；当时二轮修复尚未完成交付，**不得把本节正确做法当成 `c2eb2895` 已有行为**，后续状态以任务目录 `CONTINUITY.md` 为准。

1. **Vue 2 缺键写入与双字段同步**
   - **错误做法**：首轮只让病情列优先读模板字段，`loadTable.vue` 的 `func1()` 仍用 `this.tableData[index][config.field] = val`。新增行没有模板键时，这种直接赋值不具备响应式；批量模式 `dtoState` 已为 `0`/`1` 而不再变化时，`computed.hasTableDataChanged` 不会重算。列字段也未同步，`df-fast-table` 仍按列字段计算溢出，长文本重查前没有原生 `title`。
   - **正确做法**：缺键或可能缺键的行字段一律用 `this.$set(row, field, value)`；`editLx='10'` 且列字段与模板字段不一致时，同时 `$set` 写模板字段与列字段。除 `func1()` 外，`clickMenu()`（复制历史行/单元格）和 `clickMenuTop()`（粘贴历史）也必须走同一口径；访问 `$refs.editing[0]` 前先判空 `$refs.editing`。验收按「编辑、复制、粘贴」分别列场景，不能用主入口通过替代旁路检查。
2. **当前值和待插入值都要归一**
   - **错误做法**：只对 `formValue` 的 `null`/`undefined` 做保护。空内容护理模板节点会传入 `char=null`，拼接后出现字面量 `null`，随后 `char.length` 抛错；`formValue` 为数字 `0` 等非字符串时仍会 `.slice` 抛错。
   - **正确做法**：当前值与 `upData(type, char)`、`choseSpecialCharacters(char)` 的入参分别归一：`null`/`undefined` 转空串，其他非字符串用 `String()`；长度累计使用归一后的插入文本。
3. **连续导入要恢复真实文本域光标**
   - **错误做法**：只更新组件里的 `selectionIndex`。真实 `textarea.value` 更新会重置原生光标，再次点击顶部入口触发 `blur` 后，旧偏移会覆盖上次插入位置，第二次文本落错位置。
   - **正确做法**：`focus()` 后在 `$nextTick` 调用真实输入组件的 `setCursorPosition(selectionIndex)`，延迟回调同时检查组件未销毁、ref 存在且方法存在。测试替身要贴合真实 `DfInput` 的 `div.df-textarea > textarea.df-textarea__inner` 结构，并模拟值同步、`focus()`、`setCursorPosition()`；用例要真实派发 `blur` 后再做第二次导入，不能只读组件字段断言。
4. **源码提取式合同测试也要防误提取**
   - **错误做法**：按花括号深度提取 Vue 方法时只跳过字符串，不跳过注释；测试替身的 props 不写完整 `type/default`，留下 ESLint warning。
   - **正确做法**：提取器同时跳过 `//` 与 `/* */` 注释，并加「方法注释含花括号」用例；替身 props 补齐类型和默认值，以 `eslint --no-fix --max-warnings 0` 做门禁。

## 证据与边界

- 运行期已证实（199 已部署包，基线 `758b4efd`）：第 1 条（控制台报错原文）、第 3 条（`scrollTop=62`，6 个入口 4 个被裁）；第 2 条是组件级模拟（病情列文本长度 0），不是真实点保存。
- 修复效果：单测与仓外合同 spec 已证明（基线红、候选绿）；交付构建挂 199 真实门户复测 8/8，真实保存 1 次并经重新查询与库回读确认持久化。**未做**：发版后的 199 复测与客户现场复测——本次是 199 真实门户挂本地修复包，未走发布，需先把 `hotfix-DFHIS-33346` 合入 `release_2.15.3_250515` 并发布到 199。
- 只有代码级推断：其他记录单上「存量 NULL 记录空格导入」，由单测 null 用例覆盖。
- 交付状态截至 2026-12-01 13:10：`hotfix-DFHIS-33346` @ `c2eb2895` 已推送，远端与本地一致，`release_2.15.3_250515` 仍是 `d22ca89ab`；云效已回写并只读回读一致（内容区截图 7 张、评论 `24676736`、客户端变更=`df-web-zhuyuanhsz：hotfix-DFHIS-33346`、服务端/数据变更为空、状态「开发测试」，负责人=唯一参与者，取本页历史提交作者）。之后的状态以任务目录 `CONTINUITY.md` 头部为准。
- **二轮增量的证据边界（2026-12-01 16:50）**：分支 @ `aff6439a0`（父 `c2eb2895`）已推送并回读一致，`his-deliver` `stage=ready`（候选 `c5677a70`；编码方 `zhipu/glm-5.4` 被自动冷却后故障转移到 `135-glm/glm-5.4`）。二轮证据只有仓外合同 spec 15/15、全量 `jest` 45 套件 533 例、改动文件 ESLint 0 error / 0 warning 与生产构建。**199 真实门户的 8/8 复测和那一次真实保存都是对首轮构建（`c2eb2895`）做的**，二轮新增的 `$set` 双字段写入、光标恢复、复制/粘贴同步没有运行期证据，发版后复测要补这几项。
- 首轮内容转录自任务记录（`CONTINUITY.md`、`prompt-evidence-analysis.md`），当次评审未重读源码、候选 diff 和复现脚本；行号以 15.3 线 `758b4efd` 为准。第 7 节另核对了 `c2eb2895` 工作区的 `editingComponents.vue`、`loadTable.vue`、15 例仓外合同检查与二轮计划，但本次没有会话 transcript，未据此推断用户纠正。
- 首轮沉淀评审核过当时可见的用户消息：只有认领粘贴、一张截图和一条后台任务通知，没有纠正或返工指令。

## 相关技能

`dfhis-ui-test-delivery`（`references/ui-flow-knowledge.md`「新版护理记录单：患者级目录入口」）、`dfhis-e2e-reuse`（DFHIS-33293 历史病历排序、DFHIS-33248 护理表单乱码复现脚本、DFHIS-33346 本页复现与验收脚本及配方）、`dfhis-frontend-unit-test-guide`、`his-deliver`。
