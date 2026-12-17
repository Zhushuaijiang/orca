---
name: dfhis-cdr-external-access-session
description: DFHIS CDR 病历夹程序外/第三方系统直连（client_id+client_secret，无站内登录）打开时身份缺失、URL 型节点（一般护理记录单/体温单/入院证）只显示主应用欢迎页的排障与修复口径。用于 cdr 地址带 client_id/client_secret/zhiGongId 的直接链接、dangQianYhId 为空、BingLiJiaSupport.buildThirdTree 返回裸 OAuth/login、zhiGongId 到底是工号还是职工ID、getByZhiGongGh 回退、gy_binglijiaxmsz.url/fuwuCs 模板、iframe link 缺 redirect_uri/code 等场景。也用于医共体同库撞号串号在现场的真实触发链（DFHIS-33491：跨端口独立病历夹实例自动预载病案首页后回嵌同源 /apps/10/、postMessage mounted 消息、df-web-zhuyuanysz 独立运行入口 runIndepent 写宿主 sessionStorage、「病历引用」锚点插件用工号加 client_id 打开病历夹、绕过网关 DFHIS-31999、现场 Loki 发作日志定位菜单与锚点插件、先核现场发布线与同源/跨端口部署拓扑）。也用于同源内嵌页污染宿主界面状态导致弹「选择科室」后整屏灰屏（DFHIS-33499：`GlobalStorage` 共享 `sessionStorage['global_vuex']`、`SET_POSITION` 把 `moni` 写进 `localStorage['position']`、`global_embedded_vuex` 隔离命名空间、模拟位置不落盘、顶层刷新自愈）。来源 DFHIS-32858（2026-10-22，广丰区人民医院）、DFHIS-33491、DFHIS-33499（2026-12-09，新疆巩留医共体）；关联 DFHIS-26679/DFHIS-30006/DFHIS-32630。
---

# DFHIS CDR 病历夹程序外接入的身份与 URL 节点口径

> 证据等级：链路与缺陷点均于 2026-10-22 在当前 `df-web-cdr` / `df-mic-cdr` 代码逐行核对；修复已落地并推送 `hotfix-DFHIS-32858`（提交 `455e20e`，10 文件 +1099/-63），云效已转「开发测试」并交接柯王成。**仍未做 152 环境 UI 回归，也未跑 lint/生产构建**（工作区无 node_modules），不要把"已推送"当作"现场已验证"。

## 1. 症状与快速判据

外部系统（第三方）用下面这种地址直开病历夹：

```
http://cdr.his.com/?client_id=...&client_secret=...&zhiGongId=DBA&bingRenZyId=...&bingRenId=.../#/app
```

左树点"一般护理记录单/体温单/入院证"等节点，右侧只有"欢迎使用智慧医院信息系统"背景图，没有记录单。

**一眼定位的判据**：看地址栏 `#/app/iframe?link=` 的值。
- 若 link 是裸 `http://main.his.com/OAuth/login`，**没有** `?code=`、`bingRenId/bingRenZyId/bingQuId/yuanQuId/redirect_uri` → 这是**身份缺失**，不是病历夹节点配置错、也不是前端占位符替换错。
- 若 link 参数齐全但仍打不开 → 才去查目标页/主应用路由。

错误做法：看到"护理记录单打不开"就去改配置、改 `TreeView` 的占位符替换、或改 iframe 编码。这些在同类单里都已排除过（占位符枚举与配置逐项对得上；`&` 截断也已被双重编码证据排除）。

## 2. 端到端链路（决定裸链接的位置）

1. **会话构造（前端 df-web-cdr）**
   - `src/apis/authorization/index.js:27-99 getToken()`：无 `tokenInfo` 时解析 URL。`code` 分支走 `getAuthCode`；`client_id+client_secret` 分支走 `POST /df-authorization/oauth/token`（`grant_type=client_credentials`），得到 `tokenInfo={authorization}`。
   - 同文件 `:63-74`：若 URL 带 `zhiGongId`，调 `getZhiGongById(urlParams.zhiGongId)`，成功才写 `requestHeaders={...zhiGongInfo, dangQianYhId: zhiGongInfo.zhiGongId, dangQianYhMc: zhiGongInfo.zhiGongXm}`。
   - `src/App.vue:35-52`：外部模式先 `getYongHuXx(urlParams.zhiGongId)`（`POST /winbff-jichufw/Login/getItemWuYanZheng`，参数名 `zhiGongGh`）→ `setUserInfo(res)`，随后才 `await getToken()`。
   - `src/apis/index.js:8-35 requestPipe`：`requestHeaders` 为空 → `DangQianYhId = store.state.userInfo.zhiGongId || ''`；`requestHeaders` 非空 → 直接写 `dangQianYhId`（可能 `undefined`），不回退。
2. **后端拼链接（df-mic-cdr）**
   - `ZhuYuanBingLiJia.java:65-74 getSecondTree()`：`dangQianYhId` 非空才 `zhiGongGlApi.getById(...)` 取 `zhiGongDa`。
   - `BingLiJiaSupport.java:171-210 buildThirdTree()`：先 `thirdTree.setUrl(xmSz.getUrl())`；只有 `URL 类型 && (住院|门诊) && url 非空 && fuWuCs 非空 && zhiGongDa 非空` 才走 `getThirdPartyUrl()` 拼 `fuwuCs` 模板。
   - **`zhiGongDa` 为空 → 整段跳过 → 返回配置里的裸 `url`**（通常就是 `.../OAuth/login`）。
   - 若传了非空但无效的 `dangQianYhId`，当前代码 `.orElseThrow()` 会直接抛错。所以"空"和"错值"是两种不同表现：前者静默裸链接，后者报错。
3. **主应用兜底**：裸 `OAuth/login` 没有 `redirect_uri` → 落到 `/apps/{id}/home` 欢迎页（现场看到背景图）。此段是该单的推断结论，未在本次会话中实机复核。

## 3. 首要坑：同一个 `zhiGongId` 参数被两种语义消费

| 位置 | 消费方式 | 接口 | 语义 |
| --- | --- | --- | --- |
| `App.vue:37` → `apis/winbff-jichufw/index.js:3-7` | 作为 `zhiGongGh` 传入 | `POST /winbff-jichufw/Login/getItemWuYanZheng` | **工号** |
| `apis/authorization/index.js:65` → `apis/gy-jichufw/zhiGongGl.js:10-14` | 作为 `zhiGongId` 传入 | `POST /gy-jichufw/zhiGongGl/getById` | **职工ID** |

外部系统通常传工号（如 `DBA`），`getById` 查不到 → `zhiGongInfo` 为空 → `zhiGongInfo && (...)` 静默跳过 → `requestHeaders` 没有 `dangQianYhId` → 后端裸链接。

**正确做法**（DFHIS-32858 口径）：
- 先 `getById(zhiGongId)`；空或失败再 `getByZhiGongGh(zhiGongGh)` 回退（接口已存在：`POST /gy-jichufw/zhiGongGl/getByZhiGongGh`，参数 `zhiGongGh`；`df-web-yijigl/src/apis/gy-jichufw/zhiGongGl.js` 有现成 wrapper 可抄）。
- 写入 `dangQianYhId` 的必须是解析后的**真实职工ID**；工号只写 `zhiGongGh`。禁止把工号直接塞进 `DangQianYhId`。
- 两条都失败要给出可见提示/日志，不能静默。

## 4. 已确认缺陷点（未修复前不要改错层）

| 编号 | 位置 | 缺陷 | 后果 |
| --- | --- | --- | --- |
| D1 | `App.vue:37-48` | `getYongHuXx` 先于 `getToken()`；`sessionStorage.tokenInfo` 为 null 时 `tokenInfo.requestHeaders=...` 抛 TypeError，被 catch 吞掉 | 身份丢失且无日志（DFHIS-32630 已单独立项记录，非本域引入） |
| D2 | `apis/index.js:23-25` | `requestHeaders` 非空但缺 `dangQianYhId` 时直接写 `undefined`，不回退 `store.userInfo.zhiGongId` | 后端拿不到职工 → 裸链接 |
| D3 | `apis/authorization/index.js:63-74` | 只按职工ID查，无工号回退，失败静默 | 外部传工号时必然缺失 |
| D4 | `views/home/iframe.vue:27-32` | 拼装失败仍加载裸链接，无提示 | 用户只看到欢迎页背景图，无诊断信息 |
| D5 | `BingLiJiaSupport.java:201-210` / `ZhuYuanBingLiJia.java:70-74` | 职工为空时静默降级为裸 url，无日志 | 现场排障只能靠人问 |

## 5. 修复口径（用户 2026-10-22 决策，后续同类单沿用前先确认）

1. **本地已登录身份优先，外部 `zhiGongId` 仅补缺，绝不覆盖** `requestHeaders.dangQianYhId` / `store.userInfo`。已登录 A 时外部带 B 不得切身份（越权与审计风险）。
2. 能自动解析就正常打开；解析不到或缺 `redirect_uri`/`code` 时给**明确提示**，不再静默显示背景图。
3. 范围仅前端 `df-web-cdr`；后端只记录诊断建议，不改 `df-mic-cdr`、不改客户库配置、不动 `df-his-api` 契约。
4. 归一函数优先做成纯函数（仓库既有 `src/utils/patientIndexQuery.js` + `tests/patientIndexQuery/` 的 node 直跑模式可照搬），站内/程序外判别也写成可测纯函数，避免在 `requestPipe` 里堆条件。

### 5.1 已落地实现（df-web-cdr，hotfix-DFHIS-32858 @455e20e）

- `src/utils/cdrSessionHeaders.js`（新增纯函数）：`hasValue`、`CLIENT_CREDENTIALS_GRANT`、`buildZhiGongRequestHeaders`（本地已登录身份优先，外部 `zhiGongId` 只补缺、不覆盖）。
- `src/apis/authorization/index.js`：新增 `resolveZhiGongIdentity`（先 `getZhiGongById`，空/失败再 `getByZhiGongGh` 回退）；`parseTokenInfo` 容错；解析失败写 `tokenInfo.externalIdentityError`；取 token 失败 `Message.error` + reject，不再吞错或永久 pending。
- `src/apis/index.js`：`requestPipe` 不再写入 `undefined` 的 `DangQianYhId`，缺值回退本地 `userInfo`。
- `src/App.vue`：程序外分支在 `tokenInfo` 为 null 时不再直接赋值（原 TypeError 被 catch 吞掉的既有缺陷一并收敛），身份补全不覆盖已解析身份。
- `src/views/home/iframe.vue`：缺 `redirect_uri`/`code` 时给出可读提示并保留原地址；提示仅由程序外 `OAuth/login` 链接触发，站内不弹。
- 路由守卫与登录失败路径收敛，避免导航中止或 loading 永久挂起。
- 单测（node 直跑，无需 node_modules）：`cdrSessionHeaders` 18 场景、`authorizationToken` 5、`iframeWarningGate` 7、`patientIndexQuery` 7（回归）全过；`node --check`、`git diff --check` 通过。

**交付时已声明的验证缺口**：未做 152 环境 UI 回归；未跑 `vue-cli-service lint` 与生产构建。接手先补真实程序外入口（链接应带 `redirect_uri` 与 `code`）与站内 `/apps/11/BingRenZhCx` 回归。

## 6. 配置与数据侧核对

- 节点来源：`gy_binglijiaxmsz`（服务 `gy-jichufw`），关键列 `bingLiJiaXmLx`（URL 型 = `6`）、`url`、`fuWuCs`、`bingRenLx`。
- 典型 `fuWuCs` 模板（152 库 id=59 实例，仅作形态参考，不当作所有院区口径）：
  `?code={code}&bingQuId={BINGQUID}&bingRenZyId={BINGRENZYID}&bingRenId={BINGRENID}&jiuZhenLx=2&yuanQuId={YUANQUID}&appid=12&uneditable=1&huLiDjId=1001&redirect_uri=/hu-li-ji-lu-dan&zhuYuanCs={ZHUYUANCS}`
- `{code}` 由 `views/home/iframe.vue` 调 `jwtTokenGetCode()` 替换；其余占位符由 `TreeView.vue:153-168 replaceUrlParams` 从 `urlParams` 替换，替换不到则**保留原样**（如 `{redirect_uri}` 未被发现时不会报错，这正是要加提示的原因）。
- 不要把改客户库配置当代码修复；本类单是缺陷单，配置只做核实记录。

## 7. 验证清单

- 模拟程序外会话（仅 client_credentials authorization、无 `requestHeaders`）时，树接口请求头 `DangQianYhId` 必须有值。
- 传工号、库内 `zhiGongId` 与工号不一致时，仍能解析出职工ID。
- 链接缺 `redirect_uri`/`code` 时 iframe 给出可读提示。
- 站内 `/apps/11/BingRenZhCx` 路径行为不变（回归必做）。
- 单测走 node 直跑（Vue CLI4 项目，`tests/*/*.test.js`）。
- **152 环境程序外会话很难直接复现，别在登录上连环试口令**（2026-10-22 实测）：`公用_万能密码` 的参数值已加密化（DFHIS-32718），不能直接当明文口令填登录框；151 门户本次登录未成功，病历夹部署实例指向 `192.168.1.152:8015`；`oauth` 表在 MySQL，只读 PG 库看不到。证据以代码逐行核对 + 纯函数单测 + 现场地址栏 `link=` 原文为准，并在交付说明里如实标注未做 UI 回归。

## 8. 历史同类单

- DFHIS-26679【阜南妇幼保健院】三方系统调用 HIS 病历夹内容缺失（`5a798e4`）
- DFHIS-30006【汤阴县人民医院】三方系统调用病历夹打开报错（`c99b14b/41c79c9`）
- DFHIS-32630 程序外 `App.vue` tokenInfo null TypeError（既有缺陷，勿误判为本域改动引入）
- DFHIS-32858【广丰区人民医院】一般护理记录单跳转取值（本文来源）

## 关联技能

- `dfhis-cross-app-patient-context`（病历夹跨工作站/跨子应用患者上下文，另一条轴，勿混）
- `dfhis-cdr-binglizk-document-display`（病历质控与 CDR 病历夹文书 `|` 多值过滤、多父类分组折叠与 `chooseZkBlPf` 评分联动口径）
- `dfhis-micro-report-yaomin`（病历夹内检验报告；已记录 App.vue TypeError 既有缺陷）
- `dfhis-reopen-lessons`（重打开与三方对接业务口径索引）
- `yunxiao-requirement-archiver`（云效交付流程）

## 病历夹文书正文空白（取数侧口径，DFHIS-33134，2026-11-11）

病历夹（CDR）里某类文书节点点开正文空白、但医生站同一文书正常，先按「预览 HTML 与版式 HTML 双源」排查，不要先怀疑保存链路整体失败。

- 文书内容在 `ws_binglijl` 上有两个文件 id：`wenjianid_html`（预览 HTML，来自 `getPreviewHtml()`）与 `wenjianid_htmlqb`（版式 HTML，来自 `getHtml()`）。连续病历/病程类文书保存时只写板式文件表（`ws_banshiwjjl`）或只写其一，二者可能只有一个有值。
- 病历夹正文渲染链路：`df-web-cdr/src/views/home/DocumentFile.vue` 调 `lc-bingliku/bingLiJl/getBingLiJiaWs`，后端 `BingLiJlServiceImpl.paddBingLiNr` 按 `queryWenJianXs` 决定取哪种文件（'3'=预览 HTML，'4'=全部）。
- 病程记录节点（病历夹节点 ID 10/123/410）前端会请求 '4'，后端优先用版式 HTML；其它文书节点请求 '3'，若预览 HTML 为空则正文空白。
- 取证方法：HIS MCP `run_readonly_sql`（环境 152/184）只读统计 `wenjianid_html` / `wenjianid_htmlqb` 的为空比例，再用现场「重新保存一下就能显示了」佐证取数链路而非内容丢失。
- 修复范式（已落地于 feature-DFHIS-33134，commit 6e228c7a）：`paddBingLiNr` 在请求 HTML 形式时，预览 id 为空则回退版式 id，保证病历夹等只读视图能取到正文；存量空数据无需订正即可恢复显示。

## 工号撞上他人职工编号的串号链（DFHIS-33491，2026-12-09，新疆巩留医共体；三仓修复经独立代码评审加固后合入 16.1；同日晚现场只读取证证实现场真实触发链另走「跨端口病历夹回嵌 `/apps/10/`＋`postMessage` 写会话」，第 4 仓 `df-web-zhuyuanysz` 已补消息来源与身份守卫，四仓修复均已合入 16.1／15.3／SP20（含巩留现场线），现场待发版、锚点插件配置未改，见本节末）

**场景**：医共体多家医院共用一套账号库时，甲院医生的工号（`df_zhushuju.gy_zhigongda` 的 `zhigonggh`，如 `1863`）可能恰好等于乙院另一位医生的内部职工编号（`zhigongid`）。医生甲登录病区医生站后用着用着，右上角姓名、医保编码变成乙院医生乙，科室变「请选择」、「本人」病人列表「暂无数据」；刷新前继续开医嘱，开嘱医生与院区按医生乙落库，甲院病人的医嘱串到乙院。切系统、切病人、开关病人、右侧常规菜单都不复现。

**已证实的链路**（行号按 `RC_2.16.1_250514`，来自该单 PRD 的只读源码核对与工单截图）：

1. 链接模板 `BingLiJiaXmLxUrlCanShuEnum.ZHIGONG_GH("ZHIGONGID")` 名字叫 ID、实际输出的是**登录工号**（`df-bff-cdr` 的 `BingLiJiaSupport.java:182`、`df-web-main` 的 `iframe-item.vue:185,333` 做替换）。`{ZHIGONGID}` 被大量第三方外链依赖，不能改语义。
2. `df-web-cdr` 的 `resolveZhiGongIdentity`（`src/apis/authorization/index.js:29-44`）先按职工编号查、查不到才按工号查。第 5.1 节 DFHIS-32858 加的这个回退顺序在撞号时失效：工号带字母按编号查不中，才会回退按工号查；工号是纯数字且撞上别人的编号，第一次就查中医生乙直接返回。`getToken()`（同文件 `:134,139`）无条件覆写与主站共享的 `sessionStorage.token`；`App.vue:212` 的 `clearSessionStorage` 直接 `sessionStorage.clear()`；`HomePage/index.vue:245` 直接覆写 `sessionStorage.userInfo`；`iframe.vue:93-100` 用解析出的身份换 `code` 并内嵌同源 `/OAuth/login`。
3. `df-web-main` 与 `df-web-cdr` 同源部署（`/apps/cdr/`，`apps.prod.new.js:284-293`）共用 `sessionStorage`。`src/pages/OAuth/login.vue:133-184`（`29d6c257` / DFHIS-31661 引入）没有 `code` 时拿 URL 里的工号调 `/df-authorization/jwtToken/getCode`，拿到响应后无条件覆写 `sessionStorage.token`/`userInfo`/`miMa`/`global_vuex`，不判断是否在同源 `iframe`、不比对当前登录人；`src/apis/login.js:8` 把工号塞进 `DangQianYhId` 头，`:146-154` 无条件注入 `DangQianYhId`；`src/apis/index.js:23-26` 允许调用方覆盖已登录的 `DangQianYhId`。
4. `df-mic-oauth2` `JwtTokenController.java:125-133` 的 `getCode()` 不校验已验签 JWT 的 `userName` 与请求头 `DangQianYhId` 是否一致；`getAuthCode(code)`（`:210-249`）不校验令牌、登录码、职工档案三者一致，直接把医生乙的全量档案与应用/院区列表返回。
5. 网关侧：`df-his-gateway` 的 DFHIS-31999（`cc55ecc`，`GrayFilter.java:144-149`）对 Bearer 请求已按 JWT `userName` 净化 `DangQianYhId`，非 Bearer 请求到 `/df-authorization/**` 仍保留该头（兼容 Basic 授权与 DFHIS-31661）。现场网关是否已含 `cc55ecc` 要先核。

**排障提示**：病区医生站里「科室变请选择＋本人病人为空＋标题院区没变」同时出现，说明 `sessionStorage.userInfo` 被整体换成别人、本地又没有这个人的科室缓存。先查同源内嵌入口（病历夹、带工号参数的单点登录页），不要去查登录或切系统流程。具体是哪个菜单按钮触发，离线查不到现场菜单配置与访问日志，须现场核对含 `{ZHIGONGID}` 的地址配置（2026-12-09 晚已由现场日志坐实为病区医生站「病历引用」锚点插件，见本节末「现场实证触发链」）。

**修法（三仓纵深联防，2026-12-09 已编码并推送 `feature-DFHIS-33491`，基于 `origin/RC_2.16.1_250514`；取自该单 `delivery-comment.md` 与 PRD，技能评审未读 diff、未复跑）**：

- `df-web-main`（`7f8d4c901`）：新增纯模块 `src/utils/oauthSessionGuard.mjs`（JWT `userName` 解析、同源内嵌判定、写前一致性校验）并接入 `src/pages/OAuth/login.vue`——无 `code` 时 URL 里的工号若等于当前登录人的 `zhigonggh` 就归一为当前登录人，同源内嵌传入他人账号直接拦截；写 `sessionStorage`/Vuex 前拦截跨用户、令牌与档案不一致、用无 `userName` 的 `client_credentials` 令牌覆盖宿主令牌、写入字符串 `"undefined"`。`src/apis/index.js` 已登录时把 `DangQianYhId` 锁死为当前登录人；`src/apis/login.js` 的 `getYongHuIdByZhiGongGh` 不再带 `DangQianYhId` 头，`getCode()` 只在显式有效入参时才带该头。
- `df-web-cdr`（`bd2f1537`）：同源内嵌优先沿用宿主登录人，不覆写宿主 `sessionStorage.token`（令牌留在 `tokenInfo`，请求管线按需附带），旧用户的陈旧 `tokenInfo` 自动失效，`logout` 只清 CDR 私有键、不再 `sessionStorage.clear()`，不覆写宿主 `userInfo`；独立打开时用工号与院区参数交叉校核，对不上才回退按工号查；身份冲突时拒绝换取他人 `code`。
- `df-mic-oauth2`（`d38d66f4`）：`JwtTokenController.getCode()` 注入 `TokenStore` 验签 Bearer JWT 并校验未过期，以其 `userName` 强制校正 `DangQianYhId`，拒绝空与 `"undefined"` 用户，同时兼容有效 `client_credentials` 与无 Bearer 的独立调用；`getAuthCode(code)` 校验用户非空、缓存 JWT `userName`、`DangQianYhId`、职工档案编号三者一致。接口路径与出入参不变，不发 `df-his-api`。

**独立代码评审加固点（同日第二轮，9 处；评审修复提交 `df-web-main` `ba600828`／`df-web-cdr` `c4b502b`／`df-mic-oauth2` `06876aa`。同类「登录身份守卫」改动交付前照此自检；取自该单 PRD §1.5／§8.4，技能评审未读 diff、未复跑）**：

- **只守主路径会漏旁路**（错误做法）：首版守卫只加在「无缓存时的身份解析」和 `getCode` 一个端点上。评审沿旁路找到漏网：①`df-web-cdr` `getToken()` **缓存命中**后切账号仍会挂起；②宿主 `global_vuex` 的多院区上下文没透传；③URL 里被拆散的 `code` 未拦；④退出或切账号后**迟到的异步角色回写把旧身份写回**（须防复活）；⑤同源宿主态下宿主档案缺职工编号时，`getYongHuJueSe` 会退回用 URL 工号——应优先取宿主用户档案里的工号字段。
- **读共享存储要校验形状**（正确做法）：`sessionStorage`／iframe store 里的坏 JSON、缺当前用户名称字段，`df-web-main` 宿主档案缺职工编号，首版都会空指针或写出 `"undefined"`。读侧按形状校验，写前判空并拦字面量。
- **后端加固要覆盖同控制器的兄弟端点**：`df-mic-oauth2` 只加固 `getCode` 不够，`getJwtToken`／`getAppCode` 须同口径校验，并拒绝不带令牌的裸 `Bearer`（同时兼容无 `userName` 的合法 `client_credentials` 与 DFHIS-31661 无 Bearer 场景）。
- **构建副作用提交前回滚**：Corepack 会自动改 `package.json`，`build/version.js` 会改 `public/config.json`；提交前核三仓 `package.json`／`yarn.lock`／`build.gradle` 零 diff。

**合线状态（2026-12-09）**：仅合入 16.1（`RC_2.16.1_250514`）——隔离克隆逐条 `cherry-pick -x`，0 冲突、`patch-id` 一致；远端回读 `df-web-main` `2dee4a71..6d97b941`、`df-web-cdr` `0b60ae78..9d429f39`、`df-mic-oauth2` `d81039b..fa75fd1`；16.1 目标线复测 `df-web-main` ESLint＋新增 8/8＋7 套＋`yarn build`、`df-web-cdr` 5 套 61 例以上＋6 文件编译、`df-mic-oauth2` 28/28＋`bootJar`；评论 `24908896`、钉钉已发。15.3／SP20 未合；`df-web-cdr` 的 webpack 打包仍因私有源 404 未在本地跑，待 CI／发布流水线；巩留现场所在发布线已核为 `release_2.15.3_SP20_261013`（不含本修复，见本节末），现场网关是否含 `cc55ecc` 仍未核。

**设计取舍（同类缺陷沿用）**：不要只把 `resolveZhiGongIdentity` 的查询顺序改成「先工号后编号」——它会把失败反向挪到「真传职工编号、且该值恰等于他人工号」的场景，也拦不住 `/OAuth/login` 同源覆写与授权服务越权签发；也不要改 `{ZHIGONGID}` 的语义（第三方外链广泛依赖）。正确做法是主站、同源内嵌子应用、认证服务各设一道互不依赖的防线，并用「工号＋院区」交叉校核判定撞号，而不是依赖固定查询顺序。

**拦截提示（测试识别用）**：`检测到内嵌页面授权账号与当前登录账号不一致，已阻止切换身份`、`授权令牌身份与职工档案不一致，已阻止切换账号`、`当前登录用户信息缺失，无法生成授权码`／`登录令牌无效或已过期`、`授权码用户身份与令牌不一致`／`职工档案身份与授权信息不一致`。

**人工复现与验收配方（交付评论 `24913855`，源件 `DFHIS-33491/repro-steps.md`；会话自述，技能评审未操作；给开发测试与现场用，同类「同源内嵌页覆写宿主会话」缺陷沿用）**：

- 常规切系统、切病人、点普通菜单都不会复现（用的是主界面缓存的真实身份）；必须让**同源内嵌页带着别人的授权码进 `/OAuth/login`**。
- 方法一（约 2 分钟，免改菜单、免找密钥、不挑环境）：普通窗口登医生甲进病区医生站 → 无痕窗口登医生乙，在控制台 `fetch('/api/df-authorization/jwtToken/getCode', {method: 'POST', headers: {Authorization, DangQianYhId, YuanQuId, tenantId: '0'}})`（前三个值取自 `sessionStorage` 的 `token`、`userInfo`、`global_vuex.activeYuanQu`）拿到乙的 `code`（5 分钟有效）→ 回甲的窗口，控制台往页面插一个同源 `iframe`，`src = '/OAuth/login?code=<code>&appid=10'`。修复前 2～3 秒后 `sessionStorage.userInfo` 变成乙，按 F5 右上角变乙、科室「请选择」、「本人」病人「暂无数据」；修复后小框立刻显示上面的拦截提示，刷新后身份不变。
- 方法二（纯业务路径，还原现场）：需要撞号医生对（甲的工号＝乙的 `zhigongid`，分属不同院区或科室）和一个同源内嵌病历夹菜单（`/apps/cdr/?...&ZHIGONGID=<职工工号>&...`），甲登录后点「病历夹」再点「病案首页」页签。
- 方法三（约 10 秒，验后端是否已上线）：①不带令牌调 `POST /df-authorization/jwtToken/getCode`——修复前 `returnCode: 1` 并签发出真实 `code`，修复后直接返回「当前登录用户信息缺失，无法生成授权码」；②带甲的 Bearer 令牌、请求头 `DangQianYhId` 传乙，先 `getCode` 再 `getAuthCode?code=`——修复前返回体 `zhiGongDa` 是乙，修复后恒为甲（令牌无效或过期则返回「登录令牌无效或已过期」）。第 ② 项适用于直连 `df-mic-oauth2` 或网关未含 `DFHIS-31999` 的环境，含该修复的网关会先净化请求头。
- 找现成撞号医生对（只读）：`df_zhushuju.gy_zhigongda` 自连接，`a.zhigonggh = b.zhigongid AND a.zhigongid <> b.zhigongid`，两侧 `zhuxiaobz` 均为 0；只做方法一时不需要改工号，任取两个不同科室或院区的测试医生即可。方法二临时改过工号或加过菜单，验证完要还原。

**验证口径与缺口**：`df-web-main` 新增 `tests/oauthSessionGuard.test.mjs` 7 例＋既有 7 套单测、ESLint、`yarn build` 通过；`df-web-cdr` 5 套 node 直跑测试全绿（新增 `sameOriginSessionIsolation` 7 例），但私有源 `@df_scope/df-utils@0.8.40` 返回 404、装不上 `node_modules`，本地只做了 `@babel/core`＋`vue-template-compiler` 的 SFC 编译检查，**没有跑 webpack 打包**，须由 CI／发布流水线复核；`df-mic-oauth2` 在 worktree 下加 `-x generateGitProperties` 绕过 JGit 对 worktree 指针的限制后 24/24 单测与 `bootJar` 通过。撞号专项回归要构造「医生甲 `zhigongid=X, zhigonggh=Y`＋医生乙 `zhigongid=Y, zhigonggh=Z`、分属两院区」的账号对，登录甲后遍历病历夹、病案首页弹窗、右侧外链、切院区／切系统与开嘱；发版时同步确认现场网关已含 `DFHIS-31999`（`cc55ecc`）。

**分析阶段的方向（已按此落地）**：三仓各加一道互不依赖的防线。`df-web-main` 写 `sessionStorage` 前校验令牌、档案、宿主身份一致，同源内嵌跨用户直接拦截，已登录时锁死 `DangQianYhId`，登录前查工号不带该头。`df-web-cdr` 同源内嵌优先沿用宿主身份、不覆写宿主 `token`/`userInfo`、退出只清自己的键，独立打开时编号与工号或院区对不上就回退按工号查。`df-mic-oauth2` 带已验签 Bearer 令牌时以其 `userName` 为准，兑换时二次核对三者一致。不改 `{ZHIGONGID}` 语义、不改表结构、不改网关。

**证据边界**：链路来源为该单 `PRD_AND_CODE_ANALYSIS.md`（工单截图＋源码行号）；修复落点与自测结果取自该单 `delivery-comment.md`／`CONTINUITY.md`，技能评审未读 diff、未复跑。现场触发入口已于同日晚由现场日志坐实，并证明上面这条同源链路不是现场真实走的那条（见本节末）；152 真实门户已做修前／修后对照（会话自述：修前 `2dee4a71` 在线复现同源覆写与院区切换，修后 `6d97b941` 包挂载后登录前后 25/25 请求头锁死、0 个页面错误），16.1 部署后的在线多院区真实撞号端到端复验仍待发版后。云效为「开发测试」并交接临床组（交付评论 `24907012`、加固合线评论 `24908896`；`客户端变更` 记 `df-web-main`／`df-web-cdr`，`服务端变更` 记 `df-mic-oauth2`，`数据变更` 留空）。上面修法三行是首版提交，其后的 9 处加固与合线见前两段。被重开打回、合入 15.3／SP20 或现场验收结果出来后回填。

### 现场实证触发链：跨端口病历夹回嵌 `/apps/10/`，经 `postMessage` 写宿主会话（2026-12-09 18:30–18:46 巩留现场只读取证）

> 证据等级：取自该单 `CONTINUITY.md`「Gongliu Live Production Forensic」段（会话现场只读取证的自述，零生产写入；Loki／PG 原始输出未归档到工单目录）。技能评审只核了两处源码：主仓工作区 `df-web-zhuyuanysz/src/main.js` 的 `runIndepent`（`:114-121`，监听在 `:278`）确有 `mounted` 分支不校验消息来源、直接写 `sessionStorage` 的 `token`／`userInfo`／`global_vuex`（`:114-127`），监听在 `:278`；`df-web-cdr` 的 `views/home/HomePage/index.vue`（16.1 基线）确有 `DEFAULT_ENTRY_PATH = '/apps/10'`（`:30`）、`mode` 缺省 `previewLite`（`:335`）、`type: 'mounted'` 且 `postMessage(payload, '*')`（`:458-463`）。`Home.vue` 的 `scheduleHomePagePreload()` 与现场插件配置未核。

- **现场拓扑（先核这个，再谈修法）**：巩留现场部署线是 `release_2.15.3_SP20_261013`（`df-web-main`@`2d998e6b`、`df-web-zhuyuanysz`@`13e01c54`、`df-web-cdr`@`73af644e`），上面合入 16.1 的三仓修复现场没有；主门户 `http://10.10.30.7:8015`，病历夹是**跨端口独立实例** `http://10.10.30.7:8007`，不是 152／16.1 的同源 `/apps/cdr/`。现场 `df_zhushuju.gy_zhigongda` 现存 29 对在用撞号医生。
- **真实触发入口**（Loki 两次发作 `11:27:37→11:27:41`、`11:26:21→11:26:25`，配合 `gy_caidan`／`gy_chajian_file`）：病区医生站（`100101`）的「病历引用」按钮（`caidanid=257471075873191936`，锚点码 `DF99`）绑定的锚点插件 `257469745130272768`（病历引用窗口打开）。该插件取**登录人工号**拼跨端口悬浮窗地址 `http://<现场>:8007/?zhiGongId=<工号>&client_id=…&client_secret=…&bingRenZyId=…`（`client_credentials` 直连），而其余「病历夹」菜单都走 `code=<内部令牌>`。
- **回旋劫持链**（现场真实 Chromium 只读复现，约 12 秒判定宿主会话被改写；用假 `bingRenZyId`、零写入）：
  1. 医生甲在 `8015` 点「病历引用」→ `8007` 带甲的工号打开病历夹，而甲的工号恰是医生乙的 `zhigongid`。
  2. `8007`（`df-web-cdr`）用 `client_credentials` 取令牌（令牌无 `userName`），`getZhiGongById(<工号>)` 解析成医生乙。
  3. `8007` 的 `Home.vue` `scheduleHomePagePreload()` 在左树加载约 480ms 后**自动预载病案首页**（不必点「病案首页」）→ 挂 `HomePage/index.vue` → 内嵌**回到门户同源**的 `/apps/10/?bingRenZyId=…&mode=previewLite`，并 `postMessage({type: 'mounted', token: <client_credentials 令牌>, userInfo: <医生乙>}, '*')`。
  4. `/apps/10/` 里的 `df-web-zhuyuanysz`（独立运行入口 `runIndepent`）收到消息后直接 `sessionStorage.setItem` 写 `token`／`userInfo`／`global_vuex`。它与顶层门户同源，医生甲的会话被换成医生乙（令牌无 `userName`、院区缓存仍是甲的）。**全程不经过 `/OAuth/login`，网关 `DFHIS-31999` 对请求头的净化也拦不到。**
- **对三仓修复的影响**：三仓守的是「同源内嵌走 `/OAuth/login` 换 `code`」这条链；现场真实链路是「跨端口病历夹→回嵌同源 `/apps/10/`→`postMessage` 写会话」，补修前第 4 个仓 `df-web-zhuyuanysz` 没有任何防线，现场发布线与「病历引用」插件配置也不在三仓修复范围。截至 18:46 写入时：已现场只读复现、补修范围待用户决策。**同日 19:33 更新：第 4 仓已补修，并随四仓合入 16.1／15.3／SP20（含巩留现场线），云效交付评论 `24921025` 已更新；插件配置未改、现场待发版，见本节末「第 4 仓补修」。**
- **同类「身份串号／会话覆写」缺陷的做法**：
  - 错误做法：按 152／16.1 的同源部署推演链路，只在推演出的那一条上设防就合线转测。正确做法：动手前先核**现场**三件事——①部署所在发布线与各仓版本；②病历夹是同源 `/apps/cdr/` 还是跨端口独立实例；③现场日志里发作时刻前后几秒访问了哪个菜单与锚点插件（本例两次发作都能定位到按钮与插件 id）。
  - 会话写入点不止 `/OAuth/login`：凡「被内嵌后向宿主 `postMessage` 令牌与身份、宿主侧写 `sessionStorage`」的独立运行入口，都是并列的第二个写入点。做身份守卫时全仓搜 `sessionStorage.setItem('token'` 与 `addEventListener('message'`，逐个判定是否校验了消息来源（`origin`／`source`）以及身份与当前登录人一致，不一致即拒绝。身份守卫之外还有「界面状态污染」这条轴（内嵌页写宿主 `sessionStorage['global_vuex']` 与 `localStorage['position']`，身份不变但弹选科室／灰屏），见文末 DFHIS-33499 节。
  - 触发不需要点「病案首页」：病历夹左树加载后会自动预载，带着撞号工号打开即触发；上面「方法二」的复现步骤对现场应改为点「病历引用」。
  - 锚点插件拼病历夹地址不要用工号加 `client_id/client_secret`，应与菜单一致走 `code=<内部令牌>`（或沿用宿主已登录身份）。

### 第 4 仓补修：`df-web-zhuyuanysz` 独立运行入口的消息来源与身份守卫（2026-12-09 19:15–19:33 编码并推送 `c6735386b`，同晚随四仓合入 16.1／15.3／SP20）

> 证据等级：合线与验证取自该单 `CONTINUITY.md`「4th-Repo Fix」段、PRD §8.4 证据表与交付评论 `24921025`（会话自述，技能评审未复跑、未见 `gongliu-boomerang-verify.json` 原件）；判定口径由技能评审直读工位 `src/utils/embeddedSessionGuard.mjs` 与 `src/main.js:147-250`（监听 `:381`）核过。

- **合线状态（截至 2026-12-09 19:33）**：四仓 × 三线全部合入并 `ls-remote` 回读——`RC_2.16.1_250514`（16.1）、`release_2.15.3_250515`（15.3）、`release_2.15.3_SP20_261013`（SP20＝巩留现场线）。`df-web-zhuyuanysz`：16.1 `122fc6644..12ff0f514`、15.3 `65ea07c59..f893d2b2e`、SP20 `13e01c543..c3bee8381`；其余三仓见本节「修法」。同单移植时按线预期的冲突点：`df-web-zhuyuanysz` `src/main.js` 注释冲突＋15.3 `.eslintrc.js` 缩进 7 行；`df-mic-oauth2` `JwtTokenController.getAppCode` 保留 15.3／SP20 的 `DangQianYhGh` 查找；`df-web-cdr` `src/App.vue` import 冲突（SP20 无 `patientIndexQuery`）。现场**尚未发版**（SP20 线含修复，现场各仓仍是 `13e01c54` 等旧版）。
- **守卫口径（纯函数 `embeddedSessionGuard.mjs`；`runIndepent` 对 `mounted`／`updated`／`wzhRoute`／`updateToken` 四类消息接线）**：
  - 闸门是「宿主是否已有活动会话」：现有令牌 JWT 的 `userName` 或 `userInfo` 的用户 id 非空，**或** `window.top !== window` 且两者 `location.origin` 相等并已有令牌。顶层窗口自身（`top === window`）一律按无宿主会话放行——验证 Case C（外部独立 `8007` 顶层兼容）靠这一条不被误伤。
  - 有宿主会话时四拒：①消息 `origin` ≠ 自身 `origin`（`cross_origin_host_session_preserved`）；②同源但来者用户 id ≠ 当前用户（`same_origin_user_mismatch`）；③来者令牌里的 `userName` 与来者 `userInfo` 的 id 不一致（`incoming_token_user_mismatch`）；④现有令牌带 `userName` 而来者令牌解析不出（`client_credentials` 令牌，`token_downgrade_blocked`）。`updateToken` 另拒跨源（`cross_origin_update_blocked`）、异人（`different_user_token_blocked`）与无会话时的跨源匿名令牌（`cross_origin_anonymous_update_blocked`）。
  - 被拒后不白屏：保留宿主 `global_vuex` 里的院区／院区列表／工作站／职工信息合并进 props 照常渲染，只 `console.warn`。
  - 只比对 `event.origin`，未校验 `event.source`（读码所见；同源页面内的其他 iframe 仍可发同源消息，是否要补由后续评审定）。
- **验证配方（同类「回嵌写会话」缺陷沿用）**：同一真实浏览器直连现场门户做修复前／后对照，四例各判一次——A 修复前实包复现劫持；B 挂修复后构建产物，宿主身份与令牌不变、预览接口全带本人身份；C 外部独立顶层窗口预览不受影响；D 同源续登（`mounted`＋`updateToken` 同人）放行，异人与降级令牌阻断。
- **仍未闭环**：「病历引用」锚点插件 `257469745130272768` 仍以工号加 `client_id/client_secret` 打开跨端口病历夹（源头未改，现靠宿主侧守卫兜底）；现场网关是否含 `DFHIS-31999`（`cc55ecc`）待核；现场（巩留）发版后的真实撞号回归待做；工单记录里未见第 4 仓的独立代码评审条目。2026-12-09 20:07 起 152（16.1）与 199（15.3，版本 `15.3_20261209_15`）已部署并做修复前→后线上对照 4/4 通过（该单 CONTINUITY 自述；199 发布助手 `evidence/release-199-last.json` 的 `done.ok=true`@`12:07:34Z` 与四个作业 `actualBranch=release_2.15.3_250515` 已核，线上对照结果未复核）。可复用做法：199 的 `web-main-2sftp` 作业原固定在 SP20 线，预发布 15.3 时临时切分支并把上传目录改到「测试中版本」，构建完成后按 SHA256 逐字节还原 `config.xml`（还原结果为该单自述）；152 的 `df-authorization-test` 沿用既有 152 作业分支以保留 152 的 QC／getAppCode 提交。

## 同源内嵌页污染宿主界面状态：弹「选择科室」后整屏灰屏（DFHIS-33499，2026-12-09，新疆巩留医共体；`df-web-main` 三层修复首版 `dbb94e76` 经独立对抗式评审加固 `ee2086be` 后已合入 16.1 `3f0fa345`、152 同源反代 A/B 通过，未合 15.3／SP20、线上包未发版）

> 证据等级：根因、修法与验证取自该单 `delivery-comment.md`／`CONTINUITY.md`／PRD（会话自述）；技能评审直读工位源码核过标识符与接线（`src/utils/embeddedSessionIsolation.mjs` 的导出、`global_embedded_vuex`、`store/index.js:13,97`、`store/modules/appInfo.js` 的 `moni` 守卫、`BasicLayout/index.vue:62-63` 与 `router/index.js:8-9`、`Sso/index.vue:350,357,460`、`preference.ts:32`、`subAppStateSync.js:319-327`、`injectSubAppSync.js:328-333`、`tests/embeddedSessionIsolation.test.mjs` 9 例），未读 diff、未复跑。

**场景**：住院医生站选科室打开住院病人 → 右侧病历夹点「HIS 护理记录单」（`df-web-main` 同源内嵌 `/OAuth/login?appid=12&hasHeader=0&bingQuId=…`）→ 关闭病历夹 → 右键重新加载医生站 → 意外弹「选择科室」→ 选完科室后整屏只剩纯浅灰背景 `#f0f0f0`，蓝条、病人栏、医生站视图全没了。身份（姓名、科室、令牌）没变。

**与 DFHIS-33499 同族但不同轴**：33491 是内嵌页把宿主**身份**换成别人（`token`／`userInfo`／当前用户 id 头）；本单是内嵌页污染宿主**界面状态**（`sessionStorage['global_vuex']`、`localStorage['position']`），身份守卫 `oauthSessionGuard.mjs` 管不到。症状判据：身份没变但出现「弹选科室／蓝条消失／灰屏／患者页签错乱」，先查同源内嵌页对这两个共享键的写入，不要只查 `token`／`userInfo`。

**根因链（基线 `RC_2.16.1_250514` `6d97b941`）**：

1. `src/store/index.js` 的 `GlobalStorage` 不区分顶层窗口与同源内嵌窗口，内嵌护理记录单启动后把 `showHeader=false`、`activeAppId=120101`、`activeXiTong=12`、`activeCaiDan=模拟打开tab` 覆写进宿主共享键 `sessionStorage['global_vuex']`。
2. `src/store/modules/appInfo.js` 的 `SET_POSITION` 把内嵌单点模拟位置 `positionName: 'moni'` 写进共享 `localStorage['position']`；刷新后 `loadAppConfig` 见到 `moni` 触发 `CLEAR_MONI_POSITION` 清空真实科室并弹「选择科室」。
3. 选完科室后 `showHeader=false` 隐藏顶部蓝条、`activeCaiDan` 仍停在 `/apps/12/…` 模拟页签 → `router.afterEach` 跳过患者页签对齐、`child-view` 隐藏 `xiTongId=10` 视图、`view-item-iframe` 中止路由推进 → 灰屏。同类入口 `src/pages/Sso/index.vue` 存在相同串写风险。

**错误做法**：只在 `OAuth/login.vue` 一处加判断；或以为「身份没被换就不用管」，只守 `token`／`userInfo`；或只做隔离不做顶层兜底——历史脏状态（已被污染的 `global_vuex`）刷新后仍然灰屏。

**正确做法（三层，互不依赖）**：

- **隔离命名空间**（纯函数 `src/utils/embeddedSessionIsolation.mjs`）：`resolveVuexPersistenceConfig`／`getPersistedVuexStorageKey` 让同源内嵌窗口的 Vuex 持久化改写到 `global_embedded_vuex`，`/OAuth/login` 与 `/sso` 入口（`isAuthEntryPathname`）跳过宿主旧态回填，`QuotaExceededError` 回落内存；读侧按当前窗口取键（`preference.ts` 先取隔离键再回退 `global_vuex`）。跨域 iframe 与顶层窗口行为不变。
- **模拟位置不落盘**：`shouldPersistPositionUpdate` 让同源内嵌或 `positionName === 'moni'` 的位置更新只驻留当前窗口内存，不写 `localStorage['position']`；`CLEAR_MONI_POSITION` 用 `resolveRealPositionEntry` 优先恢复 `localStorage` 里的真实科室；同源内嵌下 `SET_EJIKU` 不覆写宿主 `localStorage['erJiKu']`；`subAppStateSync.js`／`injectSubAppSync.js` 内嵌下不写宿主 `loginMaoDian` 与 `global_vuex`。
- **顶层刷新自愈兜底**：`BasicLayout.created` 与 `router.afterEach` 调 `applyTopLevelReloadRecovery`（判定 `resolveTopLevelReloadRecovery`、`isSimulatedMenuTab`），顶层窗口在正常 `/apps/:xiTongId/…` 路由刷新时恢复 `showHeader=true`、`activeAppId`／`activeXiTong`、完整患者页签并清理不匹配的残留 `模拟打开tab`；合法顶层无头模拟打开（`isMoNi=1` 或当前路径匹配模拟页签）保持不变。

**返工点（会话内自纠，同类自愈逻辑沿用）**：第 3 层重建患者页签时漏了 `tabType: 'patient'` 与 `...patientTab` 患者上下文展开——状态断言全绿，真实浏览器截图里患者栏丢失。恢复页签必须保留 `tabType` 与患者上下文字段；这类渲染问题只能靠真实浏览器截图判，不能只看状态断言。

**验证配方**：①基线红测：未改动的 `6d97b941` 上加载真实模块复现 4 项污染（宿主 `showHeader` 变 `false`、`activeXiTong` 变 `'12'`、`activeCaiDan` 变 `模拟打开tab`、`localStorage['position']` 被覆写为 `moni`）；②纯函数与链路单测 `tests/embeddedSessionIsolation.test.mjs` 9 例（node 直跑，`npm run test:unit` 全量通过）；③生产构建 Node `18.x` + `NODE_OPTIONS=--openssl-legacy-provider`；④真实无头 Chrome 直接挂载编译产物 `dist/`、用合成脱敏患者数据，验三件事——内嵌护理记录单正常渲染且宿主 `global_vuex`／`localStorage['position']` 保持原值、关闭后真实 `page.reload()` 无「选择科室」弹窗且蓝条／患者栏／医生站 iframe 完整恢复、人为注入脏 `global_vuex` 后刷新能自愈。

**交付状态**：`feature-DFHIS-33499` 提交 `dbb94e76ec0f5ba4cb3a761c2097a7f29e158d2e`（基线 `origin/RC_2.16.1_250514` `6d97b941`，纯前端，无服务端与数据变更），已推送并 `ls-remote` 回读，状态 `code_pushed_pending_release_validation`，云效「新 → 开发测试」并交接临床组，交付评论 `24922283`（内嵌两张验证截图）。待测试／预发环境发布后由开发测试在真实门户＋病历夹环境终验；被重开打回、合入 15.3／SP20 或发布后复验结果出来时回填本节。字段回写脚本 `ok: false` 是「服务端变更／数据变更」留空触发的已知误报（`updateResult.success` 与回读均正确）。
