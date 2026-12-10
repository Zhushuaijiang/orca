---
name: dfhis-shouma-sapi-interface
description: 排查/修改手麻（麻醉）系统对接的 DFHIS 外部查询接口时使用。覆盖 /OAPI 网关下 df-sapi mic-sapi 与 df-oapi MagicAPI 的层判定、药品字典 getListYaoPinZd 分页参数 pageIndex/pageSize 与旧 page/size 兼容、手术申请 404「文档路径正确、调用方走错前缀」的非缺陷口径、手术申请查询入参 yuanQuId 必填与 QueryDSL eq(null) 失败形态、麻醉方法名称字段回填（gy_daima daimalb=10078 / jiChuZd.getByDaiMaLb）、内部字典接口不等于对外 OAPI 路由、ICD10 文档缺口与 gy-jichufw/jiBing 现有接口、df-sapi 无 ./gradlew 的定向测试命令。触发词：手麻接口、麻醉接口、药品查询不翻页、传了页码返回第一页、getListYaoPinZd、getPageShouShuZd、手术申请 404、手术申请入参、yuanQuId、maZuiFf、麻醉方法名称、daimalb 10078、gy_daima、getByDaiMaLb、ICD10 接口缺失、OAPI 404、df-sapi mic-sapi。
---

# 手麻外部查询接口（df-sapi / OAPI）

来源：2026-11-16 手麻接口文档 + 两张现场截图（药品查询传 `pageIndex=2` 仍返回第 1 页；手术申请 404；文档无 ICD10 章节）。源码与回归测试已证实；手术 404 的最终口径来自用户在派发会话里的纠正。

## 0. 先判层，再动手

- `/OAPI/...` 只是网关前缀，实际可能落到 `backend/jk/df-sapi/mic-sapi`（Spring 控制器），不一定是 `df-oapi` MagicAPI 动态脚本。
- 用户给 `.docx` 接口文档时，先用 `python3 -I` + `zipfile`/`ElementTree` 提取 `word/document.xml` 正文作为契约正本（本次 `HIS交互规范-手麻接口文档.docx`）；不要只凭截图猜参数名。
- 先按接口路径/方法名搜索控制器（如 `getListYaoPinZd`、`ShouShuMzController`、`JiBingController`）确认层；层判错会白读 MagicAPI 文档。
- 前置机 8010 的药品查询是另一套 `Start/RequestQty/Count/ReturnQty` 协议，不要与 `/OAPI/.../getListYaoPinZd` 混为一谈。

## 1. 药品字典分页：传了页码却总返回第 1 页

**现象**：`POST .../getListYaoPinZd` 传 `pageIndex=2&pageSize=100`，响应恒为 `"page":1,"size":100`。

**根因（已修）**：`ZhuShuJuController.getListYaoPinZd` 只绑定 `page`/`size`；文档契约的 `pageIndex`/`pageSize` 未绑定，被 Spring 静默忽略，默认值把页码压回第 1 页。

**正确口径**：

- 以文档 `pageIndex`（1 起）/`pageSize`（≤100）/`queryCode` 为主参数；`page`/`size` 仅作旧调用兼容回落。
- 下游 Feign `YaoPinApi` 的 `/yaoPinZd/getListYaoPinZd` 仍按 `pageIndex/pageSize` 转发；响应回填 `totalePage/page/size` 与 `yaoPinList`。
- 回归测试断言「第 2 页原样传给下游」，不是只断言 HTTP 200（`ZhuShuJuControllerTest`）。

**本次纠正**：不能把“当前代码只接收 `page`/`size`”反过来当成文档接口的调用要求；这会把契约绑定缺陷变成调用方改参数的临时规避。文档若声明 `pageIndex/pageSize`，应先修正外部参数适配并保留 `page`/`size` 为兼容回落，再用第 2 页测试验证。

**排查顺序**：参数名绑定 → 默认值覆盖 → 下游分页 → 网关。不要一上来怀疑下游 SQL。

## 2. 手术申请 404：文档路径是对的，不要加别名

**现象**：截图请求 `POST /OAPI/<另一前缀>/<手术申请方法>` 返回 Spring 404 JSON。

**范围提示**：用户开场说「2 个问题」却列了 3 条时，多出的那条（本次是手术申请 404）先确认是否算问题，不要默认全部都要改。

**错误做法**：直接给 `ShouShuMzController` 的类级 `@RequestMapping` 加第二个路径别名来「兼容」调用方。

**用户口径（2026-11-16，派发会话第 3 轮）**：第一个药品查询是问题，第二个手术申请不是问题，文档里没错。别名已按此撤回。

**正确做法**：

- 先对照文档路径与控制器映射：控制器只映射文档路径时，404 是调用方前缀写错，不是 HIS 缺陷。
- 只有用户确认「HIS 应当兼容该调用方」后才加 `@RequestMapping({...})` 双映射；否则保持文档契约单一来源。

## 2.1 手术申请查询入参：`yuanQuId` 必填，缺了不是 400 而是 QueryDSL 异常

**现象（2026-11-16 现场截图）**：`POST /OAPI/shouShuMz/getShouShuXx` 只传 `shenQingKaiShiSj / shenQingJjieShuSj / zhuangTaiBzIn / shenQingKsId`，调用方看到「返回有问题」，但报文看不出缺什么。

**根因**：`VO_SM_ShouShuXx.yuanQuId` 标了 `@NotBlank`，但控制器 `@RequestBody VO_SM_ShouShuXx` 没有 `@Valid/@Validated`，校验不生效；下游 `ShouShuXxDslRepositoryImpl` 直接 `shouShuXx.yuanQuId.eq(null)` → `IllegalArgumentException: eq(null) is not allowed. Use isNull() instead`，被包成模糊错误。

**正确入参**：

```json
{
  "shenQingKaiShiSj": "2026-11-01 00:00:00",
  "shenQingJjieShuSj": "2026-11-16 00:00:00",
  "zhuangTaiBzIn": [],
  "shenQingKsId": "",
  "yuanQuId": "<目标环境实际院区ID>"
}
```

- `yuanQuId` 必须用**目标环境真实院区 ID**；别把 152 只读环境 `gy_yuanqu` 的样例值套到别的环境。
- `zhuangTaiBzIn` 是 `List<Integer>`：传 `[]` 或 `[1,2,3]`，不要传空字符串。
- `shenQingKsId` 空串表示不按申请科室过滤（前提是 `QueryDslConditionsBuilder` 忽略空串，需按实际实现确认）。
- 想让缺参变成清晰 400，要在控制器补 `@Valid`；这是行为变更，先确认调用方兼容再动。

## 2.2 返回增加麻醉方法中文名（maZuiFf → 名称）

**需求形态**：调用方只拿到 `maZuiFf` 代码（如 14353），要显示汉字。

**字典口径**：

- 麻醉方法代码类别 `daimalb = 10078`；表 `df_zhushuju.gy_daima`（`daimaid / daimamc / daimalb / zuofeibz`）。
- 内部接口：`gy-jichufw` 的 `JiChuZdController`（`@RequestMapping("/jiChuZd")`）`POST /jiChuZd/getByDaiMaLb?daiMaLb=10078`；Feign 契约在 `df-his-api` 的 `mic-gy-jichufw-api`。
- **内部接口 ≠ 对外 OAPI**：MagicAPI/OAPI 检索没有通用 `gy_daima` 资源，源码里也没有 `/OAPI/jiChuZd` 的网关映射证据。不要向第三方承诺 `POST /OAPI/jiChuZd/getByDaiMaLb` 可用，除非目标网关实测通过；「源码里有 Controller」不是路由存在的证据。

**实现口径（2026-11-16 已在 df-sapi 落地并推送 16.1/15.3/SP20；共享 SNAPSHOT 未发布）**：

- 返回 DTO `DTO_SM_ShouShuXx` 新增只读字段 `maZuiFfMc`；该命名在 `DTO_BA_BingRenSs`、`DTO_Zj_Sy_ShouShu` 等多个 DTO 已存在，沿用，不要自创 `maZuiFfName`。
- 回填放在 SAPI 服务层 `ShouShuMzServiceImpl.getShouShuXx`，不要在 Controller 或下游 `lc-shenqingdanzx` 改：先查申请列表；列表为空、或列表非空但所有 `maZuiFf` 都为 null/空白时，直接返回原列表且**不调字典**；只有至少一个非空 `maZuiFf` 时才按 10078 拉一次字典，建 `daiMaId -> daiMaMc` Map 逐条回填；`maZuiFf` 为空或查不到代码时字段留 null，不影响原列表返回（2026-11-16 终轮用户纠正：原实现「列表非空就查字典」被要求改为全空也不查）。
- 不改查询入参、过滤条件、接口路径、数据库表和构建文件；单测覆盖正常映射、空码、未知码、空列表不调字典，以及「列表非空但代码全为空/空白不调字典」。
- DTO 在 `df-his-api` 共享仓：交付按 `dfhis-shared-api-contract` 合 `origin/dev` + `uploadArchives` 发 SNAPSHOT，消费方 `--refresh-dependencies` 后 `javap` 复核。本机缓存旧 `mic-lc-shenqingdanzx-api` JAR 没有新 setter，会先表现为 SAPI 编译失败；只有本地编译出的新 JAR 通过不算交付完成。用户未授权发布 SNAPSHOT 时，交付说明必须写明「共享 SNAPSHOT 未发布，消费方 CI 仍解析旧快照」，不能把本地验证绿当成已交付。
- 本地让 df-sapi 消费未发布的新契约：不改构建文件（`mavenLocal()` 常被 changing-module 缓存压过），用仓外 init 脚本注入 `~/.m2` 新 JAR；配方与边界见 `dfhis-shared-api-contract` 的「消费方编译期缺新契约、但任务禁止改构建文件」条。

## 3. ICD10：不是缺接口，是文档没列

手麻接口文档没有 ICD10 章节，但系统已有疾病字典接口（`backend/base/df-mic-jichufw/mic-gy-jichufw`）：

- `JiBingController` `@RequestMapping("/jiBing")`：
  - `POST /jiBing/getIcd10ShouZiMu`
  - `POST /jiBing/pageList`：`pageIndex/pageSize/jiBingMc/icd10ShouZiMu/jiBingFlId/jiBingBmFlId/queryString`；`queryString` 模糊匹配名称/拼音码/icd10
- Feign `JiBingApi`：`POST /jiBing/getByConditions`（`JiBingReq`，含 `pageIndex/pageSize/queryString`）

**结论口径**：优先补文档/告知第三方复用现有接口，不要新建重复字典接口。

## 4. 构建与提交

- `df-sapi` 仓没有 `./gradlew`；用 PATH 上的 `gradle`：
  `gradle :mic-sapi:test --tests 'com.df.cbhis.mic.sapi.controller.ZhuShuJuControllerTest' --no-daemon`
- 2026-11-16 实际落点：工作副本在 `origin/RC_2.16.1_250514`，用户说「提交推送」后提交 `c634c379`（2 文件，+41/−4）并推送。提交前先 `git status --short` 确认只含目标文件；worktree 构建的 `-x :mic-sapi:generateGitProperties` 口径见 `dfhis-sapi-jifei-zhuyuanjfdjf`。
- 跨线 cherry-pick 时注意新增单测是 untracked，`git diff` 导出不会包含；须先 `git add` 进真实提交并用 `git show --stat`/`git ls-tree` 回读文件清单，见 `his-release-merge` 陷阱 24。
- 若工作是在 Orca/Codex 派发会话里完成的，提交前先回读该会话尾部的用户口径（见 `codex-session-resume`），主会话压缩摘要可能落后于派发会话的最终纠正。

## 关联技能

- df-sapi 出网推送报文格式：`dfhis-dfsapi-waibujk-wire-format`
- mic-sapi 计费接口与构建：`dfhis-sapi-jifei-zhuyuanjfdjf`
- 跨服务 Feign 契约：`dfhis-shared-api-contract`
- Codex 会话读取/续接：`codex-session-resume`
- 入网分页不是外配处方分页；后者见 `dfhis-external-prescription-pagination`
- 注意 `dfhis-oapi-*` 是 MagicAPI 二开，不覆盖 df-sapi 入网控制器
