# 门诊首页（诊疗信息页）输出链：挂号时间与跨院区归属（DFHIS-33534、DFHIS-33535）

两单落在同一条输出链上（`df-web-cdr` `menZhenShouYe.vue` 与锐浪打印 `Master` 装配），合并成一份。

- DFHIS-33534（2026-12-11，新安县人民医院）：4 仓基线 `RC_2.16.1_250514`；当日 12:54 已 cherry-pick 合入并推送 `RC_2.16.1_250514`，17:12 完成合线验证与云效回写（合线回执评论 `24969820`；15.3／SP 线未合），运行态未验。
- DFHIS-33535（2026-12-11，新疆巩留医共体）：3 仓基线 `RC_2.16.1_250514`，仅推 `feature-DFHIS-33535`，未合巩留 SP20 线，现场未复验。
- 证据等级：源码直读＋152 只读库＋各仓红绿单测；33535 另有本地 Playwright 渲染，33534 页面级未渲染（本机未装 Playwright，自测用例与结果表落工单 `testcases/`）；两单都没有现场实机异常栈。

## 1. 输出口矩阵（改之前先对全，历史上就是漏了兄弟入口）

| 输出口 | 仓／文件 | 说明 |
| --- | --- | --- |
| 打印预览（西医／中医） | `df-web-yewugymk` `PRT_menZhenShouYe.js`、`PRT_menZhenShouYe_Zy.js` | 门诊医生站、村医工作站共用 |
| 病历夹、门诊 HQMS 浏览、门诊病历查询、病历质控详情 | `df-web-cdr` `src/views/home/menZhenShouYe.vue` | 四处都是 iframe 或路由嵌入同一页，改一处全部生效 |
| 病案无纸化 PDF | `df-web-bingangl` `src/mixins/menZhenShouYePrint.js` | 复制了同类代码；33535 的跨院区修复未改这里 |
| 门诊 HQMS 导出 | `df-mic-bingan` `HqmsDslRepositoryImpl.java`（`TongJiController` → `exportHQMS`） | 读 `df_bingangl.v_menzhenhqms*` 四版视图 |

## 2. 挂号时间倒挂（DFHIS-33534）

**现象**：编辑页挂号时间早于报到、就诊时间，打印预览／HQMS 浏览／病历夹却显示更晚的时间。

**根因**：`zj_jiuzhenxx` 同时存 `chuangjiansj`（挂号创建时间）与 `xitongsj`（系统时间，会被后续操作改写）。DFHIS-23333 只把编辑页切到 `chuangjiansj`，四处 `Master` 装配仍 `pick` 系统时间字段；标准锐浪模板（`df_zhushuju.gy_danjuxx` 的 `门诊首页_PRT_menZhenShouYe`／`门诊首页_中医_PRT_menZhenShouYe`，控件 `MemoBox343`）绑的也是系统时间字段名；四版 HQMS 视图只在 `mb41`／`ghsj` 一列引用 `jzxx.xitongsj`。

**正确做法**：

- 前端装配对**新旧两个字段名同时赋挂号创建时间**：模板不改即生效，兼容已改模板的医院。
- 不做「新字段为空回退旧字段」，直接对齐编辑页（152 库 `chuangjiansj` 零空值）。
- HQMS 导出在拿到视图 SELECT 项后，用 JSQLParser 只改写别名为 `mb41`／`ghsj` 的列里的 `jzxx.xitongsj` → `jzxx.chuangjiansj`（`normalizeRegistrationTimeSelectItems`）。匹配必须带表别名：裸列 `xitongsj` 会误伤多表 JOIN 下的 `brxx.chuangjiansj`（独立评审 P2）。

**错误做法**：

- 只传新字段、删掉旧字段：未改模板的医院打印出空白挂号时间。
- 下发 `CREATE OR REPLACE VIEW` 覆盖四个视图：单条超过 16,000 字符上限，且覆盖各省市定制列（见 DFHIS-31922）。

**残余**：不经 `df-mic-bingan`、直连视图的院内 ETL 仍取旧值，需各院自行改视图。

## 3. 跨院区查看白屏与抬头错院（DFHIS-33535）

**现象**：医共体同库多院区，中医院门诊医生站病历夹打开患者在人民医院的「门诊首页」整片空白、无提示；能打开时抬头医院名称、统一社会信用代码按当前登录医院取。

**根因**：读链路把「当前登录院区」当成「就诊归属院区」，四个断点：

1. `df-bff-lingchuangmz` `MenZhenXinXiYeServiceImpl` 按当前请求应用查参数【门急诊诊疗信息页_中西医版本】，`df-mic-lc-menzhen` 再无条件回写 `zj_menzhenbrxx.zhongxiyibb`——中医院参数为中医版时，会把人民医院的西医记录改成中医版并落库；同步过敏史／手术也写入查看者院区。
2. `df-web-cdr` 按当前登录 `yingYongId`／院区查单据对象、单据模板与院区，查不到时裸解构 `danJuId` 直接抛异常。
3. `getPlusById(orgId)` 的 `orgId` 为空也直调，接口参数 `@NotBlank`，返回 400。
4. 组件只监听 `$route.name`，同一患者切另一次就诊不刷新。

**正确做法**：

- 版本参数与写入归属一律以就诊记录的院区为准；跨院区时取该就诊院区对应的门诊医生站应用（系统 `04`）查参数，同院区沿用当前应用；`zhongxiyibb` 非空才更新。
- 前端抽成纯函数 `src/utils/outpatientHomepageReport.js`：就诊院区 → 院区信息（`yiYuanQc` 为空兜底 `yuanQuMc`）→ `orgId` 非空才查 `TONGYISHXYDM`。
- 单据模板优先「`danJuNr` 非空且 `danJuMs`＝就诊院区」，再通用 `'0'`，仍无则按当前会话院区回退一次，再无则明确提示而不是白屏。
- 监听路由全路径，并用请求序号防乱序。

**错误做法**：只改前端——拦不住 BFF 用查看者参数覆写 `zhongxiyibb`。

**可复用判据**：跨院区类缺陷先分清「查看者上下文」与「记录归属上下文」；读接口里带落库回写的，逐个查归属字段取自哪一个。

**残余**：`df-web-bingangl` 无纸化 PDF 的同类取值未改。

## 4. 交付状态与证据边界

- 两单均已转「开发测试」。33535 只推 `feature-DFHIS-33535`，待巩留 SP20 线合入发布后用真实患者复验。
- 33534 于 2026-12-11 12:54 合入 16.1 线 `RC_2.16.1_250514`（4 仓 cherry-pick：`df-web-yewugymk` `7b86f23cd..ba207e920`、`df-web-cdr` `9d429f392..20a68e078`、`df-web-bingangl` `e041bf164..18cd0ed49`、`df-mic-bingan` `9e2cad71c..612b2a375`）；15.3／SP 线未合，部署后仍需复验实机打印预览、病历夹／HQMS 浏览、无纸化 PDF 与 HQMS 导出文件。`df-web-yewugymk` 是独立部署的微应用，四仓同步发版才覆盖全部输出口。
- 33534 合线的证据边界（2026-12-11 17:12 收尾后订正；此前记的「未 `ls-remote` 回读、钉钉未核、`CONTINUITY.md` 未随合线刷新」三条已过时）：
  - 直读核对过：四仓 cherry-pick 的 SHA 与时刻出自工单目录合并副本 `his-release-merge/20261211-16.1/{frontend,backend}/<仓>/.git/logs/HEAD`（本地 12:47 落提交，推送约 12:54）；`CONTINUITY.md` 合同状态已改 `merged_to_16_1_pending_runtime_validation`，合线回执评论 `24969820`，`客户端变更`／`服务端变更` 已追加四仓 `RC_2.16.1_250514`。
  - 只有自述、未见落盘日志、评审未复跑：合线后的 `ls-remote` 回读、零上下文 `patch-id` 与源提交一致、新增行命中率 100%、16.1 线上的单测与构建（`df-mic-bingan` 全量 41 套件／288 例，`gy-bingan.jar` 对 152 库 4 张视图实跑改写并通过幂等）、16.1 发布门评审通过、钉钉通知已发。
- 33534 各仓本地验证的可用做法：`df-web-cdr` 锁定的 `@df_scope/df-utils@0.8.40` 私服 404，按 `his-workflow-harness/references/runtime-toolchain.md`「公司 npm 源旧版本下架」口径在仓外临时目录升到 `0.8.56` 跑 `yarn build` 通过（35.78s），仓内 `package.json`／`yarn.lock` 零改动——该仓此前因同一 404 没能在本地跑 webpack 打包（见 `dfhis-domain-bingli-bingan/references/dfhis-cdr-external-access-session.md` 合线状态）；`df-web-bingangl` 用 APFS 克隆的同构 `node_modules`；`df-mic-bingan` 用 Zulu JDK 8＋Gradle 6.8.3 跑 `:mic-bingan-service:test --tests '*Hqms*' :mic-bingan-service:bootJar -x generateGitProperties --offline`，跑完清掉 APT 生成的未跟踪 Q 类。
- HQMS 改写的验收判据（152 库 4 张视图）：改写前后 SELECT 项里 `jzxx.xitongsj` 的出现次数归 0、`jzxx.chuangjiansj` 增加同样次数（本例 1→0、0→1），对改写结果再跑一次不再变化（幂等）；其他省市自定义视图未逐一验证。

关联：[dfhis-prescription-print-diagnosis.md](dfhis-prescription-print-diagnosis.md)（锐浪 Master 双字段先例）、`dfhis-domain-bingli-bingan`（HQMS／病案无纸化）。
