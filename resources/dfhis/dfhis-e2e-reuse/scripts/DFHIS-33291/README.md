# DFHIS-33291 今日药费 UI 验证

## 场景

真实 152 登录并选择“门（急）诊医生站”，本地主壳和门诊生产 dist，门诊病人列表双击患者。只读拦截日期、当日就诊和处方三个接口，构造两次就诊 20+30、外配 8、自备 6、删除/作废各 100，预期今日药费 50。业务写入为 0。

## 运行

1. 主壳用 `node build/version.js && ./node_modules/.bin/vue-cli-service build --mode test --report` 构建，默认 production 会使 BUI 指向不可达的 localhost 并白屏。
2. 用 33065 `static_serve.cjs` 起主壳，例如 9147；门诊 dist 用静态 HTTP 服务，例如 8129。
3. 导出门诊专用登录态：

```bash
PLAYWRIGHT_PATH=<playwright-core> TOKEN_DUMP_OUT=<需求目录>/e2e/runtime/token-dump.json node token-dump-outpatient.cjs
```

4. 运行：

```bash
PLAYWRIGHT_PATH=<playwright-core> node verify-jinri-yaofei.cjs
```

脚本内主壳地址为 `127.0.0.1:9147`，门诊静态包地址为 `127.0.0.1:8129`，按实际端口调整。口令仅从 `DFHIS_E2E_CREDENTIAL_FILE` 默认位置或指定凭据文件读取；token-dump 是活凭据，不随包、不上传。

## 通过判据

`runtime/result.json` 的 `status=passed`，并同时满足：可见字段 `今日药费:50`、原药品/检查/合计存在、两次就诊与两次处方查询、无医生/科室/结算过滤、本地资源命中、目标控制台错误 0。截图只截目标字段，避免患者数据和其他右侧字段挤出目标。此前整行患者头截图曾裁掉目标字段，不能仅凭 DOM count 判定通过。

2026-11-23 实测：2 行患者、62 个本地资源、目标错误 0，截图明确显示 `今日药费:50`。合成只读响应不等于现场真实多就诊数据或部署后验收。

## 配置编辑器与旧自定义配置

配置页真身为 `df-web-biaodangl`（`/apps/80/xiTongPz`），不是主壳。复审在 `verify-jinri-config.cjs` 补了旧 `_MZ_BINGREN_TITLE` JSON 只有药品、检查时的字段合并验证。原门诊专用登录态脚本可继续用于 `/apps/80` 配置页；不需要再建一份登录脚本。

1. 主壳保持 `127.0.0.1:9147`，配置编辑器最终源码 dist 用静态 HTTP 服务到 `127.0.0.1:8130`，不同端口时调整脚本顶部 `BASE`/`CHILD`。
2. 在 `runtime-config/` 准备本机临时登录态；归档包不包含该活凭据。
3. 运行 `PLAYWRIGHT_PATH=<playwright-core> node verify-jinri-config.cjs`，结果写入脚本旁 `runtime-config/result.json`。

2026-11-23 实测 PASS：字段树可见“今日药费”，表单同时包含名称与 `jinRiYaoFei`，原药品项保留，6 个本地资源，目标错误 0、业务写入 0。宿主 WebSocket 和 `caiDanId` 异常单列 `hostNoise`，不作为目标链路通过证据。

第三仓构建边界：SP19 的 `@df_scope/df-utils@0.8.40` 已被私服下架，原锁文件的 `yarn install --frozen-lockfile` 与 `--ignore-optional` 均失败。最终使用同应用 RC 工具链（`df-utils 0.8.53`、`df-web-biaodanbjq 0.3.7`）及主壳 peer 依赖构建 SP19 最终源码；未改 package/lock，不代表原锁文件安装或现场部署已通过。
