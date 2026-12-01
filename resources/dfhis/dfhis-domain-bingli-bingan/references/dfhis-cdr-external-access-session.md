---
name: dfhis-cdr-external-access-session
description: DFHIS CDR 病历夹程序外/第三方系统直连（client_id+client_secret，无站内登录）打开时身份缺失、URL 型节点（一般护理记录单/体温单/入院证）只显示主应用欢迎页的排障与修复口径。用于 cdr 地址带 client_id/client_secret/zhiGongId 的直接链接、dangQianYhId 为空、BingLiJiaSupport.buildThirdTree 返回裸 OAuth/login、zhiGongId 到底是工号还是职工ID、getByZhiGongGh 回退、gy_binglijiaxmsz.url/fuwuCs 模板、iframe link 缺 redirect_uri/code 等场景。来源 DFHIS-32858（2026-10-22，广丰区人民医院）；关联 DFHIS-26679/DFHIS-30006/DFHIS-32630。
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
