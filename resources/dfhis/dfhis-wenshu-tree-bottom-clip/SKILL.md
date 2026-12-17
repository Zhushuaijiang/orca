---
name: dfhis-wenshu-tree-bottom-clip
description: DFHIS 病区护士站「护理表单（病历文书）」左侧文书树滚动到底时末行被外框裁切、右侧多出一条空滚动槽的根因与修法。含页面归属（df-web-zhuyuanysz 的 BingLiWenShu / WenShuTree，不是病区护士站仓 df-web-zhuyuanhsz 的 LeftTabs）、df-tabs 头部实占 50px 而内容区写死 calc(100% - 42px) 的差、Flex 高度链闭合写法、Less 4 下 /deep/ > 报 Unrecognised input 与 ::v-deep 直接子代写法；以及测试环境还没部署时用「截图像素测量 + 真实 Chrome 加载 df-ui 样式前后对比」取证、无 Jest 仓用 CommonJS+assert 编译 SFC 做样式回归、在构建产物 CSS 里核对 scoped 直接子代规则的做法。用于左侧树或列表滚动到底最后一行显示不全、tabs 内容区高度溢出、df-tabs__content 多出空滚动条、双重竖向滚动条、「护理文书」与「病历文书」页面归属混淆、纯样式缺陷怎么出交付证据相关需求或排障。触发词：wenshu-tree、WenShuTree、bingLiWenShu、病历文书、护理表单、df-tabs__content、calc(100% - 42px)、::v-deep、/deep/、Unrecognised input、min-height、contentOverhang、clippedByTree、前后对比截图。来源 DFHIS-33373（2026-12-01，海宁皮城康复医院；已交付开发测试，待合并发版后整页复核）。
---

# 病历文书左侧树：滚动到底末行被裁切

## 1. 先确认是哪一页

| 工单里的叫法 | 页面 | 归属 | 识别特征 |
| --- | --- | --- | --- |
| 病历文书 / 护理表单 / 医生文书 | `BingLiWenShu`（路由 `/bingLiWenShu`，患者页签由门户 patient-info 挂载） | `df-web-zhuyuanysz`：`src/pages/bingRenTabs/bingLiWenShu/index.vue` + `components/wenShuTree/index.vue` | 搜索框「请输入病历名称」、页签「模板 / 常用 / 病历 / 警示」、底栏「病历质控 / 质控详情」 |
| 护理文书（汇总页） | `LeftTabs.vue` | `df-web-zhuyuanhsz` | 不是本页 |

- **错误做法**：看到「病区护士站」就去改 `df-web-zhuyuanhsz`。
- **正确做法**：按截图里的文案和控件定位。`BingLiWenShu` 被病区护士站「护理表单」、医生文书、住院医生站「病历文书」、会诊/手术文书弹窗共用，改动影响全部入口。父项工单已按模块拆成子单时，不顺手改别的子单范围内的页面。

## 2. 根因

- `.df-tabs__header` 实占 50px（含 `margin-bottom: 8px`），`.wenshu-tree` 里却写 `height: calc(100% - 42px)` → `.df-tabs__content` 多出 7～8px，被 `.wenshu-tree { overflow: hidden }` 截断（截图像素测量 8px，真实 Chrome 加载 df-ui 样式复现 7px）。
- 同一处还写了 `overflow-y: scroll` → 右侧多一条空滚动槽；「模板」「病历」的滚动容器 `flex: 1` 与 `height: 100%` 混写。
- **错误做法**：把 `42px` 改成 `50px`。头部高度随样式版本变，硬编码还会再错。
- **正确做法**（高度链全部交给 Flex）：
  - `.wenshu-tree { display: flex; flex-direction: column; }`，`.wenshu-tree-pane { min-height: 0; overflow: hidden; }`
  - `&.df-tabs--top ::v-deep > .df-tabs__header { flex-shrink: 0; }`
  - `&.df-tabs--top ::v-deep > .df-tabs__content { flex: 1; min-height: 0; height: auto; overflow: hidden; }`
  - 「模板」「病历」：搜索区换成 `.wenshu-tree-search`（`flex: 0 0 36px`），滚动区换成 `.wenshu-tree-scroll`（`flex: 1; min-height: 0; overflow: auto; padding-bottom: 8px`），去掉内联的 `height: 100%`
  - 「常用」：内联布局收拢为具名类——`.wenshu-changyong-body`（列 Flex + `min-height: 0`）、`.wenshu-changyong-top`（`flex-shrink: 0`）、`.wenshu-changyong-scroll`（复用 `.wenshu-tree-scroll` 并加 `min-height: 80px` 防止极矮窗口被挤压为 0）、`.wenshu-changyong-bottom`（`flex: 0 1 296px; max-height: 45%; min-height: 140px; padding: 8px 0; overflow: hidden`）+ `.wenshu-changyong-table`（`height: 100%`，配合 `df-x-table` 的 `x-table-full-height` 与全局 `box-sizing: border-box` 自适应）
  - 外层 `.wenshu-left-top { flex: 1; min-height: 0; overflow: hidden; }`，质控条外套 `.wenshu-left-bottom { flex-shrink: 0; }`（原来 `.wenshu-left-top` 是 `overflow: auto`）

## 3. Less 与作用域坑

- Less 4 下 `/deep/ >` 报 `Unrecognised input`。
- `&.df-tabs--top ::v-deep > .df-tabs__content` 合法，编译为 `.wenshu-tree.df-tabs--top[data-v-xxx] > .df-tabs__content`，只命中外层 tabs，不误伤「警示」页签内嵌的 `JingShiZk` 左侧 tabs。**`>` 不能省**，省了就变成后代选择器。这也是流水线风险评审点名的头号风险。

## 4. 验证

### 测试环境还没部署时的证据链（本单实证，四步）

1. **截图像素测量**：量出容器的顶边、底边、头部占位，估出差值（本单 8px），先和代码里的数字对上。
2. **真实 Chrome 前后对比**：独立页面加载 `@df_scope/df-ui` 样式 + 用 `vue-template-compiler`、`less`、`@vue/component-compiler-utils`（`scoped: true`）编译出的 Scoped Less，分别渲染修复前（`RC_2.16.1_250514`）与修复后的结构，量三个数：`contentOverhang`（内容区超出容器）、`clippedByTree`（被裁掉的高度）、`bottomGap`（底部留白）。本单修复前 7 / 7 / −7px，修复后 0 / 0 / 8px。
3. **内嵌组件隔离**：对「警示」里的 `JingShiZk` 量 `innerHeight`、`innerOverflowY`、`innerFlexGrow`，证明外层规则没有穿透（本单 200px / scroll / 0）。
4. **前后对比图传云效附件**，交付评论里引用。

- **错误做法**：代码还没合并就写「线上未验证」交付，或只凭单测说修好了。
- **正确做法**：样式类缺陷用上面四步补齐证据，并在评论和任务记录里如实写「测试环境整页联动待合并后复核」。

### 回归测试怎么写（仓内没有 Jest 运行器）

- 纯 CommonJS + `assert`，`node tests/bingLiWenShu/wenShuTreeBottomClip.test.js` 直跑；注意遵循仓库 `.eslintrc.js` Standard 规则（无分号 `semi: never`、函数括号前留空格 `function foo ()`），交付前实跑 `./node_modules/.bin/eslint --no-fix --max-warnings=0 tests/bingLiWenShu/wenShuTreeBottomClip.test.js` 确保 0 error。
- `compiler.parseComponent` 拆 SFC，`compiler.compile` 编译模板，`less.render` 编译样式块后，**必须接着调用 `@vue/component-compiler-utils` 的 `compileStyle({ source: rendered.css, filename, id: 'data-v-test', scoped: Boolean(style.scoped) })`**，并在规则查找时按 `}` 切分规则块、精确比对 `{` 前归一化后的完整选择器（禁止用 `css.indexOf('.wenshu-tree')` 子串查找，防止误匹配子规则）。
- 断言面：模板与样式编译零报错、Scoped 编译后精确生成 `.wenshu-tree.df-tabs--top[data-v-test] > .df-tabs__header` 与 `> .df-tabs__content`、四个页签（含 `changYong` 具名类与矮屏高度保护）与核心组件完整、旧声明不存在，以及三类**反向校验**（`calc(100% - 42px)`、`overflow-y: scroll`、漏写 `>` 退化为后代选择器均必须被拒）。

### 构建与产物核对

- `NODE_OPTIONS=--openssl-legacy-provider node --max_old_space_size=4096 node_modules/@vue/cli-service/bin/vue-cli-service.js build`（Node 18.20.8 + `vue@2.6.12`）。
- 构建后到 `dist/css/chunk-*.css` 里找 `.wenshu-tree.df-tabs--top[data-v-…]> .df-tabs__content{flex:1;min-height:0;height:auto;overflow:hidden}`，确认直接子代规则真的进了产物。
- 基线仓软链的 `node_modules/vue` 是 2.7.14、锁文件是 2.6.12，完整构建要在锁 `vue@2.6.12` 的独立交付 worktree 里跑，口径见 `dfhis-cross-app-patient-context`。

## 证据与边界

- **已交付**（2026-12-01）：`df-web-zhuyuanysz` 分支 `feature-DFHIS-33373` @ `5e8aba8cb`（首轮 `9f693960c` + Code Review 修复提交，基线 `origin/RC_2.16.1_250514` @ `7fb0c5163`），已推送；改 3 个文件（两个 SFC + 1 个回归测试）。两轮 `his-deliver` 均 `stage=ready`：GLM-5.4 编码、Kimi 3.1 Pro 风险 / R1 / R2 评审均 pass（带网关回执）、隔离沙箱 ESLint + 单测 + Scoped 编译检查全 exit 0、Gemini 全仓业务终审通过。
- **验证结果**：回归测试 13/13、定向 ESLint 0 error/0 warning、Scoped SFC 编译通过、生产构建通过且产物 CSS（`chunk-5d75b69c.4ac2d4ab.css`）含直接子代规则与 `.wenshu-changyong-*` 规则、真实 Chrome 前后对比 7px → 0px、`changYong` 410px 矮屏保留 139px 滚动高度、`JingShiZk` 隔离通过、对比图与补充评论已传云效（评论 `24678789`、`24686501`）；字段回写 6 项回读一致，已流转开发测试。
- **仍未验证**：测试环境整页联动——四个页签滚到底、「病历质控」条显隐、窗口高度变化、病区护士站「医生文书」与住院医生站「病历文书」两个共享入口，都要等合并部署后由测试复核（复现清单在 `DFHIS-33373/prompt-reproduce-verification.md`）。

关联技能：`dfhis-cross-app-patient-context`（患者页签与跨工作站打开病历文书、RC 线 `vue@2.6.12` 与 `node_modules` 软链坑）、`dfhis-hulijiludan-piliang-import`（同属「同名护理页面先辨归属」）、`dfhis-frontend-unit-test-guide`。
