---
name: his-plugin-dev
description: 东昉医疗 HIS 锚点插件（前端 JS）与 9059 MagicAPI（jd-api / df-oapi）双端一体化开发、本机 44 成员 node:vm 沙箱调试、免环境变量直读《医院环境信息.md》、增量发布回读与安全回滚技能（配套本机 stdio MCP his-plugin-dev，零医院端部署、零 HIS 代码改动）。触发词：HIS 插件开发、锚点插件、his-plugin-dev、前端插件、MagicAPI 双端联调、9059 发布回读、pluginConfig.chaJianPz、DfApp.plugin、测试态插件、插件回滚、插件裂脑诊断、医院环境信息直连、his_plugin_load_env_doc。
---

# 东昉医疗 HIS 锚点插件与 MagicAPI 双端一体化开发（`his-plugin-dev`）

本技能配套本机零依赖 Node 18+ stdio MCP `his-plugin-dev`（6 组 15 个工具），无需改动 HIS 业务代码、无需医院侧新装容器、无需手改 `mcp.json` 或配置环境变量，即可在任意 15.3 / 16.1 / SP20 云 HIS 医院跑通「直读环境文档 → 取证 → 生成 → 静态门禁 → 44 成员沙箱 → 9059 增量发布回读 → 前端测试态推送 → 实测与原子停用回滚」全闭环。

## 首次连接医院与开箱自检（零环境变量首选）

1. **本机开箱体检**：安装并重启 WorkBuddy / Cursor / Qoder / Orca 后，先调用 `his_plugin_diagnose_env()`（不传参），确认本机 `sandbox_ready=true`、`nodeOk=true`、`toolCount=15`、`dfAppPluginMemberCount=44`。
2. **拖入文档即连医院（推荐方式）**：直接把本机《XX医院环境信息.md》（或 `.txt`/`.env`）拖进对话框，AI 调用 `his_plugin_load_env_doc(filePath)` 纯内存载入 HIS 与 9059 MagicAPI 配置并拿到脱敏别名 `alias`；**严禁要求实施、产品或测试同事手改 `mcp.json` 或手动配置系统环境变量**。
3. **医院全链路体检**：调用 `his_plugin_diagnose_env(env="<alias>")`（或直接在任意工具传入 `envDocPath`），纯只读校验 `his_gateway` / `cdn_monaco` / `anchors` / `magic_api(9059 与 Magic-Token 能力)` 全绿后再动工。

## 6 组 15 工具总览与 7 步标准开发 SOP（顺序不可跳过）

- **组 1 环境直连与双端取证（5）**：`his_plugin_load_env_doc`、`his_plugin_list_anchors`、`his_plugin_list`、`his_plugin_get_detail`、`his_magic_inspect_env`
- **组 2 契约库与双端脚手架（2）**：`his_plugin_get_contract`、`his_plugin_scaffold`
- **组 3 静态门禁（1）**：`his_plugin_static_lint`
- **组 4 本机沙箱与安全冒烟（2）**：`his_plugin_simulate`、`his_magic_smoke_test`
- **组 5 受控发布与原子止损（3）**：`his_magic_deploy_incremental`、`his_plugin_deploy_draft`、`his_plugin_disable_or_rollback`
- **组 6 体检与真浏览器验收（2）**：`his_plugin_diagnose_env`、`his_plugin_verify_browser`

标准开发顺序：

1. **直连载入与双端取证（纯只读）**：调 `his_plugin_load_env_doc` 纯内存载入《医院环境信息.md》（严格隔离 PG/Nacos/Loki/SkyWalking/ToDesk/SSH 区块，忽略旧万能密码），再调 `his_plugin_list_anchors`、`his_plugin_list`、`his_plugin_get_detail`（固定走 `/gy-jichufw/sanFangCj/getChaJianFile`，绝不调有懒回填副作用的 `winbff`）和 `his_magic_inspect_env`（显式探测 `:9059` 是否下发 `Magic-Token`）。
2. **契约确认与双端生成**：调 `his_plugin_get_contract` 核对 44 项 `DfApp.plugin` 成员与目标锚点脱敏入参，再调 `his_plugin_scaffold` 一次生成前端 `main.js + chaJianPz` JSON 与配套 MagicScript + `parameters`。
3. **静态门禁与双端交叉核验**：调 `his_plugin_static_lint` 检查前端 7 项坑（语法、禁 ESM、禁末尾双跑 IIFE、禁 `returnMsg` 拼错、直读 `conFig.xxx` 未解析 `chaJianPz` 告警、非空 `chaJianPzJson`、`performAction` 返回契约）、MagicScript `parameters` 一致性与高危写库拦截，以及前后端路径/方法/入参对齐。
4. **44 成员本机沙箱与验证哈希签发**：调 `his_plugin_simulate` 跑通 `ok`/`block`/`down`/`timeout` 场景（支持 `fuJiaScripts` 挂载到 `sandbox.parent` 与 `live_magic_readonly` 穿透实调），全绿签发不可伪造 HMAC-SHA256 `verification_hash`。
5. **9059 MagicAPI 两阶段增量发布与安全冒烟**：先无 `confirmToken` 调 `his_magic_deploy_incremental` 审阅 plan，再带 `confirmToken` 写入（写前基线比对 + `0600` 备份 → UTF-8→Base64→ROT13 保存 → 写后整资源与规范化换行回读防无 `Magic-Token` 假成功；断网交付离线 ZIP），随后用 `his_magic_smoke_test` 在隔离命名空间 `/_mcp_selftest/*` 或只读接口做边界冒烟。
6. **前端隔离测试卡两阶段推送**：凭 `verification_hash` 调 `his_plugin_deploy_draft`（阶段一 dry-run 拿 `confirmToken`，阶段二按 `OSS wenJianId/wenJianId2 → saveChaJianList(qiYongBz=2) → saveChaJianFileList → faBuCj` 4 步零脏行序写入并回读三端哈希）。
7. **真浏览器验收与原子止损交接**：调 `his_plugin_verify_browser` 在测试环境用 `sessionStorage.devDebug='test'` 验证测试卡加载执行与调通 `:9059`（0 报错），并用**非 `DBA` 普通业务账号**在全新隔离 BrowserContext 验证零可见；停用/回滚统一走 `his_plugin_disable_or_rollback`（两阶段确认，停用刷新 `gy_chajianjl`，回滚三端同步）。验证通过后输出双端 SHA-256 与回滚预案，由实施人员人工在简搭页切「启用」。

## 不可妥协的安全与运行口径

- **纯内存直读与凭据零落盘**：`his_plugin_load_env_doc` 强制校验 `.md`/`.txt`/`.env` 白名单、硬拒符号链接与系统/用户敏感目录（`/etc`、`/var`、`/System`、`/Library`、`~/.ssh` 等）及 512 KiB 超限或二进制文件；凭据仅驻留当前 MCP 进程内存（随进程退出销毁）、自动注册全局脱敏集且绝不写入磁盘或回显明文；显式忽略已禁用的 `UNIVERSAL_PWD` / `万能密码`；调试一律用脱敏合成夹具（`references/anchor-fixtures.json`）。
- **两道防生产误伤硬锁**：严禁 MCP 直接设置 `qiYongBz=1`（全院启用）；目标为线上启用插件（`qiYongBz=1`）时硬拒绝原地覆写单槽位 `gy_chajian_file`，仅允许建隔离测试副本（`qiYongBz=2`）。
- **测试态（`qiYongBz=2`）可见范围实情**：依据 `df-web-yewugymk` 运行时源码（`config.js`），`isDevbug = sessionStorage.devDebug === 'test' || userInfo.yongHuId === 'DBA'`——即 `qiYongBz=2` 对开启 `devDebug='test'` 的会话以及 **`DBA` 账号**均可见，**绝不可用 `DBA` 账号宣称普通医生零可见**。
- **CI / 自动化高级可选用法**：非交互式流水线脚本仍向后兼容进程环境变量（`HIS_*` / `MAGIC_*`）、`0600` 环境文件（`HIS_PLUGIN_DEV_ENV_FILE`）与 `~/.config/his-plugin-dev/environments.json`（优先级：显式 `envDocPath` > 当前会话 `his_plugin_load_env_doc` > 既有环境变量与 `environments.json`）。

## 参考文档

- 实施 / 产品 / 测试 WorkBuddy 极简操作指南（30 秒上手与高频话术）：[references/workbuddy-quick-guide.md](references/workbuddy-quick-guide.md)
- 44 项 `DfApp.plugin` 实码契约与降级写法：[references/dfapp-plugin-44-contract.md](references/dfapp-plugin-44-contract.md)
- 9059 MagicAPI 协议、假成功防坑与离线包边界：[references/magicapi-9059-protocol.md](references/magicapi-9059-protocol.md)
- 全脱敏高频锚点入参夹具：[references/anchor-fixtures.json](references/anchor-fixtures.json)
- 未安装本 MCP 时的存量前端脚手架（已并入本技能，仅作向后兼容入口）：[`his-frontend-plugin`](../his-frontend-plugin/SKILL.md) — 5 种原型选型表、`create_plugin.mjs` 脚手架与 `simulate.mjs` 本地模拟器、平台在线编辑器格式（DfApp.plugin 解构 + conFig + 顶层 performAction）与注册清单、failOpen 等硬性规则。
