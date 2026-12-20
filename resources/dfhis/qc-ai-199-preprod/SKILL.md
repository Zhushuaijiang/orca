---
name: qc-ai-199-preprod
description: qc-ai 的 192.168.1.54:3199 预生产与 192.168.5.178（DF-5178）镜像构建、发布、回滚、Compose持久化和镜像包交付流程；用于“发布最新镜像到3199”“5.178也更新”“两套环境同步发布”。同时提供199实连PG识别、ETL/外部视图边界（文书对象回读率低、文书越多越易整例 `BATCH_ETL_MATERIAL_INCOMPLETE`、B/C 类选真实患者前先验对象可读）、批量质控连环失败四根因（遗留 systemd ETL timer 盲区、worker 泛化终态码、ETL_VTE 表合同两侧漂移、评估层 transport 回退 legacy）、HIS 状态轮询 409 `HIS_QC_ETL_MATERIAL_INCOMPLETE`（页面停在「后台处理中」，新回执未透传结果校验，ee80dcc1；同日续修复用状态 partial receipt 被当完整回执、补采完整性回执缺失或身份不匹配、完整冻结回执快速取用，9ef30c72）、批量质控材料不完整按就诊级 fail 隔离与字段预检 manifest 校验按回执声明域（catalog-scoped sync 的有意裁剪不再误报 `SOURCE_MANIFEST_SNAPSHOT_MISMATCH`，e2a8d5b6）、his-ops 与 df-his-mcp（原 his-knowledge 已下线返回 404；含 qc199-df-his-mcp Bearer 服务令牌隔离、locked visit_id 锁界防篡改、MCP_RESULT_SCOPE 受保护键重写与 199 BFF 兜底）发布与现场排障，以及库尔勒现场（172.21.43.0/24，经 119.3.123.58 Windows 跳板 +2288/RDP 7470）ARM64 离线镜像包构建与交付通道（含 Windows SFTP /C:/ 路径坑、现场网络断点）。VTE worker 日志为空／Docker unhealthy 的只读取证（pg_stat_activity 双采样、轮询活动与任务成功分开判定）；VTE producer 回执断言（`assert_producer_receipt` / G-B1）；ACL 属主通道（q199.sh df_waibujk vs q199w.sh df_zhushuju）、REVOKE 需属主账号、错库 0 行不等于对象不存在、152 无 medqc 目标库、嵌套 SSH $var 本地提前展开、凭据走 SSH stdin 不入 argv；HIS 199 发布前核对实际 K8s 集群与 Nacos 发现源（同名 context 不代表同集群，1.54 默认 kubectl 曾指向 152）；HIS 侧跨 schema 读授权三件套（表 SELECT + schema USAGE + 视图 SELECT）；生产8001/3002和桌面安装包走各自专项技能；199 门户侧连通性与门户事实（BFF/mic NodePort 9015/9041 本机不可达、探针只走门户 8015→网关 9000、VTE 菜单与 152 同号同形且已开通 82020001/2/3、gy_yingyong 820102 停用致门户下拉无 VTE 应用需直跳 /apps/82/、199 VTE 前端为陈旧占位构建、查菜单须用 df_zhushuju 通道）；VTE 就诊定向补采刷新口径（单次总预算 `refresh_visit_with_budget`、仅明确协议不兼容才按剩余预算回退 `legacy_tables_v1`、60s 协议不兼容负缓存、`ETL_REVIEWED_SOURCE_TRANSPORT` 两侧默认值不同且非法值显式报错、E5 实例级冷却 15s/10s 与 `asyncio.shield` 在途摘除竞态、E5 轻量刷新 8 字段观测日志，ec9a75a2）。
---

# qc-ai 199 库尔勒预生产环境与 his-ops/his-knowledge MCP 发布

## 镜像发布统一入口（3199 / 5.178）

用户要求发布、更新、打包或回滚这两套环境时，先读 [标准发布流程](references/image-release-workflow.md)，据本次授权选择一站或两站。该流程统一源码基线、不可变overlay、医院配置保留、候选预检、部分失败回滚、Web DNS、业务验收、Compose与主/配套镜像包交付；下文历史事故作为按需定位依据，不能替代标准门禁。

- [切换计划合同](references/switch-plan.md)：使用参数化切换执行器前读取。
- `scripts/stage_sources.py`：从已提交源码暂存白名单文件及SHA清单，隔离dirty工作树。
- `scripts/verify_code_objects.py`：在目标Python中对源码与运行pyc做代码对象比较。
- `scripts/switch_containers.py`：默认dry-run；执行时核Docker daemon/容器/镜像/预检绑定，站点互斥，保留回滚容器和落盘日志。
- 脚本回归：`python3 -m unittest discover -s /ABS_SKILL/tests -p 'test_*.py' -v`。脚本测试不替代业务验收；2026-10-30 已用该执行器在3199完成一次Web-only真实切换，其他服务/站点路径的实战边界见标准发布流程。
- 发布完成自动钉钉通知：线上站点（`3199` / `5.178`）容器切换及业务验收全部通过后，立即按 `dingtalk-group-notify` 技能向钉钉群发送版本更新通知（含生效站点、版本号/镜像 tag 与更新摘要，无需等用户提醒；`dry-run` 或纯离线导包未上线不发）。

环境定位、MCP维护或数据排障按下面相关章节读取，不必加载整套发布说明。

## 强制边界（用户部署策略）

- 192.168.1.54 同机两套环境：**199 预生产**（Web :3199；qc-server 端口/网络以实时 `docker inspect` 为准（可能仅内部网络8000，无宿主端口）；`qc199-pg-*` 容器；医院 XJ-KUERLE-YGT，医院 id 84cdda20-088b-4a7c-8f63-81dc493528ec）与**生产**（:8001/:3002，DF_RMYY）。动 199 时**绝不碰生产容器与端口**（历次 overlay 均验证 :8001 未动）。
- HIS 仓库改动只走特性分支不推 RC；qc-server 允许对 199 overlay。账号/数据勿与 152、compose rehearsal、生产混用。

## 环境速查

- 容器：`qc199-pg-qc-web` / `qc199-pg-qc-server`（用户 10001:10001，workdir /app，uvicorn :8000）/ `qc199-mcp-transparent-platform` / `qc199-pg-etl` / `qc199-pg-redis`；网络 `qc-oneclick-v8-exact-etl-isolated-backend`。
- SSH 访问 1.54 先探测再选路（2026-10-24 实证改口径）：若当前主机存在 `~/.ssh/qc_deploy_ed25519` 可先试 `ssh -i ~/.ssh/qc_deploy_ed25519 root@192.168.1.54` 直连；若无该密钥直连报 `Permission denied (publickey,password)` / exit 255（非网络故障），改走**两级跳板**：经免密 `root@192.168.1.10` 中转 `ssh root@192.168.1.10 'ssh -o BatchMode=yes root@192.168.1.54 "…"'`；文件两段 scp 中转（先到 1.10:/tmp，再从 1.10 到 1.54）。密钥被拒后勿改 expect+密码（单命令 Tcl `$(...)` 替换/引号打架连败 6+ 轮实证），仍勿连续密码认证（有限流）。
- 199 部署为 .pyc overlay：容器内常无同名 .py，比对/核对部署版本要 `ls *.pyc` 而不是找 .py。容器内跑 app 代码用 `docker exec -w /app -e PYTHONPATH=/app qc199-pg-qc-server python …`。
- **容器内探活，不要宿主机 curl**：宿主机 `curl 127.0.0.1:48202` 会因 `http_proxy=192.168.1.10:9981` 被送到代理得 **502 假故障**（2026-09-21 实证）；正确姿势 `docker exec ... curl 127.0.0.1:8000/health`（容器内）。qc-server 健康路径是 `/health`（`/healthz` 是 404）。
- Docker 网络别名 `qc-server` 指向旧 stack（192.168.80.5），不是 `qc199-pg-qc-server`（192.168.80.4）；MCP push 节点 origin 用 `http://qc199-pg-qc-server:8000`（PLATFORM_NODE_ALLOWED_ORIGINS 也要含它，`http://qc-server:8000` 不匹配）。
- `X-Hospital-Id` 头须匹配库内 `assistant_clinical_hospital_id`（199 为 XJ-KUERLE-YGT）。2026-11-11 W62 前容器 env 的 `ASSISTANT_CLINICAL_HOSPITAL_ID=DF_RMYY` 与库不一致，无头请求回落部署值时会 403；W62 已把该 env 修正为 `XJ-KUERLE-YGT`。排障须同时核 env 与库内运行配置，不能用显式医院头绕过掩盖回落链错误（见文末 W62 节）。
- **客户端直连认证**：无 JWT 请求须带 `X-QC-Client-Key == qc199-pg-qc-server 的 QC_CLIENT_INTEGRATION_KEY`。实时在受保护进程内比对，只输出存在/匹配布尔值，不运行会输出全部环境的 `docker exec ... env`。401先区分缺失/错误凭据与后续身份边界；排障细节见 `qc-ai-desktop-client` 技能「prod 包直连 401」节。不要把旧文档中的开发默认值当当前凭据。
- **直连鉴权三层链 + 缺头兜底（2026-09-24）**：密钥（401）→ `X-Platform-App-Id`（400）→ `X-Hospital-Id` → 医院+License（403）。d9c5e6c 起缺头兜底到本部署（医院 `ASSISTANT_CLINICAL_HOSPITAL_ID`、应用 `ASSISTANT_PLATFORM_APPLICATION_ID` 缺省 `deployment-default`），客户端「一个包走天下」。该兜底目前是 `docker cp` 热拷进 `template-limit-20260920` 容器的，**容器 recreate 会丢，下次镜像构建必须含 d9c5e6c**；零副作用探针 `GET /api/v1/assistant/mcp/tools`（有密钥无边界头应 200、无密钥 401）。

## VTE worker 静默轮询的只读验活（2026-11-13 实证）

- **场景**：常驻 `vte_qc_worker` 的应用日志为空，需要在不造任务、不改库、不重启的验收范围内判断循环是否仍在活动。
- **错误做法**：把「进程存在／未见异常日志」直接判为 poll 正常，或把 Docker HTTP 健康检查连接拒绝等同于 worker 循环停止。应用日志与 `State.Health.Log` 是两份证据，不能混算异常堆栈。
- **先确认运行方式**：核对目标容器的命令、进程和 `Config.Healthcheck.Test`；在该容器内读取实际模块的 `run_resident`（`inspect.getsource`，可附摘要）。本次确认正常空队列轮询不记日志、异常分支才记 `VTE resident worker pass failed`；入口不启动 HTTP 服务。后续版本需重新核验，不能把当前日志行为写死成永久事实。
- **再做两次只读采样**：复用 worker 既有 `AsyncSessionLocal` 配置，每次新开 `SET TRANSACTION READ ONLY` 事务查询 `pg_stat_activity`；按已核实的容器来源 `client_addr` 过滤，并用 `pid <> pg_backend_pid()` 排除检查器自身。间隔超过配置的轮询周期，对比同一 `pid + backend_start` 的 `query_start`、`state_change` 是否推进；只输出状态、时间及必要的语句类型布尔值，不输出原始 SQL、连接串或凭据。若连接来源经代理混用、无法唯一归属，保留未证实，不能拿其他连接的活动代替 worker。
- **判定边界**：本次两次独立采样中，同一后台连接保持 `idle`、末条语句为 `ROLLBACK`，但活动时间持续推进；结合循环代码，只能支持「连接持续有事务活动，与空队列轮询相符」。单次 idle／ROLLBACK 不足以判停机或业务失败；该证据也不能替代任务领取、规则执行、租约续期及结果持久化验收。Docker 健康检查失败仍需单列，不能改写成 healthy。
- **来源与证据等级**：2026-11-13 真实容器模块检查＋两次 PG 只读采样，见 `qc-ai/artifacts/vte-dev-plan-20261109/wave2/E_PROBE_199_FINAL_20261113.md` 的 worker 节（原会话 `a5716e90-0ba5-4044-aae2-bd21f54aba57`）；沉淀取证方法，不沿用当次容器 ID、连接 PID 或健康状态。

## 环境号消歧：HIS 152/199 环境号 ≠ qc-ai 199 栈（2026-11-09 实证）

- **场景**：VTE wave1 `release_manifest.template.json` 登记验收环境主机时凭记忆写反（env_152 写成 192.168.199.x、env_199 写成 192.168.1.154），总控两次纠偏（第四波、第三波派单）才修正。
- **根因：「199」双义**——HIS 199 预发环境在 192.168.199.x 网段（PG 199.102、网关/业务门户 199.101），qc-ai 199 栈在 192.168.1.54:3199，两者毫无关系；「152」同理：152 开发环境的 PG/中间件主机是 **192.168.1.154**（192.168.1.152 只是 nacos/OAPI MagicAPI 主机，不是环境代表主机）。两个「199」混联想正是写反的机制。
- **正确做法**：凡发布/验收资产要登记 HIS 环境主机，一律读 `dfhis-company-environment/references/company-environment/`（本地152开发环境.md、本地预发环境信息.md）取值，不凭记忆；写完用 JSON 断言回读：`152=192.168.1.154 / HIS 199 预发=192.168.199.102 / qc-ai 199 栈=192.168.1.54:3199`。

## 3199 qc-server 实连 PG 的判定法与登录（2026-10-24 实证）

- **判定法（勿沿用旧记录/端口映射猜）**：看 `qc199-pg-qc-server` 容器的 env（`DB_NAME`/DB host）+ 所在 docker 网络里 alias `postgres` 指向哪个容器。宿主机端口映射不参与应用连接，不能当判定依据。
- 2026-10-24 实证拓扑：`192.168.1.54:3199 → qc199-pg-qc-web → qc199-pg-qc-server → 容器 qc-oneclick-v8-exact-etl-isolated-postgres（PG 17.10）→ 库 medqc_preprod_20260830，schema 默认 public`。端口仅容器内 5432；宿主机只绑 `127.0.0.1:45553`，**局域网直连不通**。应用账号 `qc_app`；超级用户 `postgres`；密码文件在 1.54 `/opt/yiai/qc-ai-oneclick/runtime-v8-exact-etl-isolated/secrets/postgres_password`（实时读取，勿把密码值当常量写进脚本/文档）。
- **`medqc-postgres17`（0.0.0.0:5433，库/schema 均 medqc）是另一套 canary/旧库**，不是 3199 应用连的库。2026-10-24 事故：按旧拓扑把 qc_rule_sys 130 条规则导进了它——导入成功、查数正常，但 3199 页面看不到，第一轮"缺 0 条"结论因此作废，真实库重做。**"导入成功但应用看不到"先怀疑导错了 PG 实例**。
- **1.54 宿主机上多台 postgres 容器，`docker ps | grep postgres | head -1` 会取错实例（2026-11-12 W77 事故实证）**：旧实例上的 `medqc`/`medqc_prod_20260826`/`medqc_fullpg_20260826` 与应用库**同名 schema、内容不同源**。W77 曾据此误判「VTE 落地表不存在、ETL 未部署」，实际正确库 `medqc_preprod_20260830` 上 9 张 `medqc.vte_*` 表全在（2026-11-12 实测 `vte_patient_assessment=1`/`vte_assessment_item=119`/`vte_prevention=2`/`vte_assessment_event=0`/`vte_scale_dict=0`，`data_source='VTE'`、`hospital_id='XJ-KUERLE-YGT'`）。**结论写成"表不存在"前，必须先从服务容器 env 推导库，再在正确的库上 `to_regclass` 实证**；批量脚本取容器用名字精确匹配，不要 grep 后取 head -1。VTE ETL 落地表（vte_patient_assessment 等 5 张）**只在 `medqc_preprod_20260830`**；结局侧表（vte_outcome_event 等 9 张）2026-11-12 时两库都未建。验收定档口径见 [qc-ai-vte-review-station](../qc-ai-vte-review-station/SKILL.md)「W75 四档验收基线」节，不在本技能重复维护。
- 登录三通道：①最快 `ssh hermes-prod` → `ssh root@192.168.1.54` → `docker exec -it qc-oneclick-v8-exact-etl-isolated-postgres psql -U postgres -d medqc_preprod_20260830`；②本机 psql 走双层隧道 `ssh -L 15433:127.0.0.1:45533 hermes-prod "ssh -N -L 45533:127.0.0.1:45553 root@192.168.1.54"` 后连 `127.0.0.1:15433`（Mac 需先 `brew install libpq`）；③ Navicat/DBeaver 同②隧道后连 15433。
- **现成只读查询脚本（2026-11-09 K28 实证）**：查 199 HIS 源库 / 3199 应用库不必现写管道，仓库 `artifacts/vte-full-run-test/` 有 `q199.sh`（`df_waibujk` 只读查 `192.168.199.102:5432/df_his`，密码取 1.54 `/opt/yiai/qc-ai-oneclick/runtime-v8-exact-etl-isolated/etl/secrets/his_source_password`）和 `q3199.sh`（`qc_app` 查 `medqc_preprod_20260830`），用法 `./qXXX.sh 文件.sql`，内部经 hermes-prod→1.54→qc199 PG 容器 psql。查 VTE 规则表先 `SET qc.biz_domain='VTE'`（不带 GUC 只见 9 行、带上 424 版本全量可见，机制详见 qc-ai-vte-rules）。
- **HIS 199 源库的写通道（DDL/DML 实执用，与上面只读版分工，2026-11-11 W54/W55 实证）**：`artifacts/vte-full-run-test/q199w.sh` 以 `df_zhushuju`（可写）经 hermes-prod→1.54→`docker exec qc-oneclick-v8-exact-etl-isolated-postgres psql -h 192.168.199.102 -U df_zhushuju -d df_his` 执行；`q199.sh` 同链路但用只读 `df_waibujk`，**改数据只能用 w 版**。152 开发库从本机 psycopg2 直连 `192.168.1.154:5432/df_his`（PG 14.8，同一 `df_zhushuju` 账号对 df_yiliaogl/df_zhushuju 两 schema 都有 CREATE，一账号可落表＋菜单两类脚本）。别把「199 预发 HIS 源库 df_his」与「qc-ai 199 栈的 medqc 库」混用（见上「环境号消歧」节）。
- 对该库做规则导入/启停对齐的操作口径（幂等导入、同集合对齐 165 条、映射桥断裂）见 [dfhis-qc-rule-mapping-scoring](../dfhis-domain-bingli-bingan/references/dfhis-qc-rule-mapping-scoring.md#2026-10-24-批量链路规则导入对齐与映射桥断裂)。

## MCP 双服务器与发布链（2026-09-20/21 历史状态；2026-11-27 更新见文末）

> **2026-11-27 更新**：院内节点 `his-knowledge` MCP 已下线移除（`POST /mcp/his-knowledge` 返回 404），HIS 实时能力改由 `df-his-mcp`（容器 `qc199-df-his-mcp`）承接，`his-ops` 仍保留；详见文末「2026-11-27 his-knowledge 下线与 df-his-mcp（qc199-df-his-mcp）接入与防坑」。

- `his-knowledge` **v1.9.0 已封顶 64 工具**；新工具一律进第二服务器 `his-ops`（端点 `/mcp/his-ops`，现 **v1.7.0 / 46**），单服务器上限 64。规划中的独立 `his-pharmacy`/`his-ward` server 因库存/床位无 ETL 表尚未建。
- 新增 his-ops 工具 = qc-server `app/services/` 域模块 + `his_ops_extensions.load_extension_tools()` 挂载 + 域单测。L4 写动作（结算/退费/发药出库/医保提交/取号/住院医嘱提交/停止）一律 blocked，工具只做 mcp-read。
- 平台侧发布链：probe 导入工具 → enable **read / data_scope=none** → publish 版本 → push（`nodes_ok=1`）。`mcp_read` license 映射 `enable_llm_chat`。
- 覆盖口径：按**能回答 / 能执行 / 能分析决策**三层衡量，不是每个 Controller 一个 MCP；当前缺口在挂号收费、药房库存、物资、医保、床位图、CDR。详见仓库 `docs/his-intelligence-domain-coverage.md` 与 `docs/his-intelligence-23h-upgrade.md`（含逐 2 小时漂移检查记录）。

## mcp_node_catalog schema 漂移 → POST /mcp/his-ops 500（2026-09-21 实证）

- **场景**：qc-server 代码模型给 `medqc.mcp_node_catalog` 新增列（`deployment_mode`、`plugin_version`、`applied_revision` 等），199 库表没跟上 → `POST /mcp/his-ops` 500，容器日志 `asyncpg.exceptions.UndefinedColumnError: column mcp_node_catalog.deployment_mode does not exist`（查询参数 `('his-ops','hosted')`）。
- **错误做法**：只重启容器了事（列不存在，重启照样 500）；用 qc_app 直接 ALTER（qc_app 在 medqc schema 无 CREATE 权）。
- **正确做法**：以 postgres/qc_migrator 补齐缺失列并 `GRANT arwd` 给 qc_app → `docker restart qc199-pg-qc-server`（MCP catalog 是**进程内缓存**，启动时从 mcp_node_catalog 恢复 `servers=['his-knowledge','his-ops']`；一次性 `docker exec python` 进程查 provider 为 None 属正常，不代表丢目录）→ 容器内探活验证 initialize/tools/list 的版本与工具数。
- 2026-09-21 起 schema 已齐（deployment_mode 等列已在），勿重复 ALTER。

## overlay 热拷贝与回滚

- 临时现场诊断可用受审的 `docker cp` + 清对应缓存 + restart；它不能作为“新镜像包已发布”的交付证据。正式发布按上方标准流程构建不可变overlay、核验并持久化。
- **涉及引擎覆盖集合或新增引擎依赖时，overlay必须包含完整闭包（2026-10-24 实证）**：只拷本次改动文件后，batch worker 报 `Batch attempt failed type=ModuleNotFoundError`，且日志卫生把模块名 `clinical error text suppressed` 掉，从日志看不出缺哪个模块——实质是新代码 import 了未进 overlay 的依赖模块。正确做法：一次性全量 overlay `engine_revision()` 哈希覆盖的整套引擎文件集（`app/services` 下 `his_qc_*` + `qc_batch_*` + `his_score_sheet` + `llm_qc_models` + `document_text`，及 `rules/schemas` 下 `his_qc_*`；2026-10-24 为 78 文件，集合会漂移，以 engine_revision 实际覆盖为准），本地先跑引擎相关测试自洽再上机。
- **脏树构建陷阱（2026-09-26 AI 服务配置"响应格式错误"实证）**：镜像 tag 指向某 commit ≠ 内容来自该 commit 的干净树——qc-web 镜像 tag a756697 从脏工作树构建带未提交的 Laya UI，qc-server 镜像 8574b40 从干净树构建缺 `laya` 键，前端 `isConfig` 校验缺键直接报「响应格式错误」（HTTP 200，是 shape 不匹配不是后端挂）。**排障动作**：前后端响应 shape 不匹配时先定界——`docker exec <容器> md5sum <文件>` 与本地 `git show <tag>:<path> | md5` 比对，不一致即脏树/混建。修复走 docker cp（同本节轻量发布链，cp 前先核对容器文件与干净 commit 一致避免覆盖冲突补丁），但**修复是临时的：下次镜像重建前必须把对应文件提交进 git**；工作区混入其他在途特性时只提交目标文件，别一锅端。（2026-09-27 闭环：laya 配置 6 文件已提交推送 `fd043c2`，docker cp 补丁不再怕容器重建；工作区仍混着在途特性 his-suggest/laya_score_screen 9 文件未提交，构建勿带入。）
- **已认证端点验证**：在受保护服务进程中按实际医院查询既有合法测试/管理身份，生成短期token并立即发起预期HTTP请求，只输出状态和脱敏计数；不猜密码、不打印或持久化token、不用其他医院身份替代。claims按真实auth契约含sub/username/role；若接口需要库内用户就不能用虚构ID。需要mapper时先import相应models。
- **换镜像前先打回滚 tag**（实证：`qc-server:qc199-his-mcp-v34-pre-v170-20260920`），回滚容器 = 停旧容器后 rename 成 `qc199-pg-qc-server.rollback-*` 保留。
- 重建 `qc199-mcp-transparent-platform` 后**必须重启 qc199-pg-qc-web**：nginx 启动时解析并缓存 platform-server IP，不重启 web 则 `/api/platform/*` 502 连旧 IP（web 内 getent/wget 能通也不能说明 nginx 没用缓存 IP）。
- **手工 recreate compose 容器会丢 docker 网络别名（2026-09-24 实证）**：重建 `qc199-mcp-transparent-platform` 后别名 `platform-server` 丢失，qc-web nginx upstream 写死 `platform-server:8010` 直接解析失败（web→platform curl 000）；修复 `docker network connect --alias platform-server qc-oneclick-v8-exact-etl-isolated-backend qc199-mcp-transparent-platform`。recreate 前先 `docker inspect` 记录 `NetworkSettings.Networks.*.Aliases`，重建后逐一补回，再重启 web。
- qc-web 健康路径是 **`/healthz`**（与 qc-server `/health` 相反；2026-09-24 探 `/health` 得假阴性）。
- **三服务整镜像发布配方（2026-09-24 客户端发布链路上线实证，镜像 tag 带 commit 如 bb72f65）**：
  - platform-server：无现成构建脚本，从仓库 commit tar 源码上机 `docker build`；alembic migration 用一次性 `--rm` 容器挂 backend 网络跑，env 从现容器 `docker inspect` 提取传入。**「/app/data 必须 bind + 安装包不烤进镜像」旧口径已于 2026-09-25 被用户否决并反转（29455cb 起）**：bind 持久化方案被用户驳回（「挂卷很麻烦啊，每次发布怎么挂卷？每个服务器地址都不一样」）——**医院侧交付物的默认形态是镜像内置/启动自动化，不留给现场挂卷或手工步骤**。现行口径：发布数据烤进平台镜像作种子 `/app/seed/client-releases`（manifest.json + `<platform>/<version>/<file>`，构建时 `COPY seed/client-releases /app/seed/client-releases`），容器首启幂等导入+自动下发节点（已有=跳过、缺字节=补齐、内容冲突=不覆盖、新平台首个 stable 自动点亮当前版本），新医院 `docker run` 零配置开箱即用；1.54 的 bind 卷（`/opt/yiai/platform-server/data`，属主 10001:999）保留但降为可选双保险，不挂也能跑。**overlay 打种子坑**：FROM 要用独立 `-base` tag 构建再覆盖正式 tag，否则 COPY 套娃把旧种子再包一层。节点侧 qc-server `/app/uploads` 本来就在 bind 上（`/opt/yiai/qc-server/shared/knowledge-556a537/uploads`），包字节天然持久。
  - qc-server：**禁止从干净 checkout 全量构建**——`data/`、knowledge-packs 被 gitignore/dockerignore 但运行镜像里有（overlay 血统），全量构建会丢内容；正确姿势 `FROM 当前运行镜像` 做 overlay，只加本次 commit 触碰的运行时文件。节点手写迁移去旧唯一性时，旧唯一可能是 constraint 或 index 两种形态——幂等脚本两种 drop 都要带 IF EXISTS 写上，否则现场 DROP INDEX 被旧约束挡住（2026-09-24 c6f2185 实证）。
  - qc-web（nginx 静态）：overlay 用新 `build/` 全量替换 html 前先 diff 镜像现有内容，本例只有 `50x.html`（nginx 错误页）不在 build 里需保留。**替换用白名单清理，不要全删（2026-10-24 dsh 纠正）**：`find . -mindepth 1 ! -name 50x.html ! -name 'demo-*' -delete`——协作方手工挂在 `/usr/share/nginx/html` 的演示静态页（demo-rule-violations.html、demo-10-rules.html）会被全量替换清掉，只能事后重拷；要么白名单保留 `demo-*`，要么 overlay 前通知挂页方，overlay 后复验 demo 页 200/大小。
  - **qc-web 构建：外网不通时 `# syntax=docker/dockerfile:1.7` 会整包失败（2026-11-05 VTE r19 实证）**：Dockerfile 首行 syntax 指令会去 auth.docker.io 拉 BuildKit 前端镜像，拉不动直接 EOF 失败。解法 `sed 1d Dockerfile > Dockerfile.r19` 去行改用内置前端，并用 `--build-arg NGINX_BASE=docker.m.daocloud.io/library/nginx:1.27-alpine` 替换本地不存在的 pin digest；NODE_BASE digest 本地已有可沿用。
  - recreate 传 env 用 `--env-file`，不要 eval 拼接（`ALLOWED_HOSTS` 被 shell quoting 弄坏过一次）。
  - Mac tar 源码包同样要 `COPYFILE_DISABLE=1`（否则 `._*` AppleDouble 文件混进 docker 构建上下文）。
  - 从 **Mac 本机** curl 1.54 的 3199 也会走 Mac 自己的代理得假 503——同宿主机假 502 一族，验证一律 `curl --noproxy '*'`。
- Mac 打 overlay tar 丢 `__pycache__/.pyc/xattrs`（`COPYFILE_DISABLE=1 tar --no-xattrs`），否则 alembic 读到 null bytes 报 SyntaxError；overlay 后 `chown 10001:10001`。

## 199 ETL 数据边界（回答"为什么是 0/空"前先看）

- **2026-11-05 数据源已切 199 预发并清空重建**：ETL 有效源＝管理台 `etl.his.connection`（192.168.199.102:5432/df_his），当日经用户确认清空 29 张落地表后按 199 源全量 merge。下方"快照止 2026-09-01"是 152 时代历史口径，只作参考；引用前必先核当前 `etl.his.connection` 与落地表 `count(*)`，且旧 `.env`（152）与 `.env.local/.env.prod`（3308 旧 MySQL/5433 canary）都不是实际源。
- 快照止于 **2026-09-01**（outpatient_patient_visit ~46.5k，2024-03~2026-09）；"当月"查询返回 0 是数据边界不是未接入，建议换历史月份（如 2026-08 或 2025 峰值月）。
- 无库存（药品/卫材/物资）、床位图、医保限级 ETL 表：库存类查询 fail-closed 返回 `status=empty + data.reason=etl_has_no_stock_table, items=[]`，**库存数量未知不是 0，禁止编造**；号源无快照，不伪造挂号/取号数据。
- 药品字典缺 `qitasx`/`kangjunyxj` 列，per-patient 限级/基药金额算不出，ETL 补列前不做。
- 单个就诊文书 0 条不一定是接入问题：先回医院源库查该就诊文书 `zuofeibz`——全作废则 ETL 同步 0 条是正确行为，判别口径见 [dfhis-qc-rule-mapping-scoring](../dfhis-domain-bingli-bingan/references/dfhis-qc-rule-mapping-scoring.md#病例文书-0-条先查医院源库作废标志2026-10-24-实证)。
- **文件型文书对象回读率低是数据边界（2026-11-11 覆盖收口实证）**：全库 `medical_record_patient` 仅约 433 行/125 住院次有文书投影；「文书越多的就诊越易因单个对象不可读而整例 `BATCH_ETL_MATERIAL_INCOMPLETE`」——材料判定的完整率瓶颈在源侧 MinIO 对象可达性/元数据一致性，不在选例或规则。给 B/C 类（事件受限/材料受限）规则选真实患者前，先确认该例所需文书对象都能读回；整例因任一对象不可读失败时属环境边界，持续追加患者不会改变判定结论。见 `artifacts/his-qc-coverage-20261111/final-153-coverage-report.md` 第五节。

---
交叉引用：Windows 桌面客户端通用三合一通吃包（`universal-allinone.exe` + `.compatibility-manifest.json`）一键构建与四环境（`8001` / `3199` / `192.168.5.178` / `1.10:18800`）上传发布改走 **qc-ai-client-universal-release**；生产 ：8001 发布/JWT/网络/SSH 限流坑见 **his-agent-platform-turns**；平台授权链/网关/实例配置铁律见 **his-agent-platform-architecture**；qc-server/medqc-etl 质控证据链完整性与原生语义保真口径（不布尔化、不推断缺证、保留精度、全量分发的业务口径）见 **qc-ai-evidence-fidelity**；HIS 动态模板字段语义/结构契约（display_name 优先、出院记录 legacy 别名守卫、⟦DFNODE⟧ 占位回填）与统一目录临床名变体召回见 **qc-ai-his-naming-normalization**。

## 2026-09-30 MCP 空数据：旧 worker 数据源与补采队列冲突

- 事故：HIS页面就诊622983有诊疗数据，MCP outpatient-visit-get返回空。旧ETL镜像qc199-pg-f7009d6-clean累计重启4657次。索引uq_etl_sync_request为(task,source_key,status)：队首新pending转not_found撞同键旧not_found，worker整进程退出，后续请求attempts=0。不可仅重启或一次性删队列；需要终态幂等合并、单条失败隔离和进程重试。
- **有效数据源以管理台运行配置为准**：查medqc.system_runtime_config里的etl.his.connection（只输出host/port/database/schema，勿打印password）。本次管理台配置192.168.199.102，而旧镜像仍读取/app/.env里的192.168.1.154。只查环境文件会错误判断“源库没有患者”。先用新worker的_refresh_source_settings验证有效源，再查源视图同患者/就诊身份。连接测试SELECT1、MCP目录发布成功均不证明数据可用。
- 就诊补采必须同时覆盖同患者同就诊的诊断、处方、医嘱/项目、费用、病历、手术；只补outpatient_patient_visit会造成摘要恢复但其他工具空。source_key_values表示**一个复合主键**，不是多个行主键的IN集合；多个子记录须逐个键merge。两维身份过滤及多记录回归用真实隔离PostgreSQL测试，不靠单记录mock。
- **199 ETL 源库 ≠ 现场生产库，跨环境下结论前先报所查环境（2026-10-24 用户反问实证）**：调查「病历文书_转储文书类型」参数时，按 199 源库（192.168.199.102:5432/df_his）查得"HIS 无该参数"，用户随即反问"你查询的是哪个数据库？IP 地址告诉我"，并告知现场该参数值=4。凡"现场有没有 XX 参数/数据"类问题，**不得拿 199 ETL 源库的状态当现场证据**——两者参数配置、CDC 转储行为都可能不同；下结论前先报所查库 IP/库名/schema 请用户确认，或显式标注"此结论仅限 199 源库"。（转储参数与文件型文书正文回读细节见 [dfhis-qc-rule-mapping-scoring](../dfhis-domain-bingli-bingan/references/dfhis-qc-rule-mapping-scoring.md) 文件型文书小节。）
- 现行实现：运行时HIS配置缺失不回退旧env；队列重复终态合并累计attempts；单条失败rollback后继续；连接异常2~60s指数退避；本地/tmp心跳+etl.worker.status供管理台15s轮询；补采/常态180s、全量7200s无进展由看护线程退出，restart策略恢复。Docker HEALTHCHECK本身不会重启unhealthy容器。长全量运行需看源端FETCH、CPU和目标阶段是否推进，不能仅因心跳年龄增长就杀。
- 新装Compose将ETL_PG_PASSWORD传为空字符串，Settings必须容忍管理台尚未配置源库，否则会在worker启动前崩溃。日志/运行目录优先named volume并由镜像预设UID10001，心跳放/tmp避免现场bind权限导致误故障。
- 线上镜像：medqc-etl:qc199-self-heal-family-v2-20260930、qc-server/qc-web-vue3:qc199-etl-health-be8741c-20260930。真HTTP验证622983摘要1、诊断3、处方3、项目8、病历摘要1；请求done、队列无pending；同机生产8001未改。后续源配置/全量进度需现查，不沿用本文日期当作永久快照边界。

- 真实自愈演练：隔离数据库断开Docker网络后worker报告recovering并退避4次，恢复网络后health自行恢复、RestartCount0，无需人工重启；ARM64修正版0d2f6e5包还验证空源密码新装保持disabled、同卷重启和归档回读。源码证据在qc-ai/docs/releases/2026-09-30-mcp-etl-self-heal.md。

- **发布前读取实时容器配置**：不要把旧交付记录的48202宿主端口当常量。2026-10-02克隆qc199节点前核对发现其PortBindings为空、使用内部固定IP；重建须保留实际IP、网络别名、挂载、环境和重启策略。宿主Python健康探针用禁代理的opener，curl用--noproxy，否则真实200可能被代理转成假失败并触发错误回滚。

## 2026-10-16 联合试发布：地址、凭据接线与负控分开验证

- HIS实际AI地址、BFF既有凭据接线、Secret/env单独授权与原登录负控的单一规范见 [HIS质控联合发布门禁](../his-agent-platform-architecture/references/his-qc-login-config-recurrence.md#199-联合发布补充门禁2026-10-16-实证)。不要把节点健康或199环境名当作地址/凭据已接通的证据。
- 节点已有集成凭据不等于 BFF 已接通。本次节点内只读探针无key/错key均401，既有key400且要求 `X-Operator-Id`；这是通过密钥门禁后进入身份校验，不是网络失败或密钥错误，也不能为了拿200伪造默认角色。较新 `/assistant/mcp/tools` 有操作者与授权校验，旧文档“仅有key就200”的预期不可机械套用。
- 同机预发overlay先绑定当前容器ID及镜像、逐模块比较运行 `.pyc` 与本地基线代码对象；仅FROM当前镜像覆盖白名单文件。重建后核对Env、HostConfig、挂载、固定IP、网络别名与原容器一致，保留旧容器回滚，检查新OpenAPI及实际代码，生产容器ID/镜像/StartedAt前后不变。不要把Docker create时使用的镜像内容ID误判为tag丢失后的旧版本，必须回读实际Image ID。
- **Mounts 顺序假差异（2026-10-17 unknown候选发布实证）**：Docker recreate可能只调整 `inspect.Mounts` 数组顺序，直接列表相等会在候选健康后误触回滚。先要求 Destination 唯一，再按 Destination 排序比较每个完整挂载对象（源、目标及所有选项均不丢）；重复目标或任何字段变化仍拒绝。Env、HostConfig、固定IP和别名分别完整核对，不借此放宽。首轮回滚证据保留，修检查器后用新候选名执行。证据 `artifacts/his-qc-login-recurrence-20261016/unknown-mount-order-diagnosis.json`。

## 统一 OpenAI 兼容服务与本地 Qwen 思考扩展（2026-10-19 实证）

- 本地 llama.cpp / vLLM 兼容服务可能忽略 `thinking:{type:disabled}` 或顶层 `enable_thinking:false`，仍然产生 `reasoning_content`；测试按钮固定 `max_tokens=32`，可能返回 HTTP 200、`content:null`、`finish_reason:length`。页面“可能缺少 /v1”只是通用错误提示，不能据此认定地址错误，调高页面默认输出预算也不会改变测试请求的 32 token。
- 使用候选配置对照请求验证该服务是否接受 `chat_template_kwargs:{enable_thinking:false}`。本次关闭模板思考后只用 3 token 返回“连接成功”；单纯把预算增加到 512 也能出正文，但没有关闭思考。不要把思考内容当作测试成功的正文。
- **用户纠正：OpenAI 兼容服务不应为了思考扩展拆出“本地 Qwen”配置选项。** `cd2c360` 的临时 `local_qwen` 预设已由 `3ae45c5` 合并回 `custom/openai_compatible`，不再让用户选择服务端实现或额外填写参数格式。旧 `local_qwen` 配置读取时自动迁移，保存时持久化，地址/密钥/模型/业务路由不变。
- 配置测试/首次保存只用“只回复：连接成功”的合成提示识别扩展：既有 `thinking` → `chat_template_kwargs` → 无扩展。只在 HTTP 400/422 明确拒绝扩展，或 200 仍返回思考内容时尝试下一种；401/429/500 不作为协议差异重试。正文为空仍拒绝，不拿 reasoning 当正文。能力按地址、模型、凭据、provider 隔离缓存，保存为服务端私有 `llm._thinking_format`；普通 UI 重存保留它，改变地址/模型/凭据后重新识别。普通对话和工具调用统一读取同一能力，采样扩展仍保留原 vLLM 边界，不按模型名或内网地址猜协议。
- 保存时按 `/v1/models` 实际 `meta.n_ctx` 核对上下文窗口；切换服务后清除旧服务的 `original_qc_model`/`original_qc_context_window`，让原 HIS 质控路由继承新模型，避免旧模型名被发送到新服务。保留 OCR/ASR/Laya 的原值，配置和密钥通过原管理 API 保存并回读，凭据不进入报告。
- 验收包含：通用 provider 无已保存提示时的真实自动识别、页面 nginx 入口读取/推理测试、服务层普通对话、带工具请求，以及不重填密钥的 UI 重存；不能只测本机 curl。统一版通过 12 项隔离回归（含原 HIS 质控模型覆盖保留/清空规则），仅更新配置服务、LLM 设置和传输三个模块，其余 587 个运行模块字节不变，避免按旧基础镜像 recreate 丢失其他在途热补丁。重建镜像需包含 `3ae45c5`。证据：`artifacts/unified-openai-20261019/README.md`、`deploy-result.json`；回滚配置含凭据，只保存在服务器权限 0700 的目录中。

## 2026-10-24 overlay 镜像层数上限

- 实证：运行基线有 121 个 RootFS.Layers，逐文件 COPY 构建到第五个文件即报 `max depth exceeded`。发布前用 `docker image inspect <当前镜像> --format '{{len .RootFS.Layers}}'` 检查层数。
- 仅将白名单源文件及已核实需保留的运行热修字节放入隔离构建目录，再用一次 `COPY app/ /app/app/` 和一次编译 RUN；仍 FROM 当前镜像，禁止为绕过层数改用干净旧镜像。候选与运行容器的白名单外全部模块继续逐字节比对。
- 本次候选保留 596 个其他模块，health/ready、无凭据/错误凭据负控、配置/挂载/IP/别名及生产容器不变检查通过。证据：qc-ai `artifacts/qc199-catalog-digest-20261024/machine-release-execute.json`。

## 2026-10-24 预发 smoke/验收：并行会话冲突与结果归因

- **共享 199 预发环境随时被并行会话换镜像，smoke/验收结果必须绑定运行时版本三元组**：本轮 2 例 smoke 期间 qc-server 容器被并行发布两次 mid-run 替换（`e120163c`→`e14f1f6`→`91108488`），门诊例的 `commit_unknown` 与出院例 `HIS_QC_TEXT_EXTRACTION_UNAVAILABLE` 失败时刻均紧邻容器重启，两轮结论都不可归因。错误做法：拿到失败终态就当缺陷定性。正确做法：启动前后记录 qc-server/ETL 镜像 ID、BFF 版本、规则目录三元组（如 QC `aa930b81` / BFF `15.3_20261023_26` / 目录 `4c1c3619`）及容器 StartedAt；每个 case 出终态后回对当时镜像；失败/被拒时刻回对环境事件：终态失败对照容器重启（±1 分钟内有重启即判噪声），任务**被拒**对照并行发布任务时间戳——发布进行中容器尚未换，只看重启会漏判（2026-10-24 实证：9 例矩阵中两例门诊拒绝时刻与并行发布任务相差 <1 分钟）。命中即换稳定窗口重跑而非解读。
- **开跑窗口判据**：无发布任务在跑 + 最新 release task `done ok:true` + qc-server healthy 且稳定 ≥10 分钟（本轮最终在稳定 80 分钟的窗口启动验收）。多会话并行时待命不占环境：只读监视本地回执 + `docker inspect`，不重复部署；发现工作区有他方在途产物（并行 artifacts 目录、同一 runner 被他方小修）时与之共存，不覆盖。
- **共享 git 工作区禁跑 `git clean -fd` / `git checkout .` 等工作区级清理（2026-10-24 dsh 纠正）**：一次工作区级清理删掉了协作方刚写好的门诊演示文件（op-*.csv、build_outpatient.py、refresh_outpatient.sh、DEMO-10-OUTPATIENT.html），只能事后重建。只按具体路径 checkout/add 自己的文件；未跟踪文件可能是并行会话的在途产物，删前先确认归属。
- **发布方镜像口径（2026-10-24 dsh 双向纠正）**：上面是验证方视角；作为发布方，共享环境有批量任务在跑（`qc_batch` running/queued，含协作方随时新建的批次）时**不发 qc-server/batch-worker overlay、不重启容器**——mid-run 重启使整批结果不可归因。后端 overlay 以**批次终态**为放行条件（挂监控等终态再执行+冒烟），协作方中途取消重建批次（本轮 7384ea9b 0/5 取消→dfe91752 重建）就继续等，不抢窗口。
- **切换窗口内发现基线已被并发发布推进 → 拦截自己的切换并重建候选（2026-11-06 病程修复发布实证）**：按计划准备切 3199 时，现场已被另一发布更新为 `qc-ai-api:vte-materials-r20-20261106`（601ba26a）。此时绝不能把基于旧基线构建的候选 up 上去覆盖刚发布的版本；正确动作 = 拦截当前切换，改 FROM 刚确认的现运行镜像重建候选，重过门禁后再切。
- **长矩阵跨栈分裂的记录口径（2026-10-24 实证）**：共享环境下 9 例矩阵（约 25-35 分钟）常装不进一个稳定窗口，中途栈再换后按例绑定当时运行身份**如实记录分裂**（如 5 例旧组合 + 2 例被拒 + 补跑新组合），不整批作废重跑；被拒例等下一个稳定窗口补跑补齐，补跑前先清理残留 runner 进程（驱动脚本超时被杀后 child 仍可能在打环境）。
- **门诊 `commit_unknown` 终态语义**：HIS 侧最终写入在 qc node 回复后抛异常即得此态；winbff BFF 把该异常整个吞掉、不留日志行，定位只能靠 runner 侧 dump terminal response（只 dump 计数与 `reasonCode` 等非临床字段）。本轮它随旧镜像消失（新镜像变 `partial`），属部署窗口噪声而非稳定缺陷——语义与取证路径可复用。
- **直接手跑 runner 会吃到 stale env 凭据**（`CREDENTIAL_REJECTED`）：凭据用运行时核验过的来源注入，不读旧 env 文件。
- **正式验收数需冻结窗口全量重跑（2026-10-24 9 例矩阵实证）**：跨栈分裂的矩阵只能按例绑定身份如实记录，不能拼成"单调改善"结论——门诊同一病例因目录/模型组合变化可在 12/40 与 3/40 之间跳；要出单一栈身份的正式达标数，必须等一个冻结窗口把全部病例重跑一遍。
- **90% 机器判定率的结构性上限（用户口径，勿再追不可能目标）**：门诊 6019–6029 共 11 项无评分标准，用户已确认无标准可补、不补 0、保留 config_missing → 门诊合法上限 29/40=72.5%，补齐分值标准前 90% 数学上不可达；住院/归档最大单一杠杆是 `MACHINE_EXECUTION_GATE_BLOCKED`（每例 117–121 项，需逐映射核 executionGate ready 条件为何不满足）。
- 证据：qc-ai `artifacts/his-qc-api-selftest-20261023/SMOKE-RESULTS-20261024.md`（每轮运行对应镜像/BFF 版本、两次被打断的时间点、部署栈与 HEAD 差距表）；9 例矩阵结论与阻断清单见同目录 `MATRIX-ACCEPTANCE-20261024.md`（0/9 达标、机器明确判定 71/1275 vs 旧基线 17/1036，commit_unknown/提取失败两承接缺陷未复现）。

- 批量预计算与HIS取用的完整结果、原序、API/Worker引擎一致性及零新增模型调用验收，见 [质控映射与计分口径](../dfhis-domain-bingli-bingan/references/dfhis-qc-rule-mapping-scoring.md#批量预计算与his即时取用必须验收同一完整结果2026-10-24)。

## 2026-10-26 原始精度、发布与旧批次

- overlay 复制既有 .py/.pyc 用 copy2 保留 mtime；copyfile 内容相同但时间改变会触发缓存重编译，使非目标模块字节比对失败。应回滚、修复制方法、换候选名重发，不放宽校验。实证：69af2ed5 clock overlay 首轮回滚、r2 通过。
- 规则目录变更后，不直接改旧批次 source_contract.catalogDigest 或恢复旧结果混跑；保留历史，按旧批次完整患者/就诊集合 preview 后创建新版本重评，包含旧成功病例。

## 2026-10-26 前端运行配置与只读候选预检

- **前端 FROM 当前镜像、复制 live runtime-config.js 仍不足以保留现场配置（实证）**：`/docker-entrypoint.d/40-runtime-config.sh` 每次启动都会重新生成该文件；同一 Env 下，现场人工维护值也可能被覆盖。本轮独立候选的全树摘要仅 `runtime-config.js` 变化、nginx 树完全相同。正确做法是保持原 Env/nginx/启动脚本不变，在镜像 `/opt/qc-web/` 封存已核验的 live 字节，以末尾 `99-qc-products-preserve-runtime-config.sh` 恢复后继续做完整树与 HTTP 字节验证。启动 hook 和封存文件纳入不可变产物，不把“启动后新值”作为新的通过基线。构建修正需换 runner revision/候选身份，保留失败候选证据。
- **只读候选导入仍可能需要 Redis（实证）**：`import app.main` 会初始化 `ASSISTANT_CONVERSATION_REDIS_REQUIRED` 后端并 `PING`；`--network=none` 下会在 assistant_conversation_service 抛 RuntimeError。纯代码 inventory 保持 network none；真实导入/契约探针接运行容器的唯一已核验专用网络，使用随机 IP、无旧别名、无端口、只读根目录及写入冻结，不用禁用外部集成来绕过依赖。全量构建与批次切换门禁保持原要求。
- 本轮证据：qc-ai `artifacts/hospital-product-controls-20261026/publish/` 的 `frontend-diagnostic-result.json`、前后端 preflight/execute 回执、`api-smoke.json`、`live-browser-result.json`。后端仅替换授权 API 与 schema，697 个其他模块逐字节相等；实际页面 11 项产品弹窗只读验收通过，未修改真实授权。

## 2026-10-27 整套镜像一致性与 MinIO 验收

- 定位修复曾因 `FROM` 较早 qc-server tag 而回退了后续 MinIO/ETL 路由，Web、ETL、batch-worker 又分别停在不同版本。后续功能 overlay 不得只验证本次新增点：必须比较 qc-server、batch-worker、ETL、Web 四项运行镜像与目标功能清单，从最新完整基线合并本次改动，并同时验证 API/Worker `engine_revision` 一致。发布包证据：`artifacts/qc199-complete-minio-anchor-20261027/`。
- MinIO 配置不能只验 Web 表单或 HEAD bucket：qc-server 与 ETL 必须持有同一个独立 `ETL_RUNTIME_CONFIG_KEY`，保存后 GET 不得返回 secret，数据库仅存 `secret_key_ciphertext`；再以精确 `patient_id + visit_id + doc_id` 元数据下载一份真实文件、解析并写回。个别对象 404 是源文件缺失，可继续其他精确候选，不得猜对象路径或放宽身份匹配。
- qc-server 和 ETL 的正文解析器是字节一致合同；给 qc-server 增加原生元素锚点时须同步 `medqc-etl/src/medqc_etl/document_text.py` 并跑合同测试。本次真实 XML 回读保留原文且解析出元素锚点，ETL 全量测试 `121 passed, 61 skipped`。
- **全量 merge 停在某 family 先查视图是否恒零行、源端写入是否变了（2026-10-27 实证）**：`medqc_medical_record_sign_view` 旧定义从 `ws_binglijlnr` XML 里取 `node[@name="CA签名"]`，当前 HIS 已不再内联写该节点 → 视图恒 0 行、merge 停在 `medical_record_sign`。正确修复是改经 `ca_qianmingjl.jiluid = ws_binglijl.binglijlid` 关联取签名，**视图名与 7 列顺序/类型保持不变**（下游合同不感知），并同步登记 SQL 与 `pg_get_viewdef` 比对基线。排障口径：merge 停在单一 family ≠ 队列故障，先 `SELECT count(*)` 该视图并核 HIS 源端是否停写原取数路径；新 Definition SHA256 `e28cbf74…`（旧 `b4a5c925…` 恒零行）。证据 `artifacts/his-qc-integration-release-20261026/etl-all-views/final-36views-20261027/FIX-20261027.md`。
- **平台镜像包不含 ETL（2026-10-27 实证）**：`qc-ai-image-release.v1` 包（manifest `qc-ai-image-release.json` + `images.tar`）只带 qc-server/platform-server/qc-web；ETL 与 batch-worker 是 companion 镜像，必须单独 overlay 部署，并逐服务核对 `externalViewsTransport`（etl=true、batch-worker=false）、API/worker `engineRevision` 一致、批次门禁（`qc_batch_job` 活跃 0 且 `qc_batch_item` running 0）。平台 image-release 页面发布成功不等于 ETL 已更新。
- **共享脏工作树构建 overlay，关键行要在构建脚本里显式钉住**：ETL r9 构建脚本在发机前把 `reviewed_signature_facts.py` / `reviewed_external_views.py` 的 scope 串替换为 `current_valid_inpatient_document_jiluid_linked_type1_or3_only` 并 `assert` 命中，防止并行会话 revert 静默丢掉签名来源修复；构建后仍按 preservedModules/源哈希核对。不要假设工作区内容在构建期间稳定。

## 公司测试医院 DF-5178（192.168.5.178，2026-10-27 发布）

- **拓扑**：qc-ai 一键栈 compose 项目 `qc-ai`，容器 `qc-ai-qc-server-1` / `qc-ai-etl-1` / `qc-ai-qc-web-1`。基础 compose `/opt/yiai/release-20261009-59b341d1-amd64/docker-compose.yaml` + `/opt/yiai/master-a82ba6402-amd64/compose-override.yaml`，发布 override 为 `/opt/yiai/<release>/compose-override.yaml`。HIS 源库 `192.168.5.92:5432/df_his`（df_bingli/df_waibujk/df_oss），QC 库 `192.168.5.178:5433/medqc`（schema `medqc`）；两库独立，SQL 不混库执行。客户端包 `hospital-packs/df-5178.json`（baseURL `http://192.168.5.178`、hospitalId `BOOTSTRAP`、platformApplicationId `04`）。
- **发布/回滚**：`/usr/local/bin/docker-compose --profile etl -f <base> -f <master-override> -f <release-override>`（cwd=BASE）。先把现网 tag `docker tag` 为 `rollback-<release>`，stop 三个容器 → 全部 rename 为 `<name>-rollback-<release>` → `up -d --no-deps qc-server etl qc-web`；失败 trap 反向 rename 恢复，回滚容器/镜像保留。健康门禁：容器内 qc-server `/health`、qc-web `http://127.0.0.1/healthz`、etl `State.Status=running`；宿主机 curl 会吃代理假 502。
- **env**：release override 把同一个 `secrets/etl-runtime.env` 同时挂给 qc-server 与 etl（共用 `ETL_RUNTIME_CONFIG_KEY`），并只给 etl 设 `ETL_REVIEWED_SOURCE_TRANSPORT: external_views_v2`；未设时 ETL 默认 `legacy_tables_v1`，6 张透传视图不生效。
- **验收**：先跑候选契约探针（OpenAPI 含 `/api/v1/qc-config/etl/minio/connection`、`element_anchors`、ETL cryptography/加密模块），再按同技能「2026-10-27 整套镜像一致性与 MinIO 验收」做 MinIO 保存/测试 → GET 不回显 secret、DB 只存 `etlcfg1:` 密文 → 精确身份真实文档回读写回 → qc-server/qc-web pin 不变。发布回执见 `artifacts/etl-minio-rtf-release-20261027/release-result.json`（2026-10-27 三服务发布通过）。


## 2026-10-29 批量质控“原质控类型”一直加载

- 若 source-options 无响应而 /health 正常，先查 `etl_sync_request` 的 `qc_rule_configuration` 是否 pending，再查 ETL 日志每轮 merge 时长。该 API 使用 UUID 独立 ETL 配置刷新，不能用旧成功 receipt 或直读 HIS 临床表兜底。
- 本轮实证：ETL 同线程先处理队列后跑约25分钟全量，配置刷新等不到下一轮，超出120秒；`next_cycle=now+interval` 的 now 又是开始时刻，造成长全量连续运行。修复为只消费配置任务的独立线程，主线程明确排除该任务；全量下次时间以完成时刻计算。新增并发测试须在 full merge 被 Event 阻塞时证明配置请求仍完成，并验证两通道筛选互斥。
- 只修一个懒加载页面可保留现场所有共享资产：构建后验证新页面每个 import 的文件名及字节与现场相同，仅增加页面 JS/CSS，并生成新入口主 JS、替换 index.html 引用；禁止直接重写旧缓存文件或整站覆盖掩盖基线差异。runtime-config 按上述启动 hook 规则保留。
- 证据：qc-ai master `7432a2f8`；`artifacts/batch-options-loading-20261029/verification.md`，实测住院3.621秒、门诊6.697秒，均200。

## 2026-10-29 Python 编译产物的一致性

- 同一份解析器源码在两个 Python 3.10 Docker RUN 中分别 compileall，含 frozenset 的常量可能因哈希随机化产生不同 pyc 字节，导致 API/worker `engine_revision` 不同；源码相同与各自测试通过不足以放行。对同 Python 版本，编译一份 canonical pyc，再用 Docker 多阶段 COPY 同一文件到 worker，其他模块保持原镜像字节。ETL Python 3.11 单独编译，但源文件仍须与 API 相同。
- 实证：批量提交/正文修复发布首次 API/worker 文本解析器源相同但 pyc SHA 不同，门禁及时拒绝；worker 从已验证 API 镜像复制 canonical `document_text.pyc` 后，两端 engine_revision 一致。不得关闭或放宽该门禁。


## 2026-10-29 门诊诊间挂号后的实时补采与业务 404

- 用户明确要求：诊间新挂号所需信息的按需同步目标为10秒内，客户端必须可重新发起，补采不能排在全量ETL后。10秒是就诊信息补采预算，不是大模型分析耗时承诺。
- `/outpatient-qc/analyze/platform` 返回404先看业务原因；空JSON得到422、同路由其他调用200就不能判定路由缺失。当前病例的精确患者/就诊匹配缺失，进一步实证为QC旧快照同就诊键对应旧患者，而非完全无主键行；不能只查精确匹配数量就声称整行不存在。
- 实现采用 `outpatient_qc_visit_identity` 独立队列通道，主/配置消费者明确排除，独立线程低延迟消费。只经配置的外部视图按精确就诊键读取并合并ETL拥有的列，复用映射/字段校验，保留QC应用拥有的字段；不使用全量cycle、全量暂存表或全表ETL advisory lock。新行和身份不一致的旧快照都必须经权威源刷新，再核本次回执患者/就诊和实际持久行；错误请求仍拒绝分析，不能删除身份守卫放行。
- 入口同步总预算8秒，超时/源端未保存返回可重试503且不调用模型；同就诊当前源患者不等于请求患者返回409。排队提交后释放读事务，等待自己的新回执，不拿历史done行充数。客户端保留业务detail，失败清busy，可再次发起，`success=false`不得当作质控通过。
- 验证必须包括全量merge被阻塞时独立队列仍消费、同键旧身份刷新、错患者/错回执拒绝、超时后重试、现场独立队列往返耗时。发布依旧等待批次终态，不中断其他会话的running任务。
- 证据：master `db652017`，`artifacts/outpatient-qc-realtime-20261029/`。199真实旧快照恢复0.072秒、上线独立队列往返0.212秒；HTTP200、重复200、无凭据401、错患者409、源无记录503（0.534秒）。HTTP正控使用无映射合成文书，未调用临床模型，不将其宣称为整次临床质控验收。客户端错误文案源码已提交；本次仅发布服务端与ETL，旧客户端原有按钮即可重新发起。


## 2026-10-29 长期overlay的镜像层数上限

- 多轮overlay后docker build可能在COPY/RUN报max depth exceeded；这是镜像层深度，不是Python递归问题。先看当前镜像RootFS.Layers，失败候选不得切换运行服务。
- 将目标文件合成一次COPY与一次compile/remove RUN，避免逐文件叠层；余量极少时可用当前镜像的Python在独立、只读根目录的编译容器预编译到受保护构建目录，dfile指定真实/app路径，最终一次COPY全部目标.pyc。不能用Mac Python3.9编译给运行Python3.10。
- 对运行.pyc与同一源编译出的代码对象做相等校验，并逐字节核其余模块未变。层数耗尽后的镜像压平须作为独立受控运维处理；不能export已运行过临床业务的容器而将/tmp患者数据或运行时Env秘密烘入镜像。
- 证据：record-prompt-audit-20261029初版逐文件构建失败（未停服务），合并层与目标Python预编译后通过；最终R6仅新增一层、保留791个非目标模块。


## 2026-10-29 DF-5178 完整镜像与 ETL 配套发布

- **视图 owner=postgres 不等于必须找超级用户（用户纠正）**：先核 pg_namespace owner、当前角色和实际依赖。df_waibujk/df_oss 的 schema owner 可在自身 schema 内 DROP VIEW RESTRICT + 重建；不要仅凭对象 owner 就阻断。按 schema 分事务，先用临时探针视图的 pg_get_viewdef 比较规范定义，已相同的视图不动；拒绝外部依赖，不用 CASCADE，保存/恢复 ACL、列注释和视图选项。对象 owner 转为对应 schema 账号需记入发布记录。源表权限不足则由该表既有 owner 精准授权视图实际依赖的 SELECT 列，不给整库/整 schema 权限；本轮仅两张门诊表的9列。WHERE false 元数据探针不能证明真实有行查询的底层权限，必须跑真实的单次补采和文件对象回读。
- **本轮原状态不同步**：178 为 legacy_tables_v1、ETL_HOSPITAL_ID 缺失，API 未加载 ETL 已有的运行密钥；发布覆盖配置须显式写 external_views_v2、从 API 实际运行医院身份派生 ETL_HOSPITAL_ID，并给 API/ETL 加载本部署同一个既有 ETL_RUNTIME_CONFIG_KEY。不能复制199的医院或密钥。新增 batch worker 也要纳入持久 Compose override；仅改运行容器会在下次 up 时回退。主包仍仅3镜像，ETL/worker独立 companion 包，各自校验和和 docker load 回读。
- **动态 IPAM 与部分回滚**：178 qc-ai_backend 不接受指定 IPv4Address，保留别名并动态分配地址，随后重建/重启 nginx 解析新上游。回滚记录要在 stop/rename 后、create 前登记，create 失败也必须恢复旧容器。Docker stop/start 返回304是幂等成功，不是发布失败。
- **构建与文件权限**：宿主 python3 可能是断链，使用已核验 Python 镜像作为一次性运维解释器。Docker build context 必须先设严格白名单，不能把同目录的 DB dump、Env 快照和连接文件送入上下文。从不可变镜像导出完整程序、核对 Python minor/依赖；若从运行代码目录转移，必须用不可变基准的全树摘要证明一致。root/umask077 预编译会留下0600 pyc，健康检查未必触发对应懒加载模块；程序目录需 a+rX，并用默认运行UID逐文件验证可读——2026-11-05 VTE r16 二次实证：本地源文件本身 0600 同样致命（COPY 进镜像后 USER app 读不到，启动 PermissionError 直接退出、脏树构建还会让日志看不出来——修复=源文件改 644 + Dockerfile 加 `chmod -R a+rX /app/app /app/config` 兜底）。本轮798个文件可读，676个非缓存程序文件摘要与不可变基准相同，API/worker engineRevision 相同。
- **验证边界**：做 schema-only 隔离迁移重复执行，不装临床数据；保留原有较宽字段，不照另一环境缩窄。源视图、目标表和程序分开验证；真实单次身份补采需核自身回执、源字段和QC历史，不只查服务健康。本轮30/30 ETL合同、42外部视图、6严格透传视图通过，实际补采<1秒，MinIO XML真实回读通过；没有跑全量临床重导，没有HIS文书/评分写入。
- **证据**：master 8dbcb670 补齐缺失的3个来源身份列迁移；主程序48993740，DF-5178发布2026.10.29.2，`artifacts/df5178-latest-release-20261029/`。数据库备份/容器配置/连接文件留在178 root-only目录，回传只选择无秘密的核验记录；不能打包整个发布目录。


## 院内技能共享范围、后台删除与旧客户端防复活

个人/科室（可关联病区）/全院模式、逻辑身份策略、删除 tombstone 与 bootstrap 清缓存、SQLite 漏测 PostgreSQL 时间绑定，以及本次受控镜像整理与保留 Web 增量重定向，见 [技能范围与删除验收](references/assistant-skill-governance.md)。


## 管理员已登录但发布页报凭据无效（2026-10-30）

- 先比较两端实际 settings 的 JWT secret（只输出相等布尔值）、issuer、audience、algorithm；不能只看 Docker Config.Env，entrypoint/load-secrets.sh 会派生 PID1 配置。DF-5178 实证：登录服务 audience 为 BOOTSTRAP，控制面为 DF-5178，签名相同仍会401。
- 保留各服务医院业务身份，显式对齐同一部署的登录 JWT 合同；不改 HOSPITAL_CODE 迁就令牌，不开启 legacy 或跳过 audience 校验。若 load-secrets.sh 无条件从 JWT_AUDIENCE 写 PLATFORM_JWT_AUDIENCE，应在加载前配置 JWT_AUDIENCE，仅设后者可能被覆盖。
- 配置修复同步当前 Compose 实际入口和挂载启动脚本并备份，仅重启涉及服务。compose-current.json 可能只是发布回执（services 是列表），不能当 Compose 文件；读取 compose-current.sh 确定实际 -f 文件，config --quiet 校验。
- 使用现有启用管理员和运行签发器的短令牌，经实际 Nginx 验证 MCP/Windows/macOS 读取200，无凭据和错误令牌401；启动暂时502须等服务完成启动后复核。证据：qc-ai artifacts/platform-admin-auth-20261030/REPORT.md。


## Web 启动 hook 排序与 Compose 历史容器（2026-10-30）

- 保存 runtime-config 的新 hook 必须晚于当前镜像内所有旧恢复 hook；先列 /docker-entrypoint.d 并按真实执行排序验证。99-z 早于99-zz，不能仅凭“99”认定最后运行。候选配置摘要不一致先拒绝切换，不能把重写后的配置作为新基线。
- 不用 docker-compose up 替代保留容器的专用切换器：同 compose 项目/服务标签的已停止 rollback/failed 容器可能被 Compose 自动合并清理，即使未传 remove-orphans。DF-5178 本次首次 up 移除6个历史停止Web容器（镜像/卷保留）；报告必须如实记录。后续按参数化 switch_containers 保留原容器，不因小改动跳过。证据 qc-ai artifacts/remove-platform-config-menu-20261030/REPORT.md。

## 2026-11-05 VTE 三服务发布：ETL overlay 边界与 switch_containers 硬校验

- **ETL 镜像候选必须 FROM 现网运行镜像 digest、只 overlay 本次改动文件**（本次仅 `mappings.py`/`scoped_requests.py`）：整包覆盖 src 会换掉现网 CLI/入口导致容器退出——vte-d3d2dee7 候选 r1–r3 因此连续失败自动回滚，r4 收敛后成功。`qc199-pg-etl` 是独立容器，入口 `medqc-etl --env-file /app/.env worker`；ETL 改动按文件级 overlay，不动现网 CLI。
- **switch_containers 四项硬校验（2026-11-05 实跑口径）**：① `sourceCommit` 必须真实 40 位 commit；② 上游/依赖地址变更必须置 `restartWebForDns`，否则 load_plan 拒绝（nginx 缓存上游 IP 坑的门禁化）；③ batchGate 四字段齐全才放行（活跃批次为 0）；④ preflight `planDigest` 与执行时 plan 绑定，防计划被中途替换。切换计划快照在 `tmp/release-plan/`。

## 2026-11-05 VTE 数据缺口溯源：ETL 双落点、空源 no-op 与 compose pin 滞后

- **medqc-etl overlay 必须双落点（r11 根因二实跑）**：ETL 容器实际 import 的是 `site-packages/medqc_etl`；overlay Dockerfile 只把新代码 COPY 到 `/app/src` 再 compileall，源码 35 个任务、运行仍 30——新 5 条 VTE TaskSpec 从未注册且**不报错**（症状=新任务静默不跑、audit 计数偏少）。文件级补丁要 `cp` 到 `/app/src` 与 `site-packages/medqc_etl` 两处（r11 镜像 `746b25d4` 起）。核验口径：`docker exec qc199-pg-etl python -c "from medqc_etl.mappings import TASKS; print(len(TASKS))"` 与源码对数。
- **空源快照放行口径（r12，ae742506）**：上线中新域五表恒 0 行触发 `refusing to merge … empty source snapshot`，把**整轮 cycle 置 failed、后续任务全部不跑**——一个空表中断整轮。定稿语义：仅当目标表已有数据才拒绝空快照（防把目标写空）；目标也为空＝首次铺数据，按 no-op 放行。通过态：整轮 `status=ok`、audit 35/35、新域任务 0 行 no-op。
- **"已执行成功"要回查实库（同日根因三）**：迁移日志声称 152 视图已建、19:2x 实查 `df_waibujk` 无 `medqc_vte_*_view`、16 张 `df_zhushuju.vte_*` 也没授 `df_waibujk` SELECT，还缺 6 张 `medqc_dict_*_view`（用 `medqc-etl/migrations/20261028_catalog_dictionary.source.postgres.sql` 重建）。视图/授权以 `information_schema` 与 `SELECT count(*)` 回查为准；`ALTER DEFAULT PRIVILEGES` 只覆盖该角色建的表，跨角色建的表必须显式 GRANT。
- **compose pin 滞后＝隐性回滚（19:0x 遗留）**：`/opt/yiai/image-release/docker-compose.yaml` 仍 pin `anchor-qc-a91fb09-qc199-r2`（在 r5–r12 迭代之前的镜像）；按该 compose `up` 会整栈退回旧镜像。多轮 overlay 迭代期间勿半分批改 pin；要更新必须 API/Web/worker/platform/ETL 一轮对齐后再改，不要半分批更新。

## 2026-11-06 并行发布流会清工作区未跟踪文件与容器 /tmp

- recordgen 一类并行发布流重建 qc-server 容器时会清容器 `/tmp` **并清理 git 工作区未跟踪文件**（本次实测两轮：刚落盘的脚本/Excel/数据集被删两次，本地 `.py` 还被还原成旧版一次，第一版增量镜像因此编进旧 .py——靠自检断言拦下）。结论：共享工作区上「未提交的文件随时可能消失」，不是假设而是会反复发生。
- 对策：①产物（脚本/Excel/数据集）一落盘就 `git add <明确文件> && commit && push`，不留未跟踪状态（本次 Excel 交付物被删后靠会话记录 + 容器 `/tmp` 幸存的取证 JSON 重建再入库 `387265f0`）；②发布镜像的源码一律 `git show HEAD:<path>` 取，不从工作区读；③发布后回读特征值（如新常量 `MATERIAL_MAX_CHARS`）验证内容，保留回滚容器；④产物被删先找 `tmp/`、容器 `/tmp` 的幸存取证再恢复，不要凭旧结论重述。

## 2026-11-07 VTE r23 overlay 自检：非 root 用户与可写日志目录

- **镜像产物自检必须以默认运行用户跑（`--user 10001:10001`）**：root 跑自检会掩盖权限问题（sourceless .pyc 非 root 是否可读、是否本次新代码都验不出来）；r23 自检 check_r23.py 即以非 root 跑「pyc 可读即新代码＋契约静态断言＋回归测试」三件。
- **非 root 自检容器要挂可写日志目录**：`import app.api.v1` 会触发 logging dictConfig 写 `/app/logs`，自检容器原样跑以 PermissionError 失败（commit 8f89afc1 补的就是它）——是日志目录权限问题，**与 .pyc 权限无关，别误判成镜像问题**；`mkdir selftest-logs && chmod 777` 后挂 `-v <dir>:/app/logs:rw` 即过。
- **Dockerfile 构建期自检跑 `python /tmp/xxx.py` 必须带 `PYTHONPATH=/app`**：`sys.path[0]=/tmp` 找不到 `app` 包。
- **web 前端增量 overlay（r23 配方）**：本地 `npm run build` 产物**排除 runtime-config.js**（由容器 entrypoint 按 env 生成，背景见 2026-10-26 前端运行配置节）；Dockerfile 只 `rm -rf assets` 后 COPY web-dist（html 根不动，与白名单清理口径一致），构建期 `grep -rl <新功能特征串> assets`（如 `publish_warnings`）作产物生效断言；web 切换同用 `docker inspect Config.Env` 导出 env-file 流转＋rename 回滚点。
- 真实入口冒烟姿势（同一事件循环 ASGI）见 **qc-ai-vte-rules**。

## 2026-11-07 外部就诊刷新走专用车道（c9bf4070）

- `etl_sync_request` 消费车道至此四条互斥（`external_only`/`exclude_external` 同时为 true 即 ValueError）：主（全量 merge）、`configuration_only`（`qc_rule_configuration`）、`identity_only`（`outpatient_qc_visit_identity`）、`external_only`（HIS 外部视图就诊刷新）。
- **外部就诊刷新（`qri_external_*` 任务）绝不排在 full merge 后面、绝不与全量共享表级 advisory lock**——混回主车道时，长全量跑起来外部就诊刷新会被压在后面迟迟不动；正确姿势是 `process_sync_requests(..., external_only=True)` 走专用线程（`medqc_etl/cli.py` 的 `_run_external_visit_requests`），scoped loader 对每个 upsert 用目标库事务保护，失败退避状态 `external_visit_refresh_recovering`。
- 新增 HIS 外部视图刷新类任务必须先在 `medqc-etl/src/medqc_etl/scoped_requests.py` 的 `EXTERNAL_VISIT_TASKS` 登记队列任务名映射（`qri_external_outpatient_patient_visit→outpatient_patient_visit`、`qri_external_inpatient_info_patient→inpatient_info_patient`）；worker 对不认识的任务名**在建源连接之前就显式拒绝**（queue transport 显式原则，不是悄悄忽略）。
- 排障：外部就诊刷新请求一直 pending → 直接看 ETL 日志外部车道输出与 `external_visit_refresh_recovering`，不在主 merge 车道里等。

## 2026-11-15 单次就诊补采 5s→0.7s：瓶颈在关联键发现，并行必须共享导出快照

**场景**：HIS 触发一次 VTE 评估，qc-server 要实时刷新该就诊的 ETL 快照（`qri_external_*` 车道），请求→done 回执约 5 秒，用户要求压到 1 秒内。

- **先拆再优化**：完整同步 5.0–5.5s，其中外部视图读取+写入 ETL 表约 1.9s；**逐类查询该患者关联主键（19 类 family 串行）约 3.87s**；锁视图/来源清单/身份确认约 0.1s；队列等待与轮询 0.1–0.5s。单张表写入均 <250ms——**不要先去优化写入或加索引**。
- **正确做法**：`_load_visit_dependents` 改为每个 family 一条车道（`ThreadPoolExecutor`），每个 worker 自开只读源连接，并把协调者 `SELECT pg_export_snapshot()` 导出的快照以 `SET TRANSACTION SNAPSHOT <id>` 作为 BEGIN 后第一条命令导入（事务须 REPEATABLE READ/SERIALIZABLE），保证跨表读到同一时点；发现连接在 discovery 结束后即关闭；manifest 等全部 family 成功后再按声明顺序组装，任一失败抛第一个错，不产出半份清单。父表装载与源目录观测也各用独立连接并行。
- **快照语义坑**：`SET TRANSACTION SNAPSHOT` 只能导入**别的**事务导出的快照；导出方自己的连接不要再导入（它本来就在该快照里）；导出事务必须全程保持打开，否则导入失败。
- **视图谓词下推坑（签名视图）**：`medqc_medical_record_sign_view` 先对全院约 1.5 万份文书做 `xpath` 展开再产出签名行，外层 `JOIN` 父表过滤**下推不进去**（单个就诊约 2.8–3.0s）；`IN (SELECT ...)` 也不下推。正确做法是先查该就诊的文书主键（约 16 条），再用 `medical_record_id = ANY(%s)` 过滤，实测 4–8ms，键集合语义不变（保留 `MAX_VISIT_ROWS` 上限、过滤 NULL）。
- **耗时阶梯（152 实测）**：串行 5.0–5.5s → 8 车道 3.63s → 修签名视图下推 1.07–1.37s → 16 车道 1.12–1.17s → 20 车道+父表/观测并行 0.94–1.06s → 补采队列轮询 250ms→50ms（隐藏固定延迟）**0.63–0.80s（6 次）**。
- **边界**：这是 ETL 补采侧耗时；qc-server 状态轮询节奏另算（真实评估按 1s 轮询，用户感知还要加一截，本轮未验）。本次以**热补丁 pyc** 进 152 `qc152-pg-etl`（容器是 pyc-only 分发，源码/测试未提交；重建镜像会退回旧逻辑），回滚 pyc 留在 1.54 `/tmp`。

## 2026-11-15 跨环境搬运规则 catalog：三处必改

- 场景：把 199（3199）的 `medqc.his_qc_etl_rule_catalog` 复制给另一医院（152/8001），用户口径「两边 HIS 配置相同，只差患者数据」。
- 必改三项：① `hospitalId` 改成目标医院 id；② 顶层 `integration` 键为 JSON null 时**删掉该键**——`qri_guard_catalog_activation` 对 `catalog ? 'integration'` 的 null 值判 `QRI_MANAGED_ENVELOPE_INVALID`；③ `revision` 按内容重算 `content_digest(catalog)`，否则 publication `_catalog` 摘要校验失败。执行后全量核对源/目标逐项一致。
- 桌面包不要照搬：199 的 win feed 503 / mac 404（节点容器 `/app/uploads` 为空），且包内写死 `http://192.168.1.54:3199`，装到别的医院会连回 199；必须重新出目标环境包。

## 2026-11-15 152(8001)↔199(3199) 质控配置对齐与「指标数据集↔系统医嘱」关联去重

**场景**：用户口径「199 与 152 的 HIS 配置相同，只差患者数据」——但两栈库数据差得很远，要按 199 把 152（`qc152-pg` 栈，:8001）补齐；补齐后又发现「指标数据集」页每行挂着 1800+ 个重复标签。**两栈跑的是同一套镜像（Image ID 相同），差异全在库数据**——对照两栈先比镜像 tag/Image ID，再比数据，别先怀疑版本不一致。

**对齐口径（可复用）**：

- **只补差异、不动已一致**：逐表导出 JSON 逐行比对，IDENTICAL 才算补齐；两边本来就一致的表（`indicator_rule_map`、`indicator_order_map` 等）不要重导。
- **角色类走该环境自身 API 写，不要直插表**：`PUT /api/v1/qc-config/stages/{id}/roles`、`/api/v1/qc-config/appeal-approver-roles`（接口提交会自动 `invalidate_cache()`，无需重启容器；容器内 mint admin JWT 调）。
- **参考数据用「源环境导出 → 原 id 导入 → 幂等」**：`on conflict do nothing` + `setval` 修序列；**依赖集必须一起带**（例：`indicator_dataset` 3 条是 `indicator_catalog_27` 里 MER-ME-01 按 `dataset_code` 反查医嘱口径的前提，缺了就整不出医嘱口径）。
- **患者级运行数据永不复制**（`indicator27_*_patient_*`）；`qc_batch_*`/`qc_problem_*`/评分类表是各环境运行痕迹，不是配置，别当「缺失」补。
- **验收＝两侧同时比对**：接口实调（两边 `/api/v1/qc-indicators/indicators` 同返 35 条、`/api/v1/indicator-datasets/` 同 3 条）+ 页面实测（行数/标签数/行高两侧一致）。

**关联表膨胀的根因与三层修法（`indicator_dataset_system_order_link`）**：

- 根因：ETL 每轮 `sync_system_orders` 往 link 表追加同一 `(dataset_id, system_order_id)`，两栈各涨到 3048/3083 行，「指标数据集」页行高被撑到 43915/44419 px。**只删数据会复发**，必须三层同时修：
  1. **DB 唯一索引** `uq_indicator_dataset_system_order_link ON (dataset_id, system_order_id)` —— DDL 用 postgres 超管在 db 容器内执行（应用账号在 medqc schema 无 CREATE 权）；**该 link 表现网没有任何 FK 约束**（模型里写的 `ondelete=CASCADE` 没落到库里），删数据集不会级联。
  2. **服务层去重**：qc-server 创建/更新按系统医嘱去重（重复 id、重复 order_code、与 `system_orders` 重叠都只留一条），`delete_dataset` 显式先删关联防孤儿行，模型补 `UniqueConstraint`。
  3. **ETL 幂等插入**：普通关联先查存在再插；合并重复系统医嘱的 `INSERT..SELECT` 加 `NOT EXISTS`；`ON CONFLICT` 只作兜底。
- 验证口径：手动跑 `sync_system_orders` 返回 `links: 0`（修复前每轮 +5）；`dup_groups=0`、`orphans=0`、唯一索引在；页面行高回到 116/92/85 px。
- ETL 镜像用 overlay 编译 pyc（与既有 ETL overlay 做法一致）；**重建 ETL 容器时不要带 `--ip`**（该网络是自动分配子网，不支持静态 IP，Docker 重分配后 IP 会变）。
- 待办（跨会话）：qc-ai 侧改动仍在工作区未提交，工作区混有无关在途改动，提交时只挑 5 个文件（2 源 + 2 测试 + 模型）。

**别自建对照页**：要看 152/199 的「规则目录校验/院区 ID」差异，直接看设置页的「医院授权」（`/hospital-license`）或接口数据，**不要另发静态页**——用户已明确否决自建对照页（全文见 `~/.agents/memory/MEMORY.md` 2026-11-15 五审条，项目记忆 `qc-attribution-page-publish`）。附带环境坑：qc-web 是 SPA（nginx `try_files ... /index.html`），**删掉的路径仍返 HTTP 200**，判断「页面还在不在」必须看响应体内容，不能看状态码。

## 2026-11-07 批量质控连环四根因：遗留 timer / 泛化终态码 / 表合同漂移 / transport 回退（1ddb7071、ada57c60）

背景：上一节 c9bf4070 发布后用户报告「批量质控现在都是失败的，HIS 调用质控也要成功」，层层剥出四个根因（两个代码已修，**遗留 timer 只归因未处置**）：

- **1.54 宿主遗留 systemd ETL timer 族（发布门禁盲区）**：`/etc/systemd/system` 里 `medqc-etl.timer`（每 15 分钟 cycle，`run_cycle.sh`）、`medqc-etl-requests.timer`（每分钟 drain）、`medqc-etl@.timer` 多实例（instances conf 于 `/etc/medqc-etl/instances/`）＋各历史 oneclick 栈的 `qc-ai-qc-oneclick-{isolated,rc2-isolated,rc3-external-ai-isolated,v8-exact-etl-isolated}-etl[-requests].service`，持续用**旧镜像**（`medqc-etl:current`、`pg-oneclick-20260827-rc1/rc2`）`docker run --rm --network host … cycle` 独立跑全量 merge，**写的都是同一个 199 PG**。与 qc199 常驻 worker 并发的签名：同时冒出 4 个 `medqc-etl-cycle-*`（启动整分对齐，挂载路径分别指向 `/opt/yiai/medqc-etl/current` 与 `runtime-*-isolated` 历史栈），常驻 worker 报 `duplicate key value violates uq_etl_inpatient_fee_source_id`。发布门禁/批次门禁只看 compose 容器与批次，**看不见这些宿主 timer**。归因入口：`docker ps -a --filter name=medqc-etl-cycle-` 按挂载路径认主＋`systemctl list-timers --all`（zsh 三层引号套 ssh 的 grep 必碎，远程列表按惯例脚本落盘跑）。本轮**不杀未知全量作业、等自然结束**； 是否下线 timer 须用户拍板，拍板前它们只作并发源头归因。
- **批量 worker 终态码是泛化码**：`BATCH_PERMISSION_OR_LICENSE_CHANGED` ≠权限真变了——实查 license=`ENABLED`+`enable_mr_qc=1`、管理员/冻结科室匹配；真实阻塞是被吞的具体 `HTTPException`。正确姿势：用批量 worker 同一套 ETL/HIS 读取代码，对失败患者/就诊做**只读 prepare 阶段诊断**直接拿真实原因；且 `blocked` 是终态，等重试不会变好。
- **VTE 表合同两侧默认漂移（1ddb7071 已修；VTE 视角另见 qc-ai-vte-rules）**：ETL worker 默认 `ETL_VTE_ENABLED=false` manifest 只 15 张表，qc-server `table_contract()` 当时默认 true 要求 20 张——补采行已 `done` 但 `prepare_encounter` 以缺 5 张 VTE 表判完整性回执无效，批量与 HIS 全在评分前失败、**ETL 侧零报错**。定稿口径：未设/默认 `ETL_VTE_ENABLED`=15 表轻合同，显式 true 才启用 20 表 VTE 合同；medqc_etl manifest 与 qc-server `his_qc_etl_source.table_contract()/KEY_COLUMNS/VTE_TABLES` 是同一合同两侧——加表必须同时改、默认值必须对齐。回执校验失败只体现在 qc-server 侧，勿到 ETL 日志大海捞针。
- **评估层 transport 错误回退 legacy（ada57c60 已修）**：`_uses_external_etl_source` 只认 catalog 的 `integrationRelease.sourceScope`；本院 managed catalog 不内嵌该对象时曾**回退 legacy_tables_v1**，把 `inpatient_info_patient` 补采排进 legacy 队列压在全量之后 120 秒超时（终点都是 `BATCH_TRANSIENT_TIMEOUT`）。定稿：无显式 release scope 时以已验证的 `his_qc.rule_integration.source_binding`（`his_qc_etl_configuration.uses_etl_source`）决定外部通道；显式 release scope 仍权威。**与上节车道互补：车道只修 ETL 消费侧，qc-server 评估层还有自己的 transport 选择点，两处都要对、只修一处不够**。
- **stale advisory-lock backend 单杀流程（环境残留实证）**：请求持续 pending 且新容器健康 ≠ 没有旧锁。查 PG 可见 2026-11-05 20:37 起的 ETL backend（事务 1d18h，client 192.168.80.11）仍持 scoped advisory lock，全量/补采写入全被串行卡死。先核 `backend_start/xact_start/client_addr/application_name` 与当前容器身份，确认非现行容器再单杀 `pg_terminate_backend(<pid>)`（不终止 QC 批次连接）；杀后无 lock 残留、队列立即收敛。
- **验收节奏**：回归先本地（79/102 passed）；frozenset 常量同源异编译漂 engine_revision（按 2026-10-29 编译一致性节 canonical pyc 配方），API+worker **成对**切换；批量 attempt3 `job=completed/item=succeeded` 才算现场闭环。
- **留尾（2026-11-07 时点）**：HIS 真实外层链路已通、无 ETL 队列错误，但模型返回 200 却提交不全 153 项结构化 tool calls，系统正确保留 unknown（状态 `partial`）——属模型服务结构化输出能力/配置，需换模型或调模型服务后才能到 HIS 完整 `succeeded`，代码侧不再硬修。

## 2026-11-07 HIS 状态轮询 409「材料不完整」：新回执漏传结果校验（ee80dcc1）

- **场景**：四根因修复且批量已闭环后，用户截图反馈 HIS 页 AI 质控一直停在「后台处理中」，状态轮询末次返回 409；此时批量终态、ETL 队列、license 全干净——属第三层取用链自己的问题，别回头再查 ETL。
- **诊断口径：抓真实业务码，不停在泛化文案**。页面/BFF 只报「ETL 节点未完成核验」类提示；在同一 API 进程内按真实链路 `POST /his-suggest/tasks/start/etl/direct → 轮询 GET status/etl/direct` 复现，才抓出固定业务码 **`HIS_QC_ETL_MATERIAL_INCOMPLETE` (409)**。
- **根因**：外部 ETL 评估本轮刚拿到的 fresh 回执没有透传给同一轮的 `require_current_etl_result`；校验回查 `etl_sync_request` 旧行，而该行已被队列按 (task,source_key,status) 合并删除 → 有效结果被判「材料不完整」。这是同缺陷族**第三次复发**（7a418b51 入口内嵌回执、4bf7aa5 出口体内副本之后，新增取用分支又漏接）——收敛规律（同日续修修正）：**凡新增取用 ETL 结果的合同分支，必须显式区分 complete frozen receipt / partial sections / fresh receipt；禁止回查队列表旧行，也禁止把 partial sections 当 complete manifest。完整冻结回执可直接校验当前 ETL 落地行以保持快速；只有回执不完整或复用入口 freshness 校验才 fresh refresh，不能每个终态轮询强制对象回读**。
- **修复与发布**：`his_qc_etl_execution.py` 把 fresh receipt 透传进结果校验，102 个定向测试通过；`ee80dcc1` 推送后按 2026-10-29 编译一致性配方 API+worker 成对 overlay（只覆盖回执校验模块）再切换。
- **验收**：真实 HTTP 探针启动 200、状态轮询连续 28 次全 200、409 次数=0；执行记录正常收口，页面拿到结果不再停留（模型侧仍 `partial` 属上节留尾，质控执行器把未完成内涵项保留为 unknown，不冒充完整成功）。
- **探针方法学**：复现 HIS 评估必须走外层 `ExecutionRecords.execute → resolve_scope`（从 DB 装载模型配置）；直调 `evaluate_his_etl_task` 会绕过模型配置绑定，其产生的 transport 错误日志是探针自伤、不是真故障，勿据此排障。
- **同日续修：复用终态 409「本次就诊补采完整性回执缺失或身份不匹配」（7824c398 → c3e0e6ad → 9ef30c72）**：ee80dcc1 后用户仍见 409；真实 detail 已不是 `HIS_QC_ETL_MATERIAL_INCOMPLETE`，而是 `validate_manifest` 身份/完整性拒绝。根因：`freeze_result` 的 envelope `etlReceipt` 只保存 sourceObservation/reviewedSourceFacts/documentProcessing/selectionObservation sections；`reuse_result` 返回该 partial receipt，`_reused_response` 又用它覆盖 result body 原本完整的 `executionStats.precomputedEtlReceipt`；status 端把 partial 当 current complete manifest 使用。修复：`reuse_result` 优先保留 body 内 complete receipt；status 对完整 embedded receipt 先 `validate_manifest` 再读当前 ETL rows（快速路径），不完整才按 verified transport fresh refresh，并把 `ValueError`/`TimeoutError` 映射为 409 而非 500。**错误做法**：每个终态轮询强制 `refresh_visit`，实测约 20s/次，违背批量后 HIS 快速取用；**正确做法**：完整冻结回执校验当前落地行，partial sections 只作旧证据比对或触发兜底刷新。验收：3199 API image `c6c68d1c9796`，探针等待阶段全 200、终态重复 5 次全 200（约 2s/次）、`modelCalls=0`、复用 batch run `8f68c932…`，115 项定向测试通过。`llm_qc.py` endpoint 与 `his_qc_precomputed_results.py` 均不在 `engine_revision()` 集合，引擎摘要不变，API-only overlay、worker 保留。HIS BFF 侧对节点终态原始响应仍有独立 1MiB 上限，出现“原质控任务返回格式无效”时见 [dfhis-qc-rule-source-integrity](../dfhis-domain-bingli-bingan/references/dfhis-qc-rule-source-integrity.md) 的 2026-11-07 节。
- **2026-11-08「合同无效」/ 等半天没结果（qc-server 已跑完但整单被拒）**：BFF validateAssessments 全有或全无，11 条首页字段行无可锚定 HIS 文书拖垮整份结果；验收规则、服务端自验配方（bad=[] 才可让用户点击）与首页扣分暂停取舍见 [qc-ai-evidence-fidelity](../qc-ai-evidence-fidelity/SKILL.md)「2026-11-08 HIS AI 质控合同无效」节，勿再让用户反复点击验证。

## 2026-11-06 库尔勒现场（172.21.43.0/24）ARM64 离线包交付通道

现场生产不在 1.54，交付走一台外网可达的 Windows 跳板：

- **通道**：`ssh -p 2288 Administrator@119.3.123.58`（端口以用户当时提供的截图为准，曾从旧记录端口纠正为 2288；SSH 卡壳时的备用入口是 RDP `119.3.123.58:7470`）。该跳板机镜像存放目录按现场约定定位（例如 `<jump-host-image-dir>/HIS智能体镜像-arm64`），旧包 `release-20261016-bd5379ba-kuerle`（linux/arm64，`images/his-agent-arm64.tar.gz`，旧包只重建过 qc-server 和 Web）。目标现场主机 **172.21.43.50**（arm64，另有 MinIO 主机 172.21.43.71:9000、账号 admin）。
- **包构建口径**：现场"最新包"不能在旧基线上增补——旧包基线 bd5379ba（10-16）之后 ETL/平台/初始化器/Web 都有实质变更，须按当前 master 重建**完整运行包**（app 四镜像；数据库/Redis 基础镜像可复用已验证的 ARM64 版）。包命名 `kuerle-arm64-<日期>-<gitsha>`（本轮 `20261106-11f8b3e3`）；验收 = 七镜像均 `aarch64` + `docker load` 回读 + gzip/SHA256。**坑：arm64 Web 构建首次被 npm 私有源鉴权拦截**，原因是构建命令没带仓库现有 npm 配置——复用本机已配置的只读 npm secret、不写进镜像/包。
- **网络断点（截至 2026-11-06）**：从 119.3.123.58 探测 172.21.43.50 的 22/2288/10081/80/8000 全超时，从 192.168.1.54 探测同样超时——**不是账号/密码问题，是跳板机没有到 172.21.43.0/24 的路由/VPN**。现场升级（换镜像、MinIO 配置、一键初始化核对）须先打通路由或提供中转机，打通前别再反复试 SSH。
- **Windows OpenSSH 传包陷阱**：`scp` 面对 Windows 目标路径会直接卡死（OpenSSH Windows 端对 `C:\` 风格路径不兼容）；改用 sftp 时**路径必须写成 `/C:/…` 或 `/D:/…` 形式**——写 `C:\` 兼容层路径小文件看似成功、长文件实测不落盘（617MB 包在 ~434MB 停滞）。大包分片上传先落 Windows，回读核对 SHA 再继续。

## 2026-11-06 库尔勒门诊/住院质控闭环与实现坑（现场已恢复）

Windows 跳板到 `172.21.43.50` 的 SSH 已恢复，不再沿用上面的暂时断点。后续库尔勒专项发布、线上切换、父子类型/模型生命周期排障、来源配置修复和技能触发入口统一见 [qc-ai-kuerle-release](../qc-ai-kuerle-release/SKILL.md)；实际运行基线见该技能的 `references/baseline.md`，本节不再重复维护实现细节。

## 2026-11-10 长时批次观察/preflight 经双跳 SSH：远端自足观察器配方

场景：VTE ETL 发布前等批次终态＋保护集合指纹稳定，观察要跑几十分钟（35s×46 次采样），全程经 1.10→1.54 双跳 SSH。以下为 2026-11-09/10 总控会话验收工位2 交付的实证配方：

- **观察判定必须远端自足全 Python，禁 shell 拼接判定（v1/v2b 两连败实证）**：第一版 env 指纹脚本误判、第二版 shell 布尔字符串转换被判无效——探针自身不可靠时，其输出既不能当"稳定"也不能当"漂移"，只能整版废弃重写（v1/v2b 均标记 invalid，未当真实漂移）。正确配方（v3）：观察器做成远端常驻全 Python 单文件（脚本落盘跑，与既有惯例一致），**同一函数**生成并比对 canonical 保护集合指纹（本轮 91 容器：API/worker 33 项＋rollback 40 项；daemon 与 qc199-pg-etl 目标身份匹配）；稳定通过＝**连续 3 次批次 0/0**（zero_streak 计数），任何指纹漂移立即停止，不等到采样结束。
- **本地 SSH 空闲断链 ≠ 远端停了**：本地会话掉线后远端观察器会继续跑；回收时按进程身份只 TERM 观察器 PID（绝不碰 batch/业务进程），并确认无残留。长时远端循环要带 SSH keepalive（preflight 三样本复跑实证），否则跑到一半断链整轮白跑。
- **观察结论的交接证据留在远端**：`baseline-change-report.json`、`batch-watch.log`、各版指纹 JSON（如 `retry-v2b-protected-fingerprint.json`），本地验收读文件不认口头。
- **门禁实例（不改变既有口径）**：46 次采样保护指纹始终 match、batchGate 始终 `qc_batch_job` 活跃 1/`qc_batch_item` running 1、zero_streak=0 → 发布严格停在候选前（无候选镜像、无双落点预检、无 switch-plan/journal/result、无 ETL 切换/rollback，生产 8001/3002 未触碰）。这是 2026-10-24 批次终态放行门禁的实例，接手时先重查批次现态再决定等待或重试。
- **漂移/等待后恢复发布的第一步是重建基线，不是沿用旧快照（2026-11-09 工位2 两度中止实证）**：等批次清零的长窗口内，保护集合（`qc199-pg-qc-server`/`qc199-pg-qc-batch-worker`）被其他发布改动了两次；每次漂移即中止后，恢复流程＝先补可审计 drift 记录（`baseline-change-report.json` 写明"候选未构建、未切换"）→ 用同一哈希实现重建完整保护集合指纹 → 再进 3×35s 观察窗口；**禁止拿进入等待前的旧快照继续做放行判定**。等待窗口越长越要把"重建基线"当默认动作而非例外。
- **199 etl 容器 env 契约三键缺一即 fail-closed（2026-11-09 实测）**：199 现网 `qc199-pg-etl` 挂载 env 只设了 `ETL_VTE_ENABLED=true`，缺 `REQUIRED_VTE_TABLES`（VTE 五表逗号串）与 `ETL_VTE_KEY_MODE=source_id`，preflight 判 `ENV_CONTRACT_MISSING`；模板 `medqc-etl/deploy/env.production.example` 已补齐，切换前以容器实际 env 为准核对，与「11-07 VTE 表合同两侧默认漂移」同族。`ETL_VTE_KEY_MODE` 在 `vte_source_manifest.py`/manifest contract 无字面属分层设计（config 读取后带 `source_id` fallback，manifest 层读 task.key_mode 不读 env）——核对只认 env 赋值与消费链，不因 py/contract 两处无键名字面就判漂移（W16-2 词表矩阵）。

## 2026-11-10 VTE producer 回执断言：合成自测 ≠ 真实回执

**错误做法**：把 `--self-test` 16 例通过当成真实 producer 回执或五表采样闭环；或在对真实回执断言前跳过 G-B1 前置。

- 工具：`artifacts/vte-dev-plan-20261109/release-qc199-etl-4264bcd/assert_producer_receipt.py`（同目录 README 含 16 例正反演练）。**纯只读**：不连 PostgreSQL/Docker/任何真实环境，只断言回执 JSON 文件或 stdin；合同 `etl-vte-source-manifest.v1`→`release-producer-receipt.v1`，exit 0=通过、2=断言失败（`failureCodes` 非空）、3=输入不可读/非 JSON。
- 断言项全部 fail-closed：`etl_vte_enabled=true`；`status=ready`＋`complete=true`＋顶层 `blocking_reasons` 空；`request_id`/`hospital_id` 非空；`observed_at` 带时区 RFC3339；顶层 `source_digest` 64-hex；`required_tables` 恰为五表；逐表 `complete=true`＋`blocking_reasons` 空＋表级 64-hex digest＋整数 `source_rows`；`source_watermark` 仅当五表 `source_rows` 全 0 时允许 null。
- **边界**：`--self-test` 通过只证明断言器本身，不是真实 producer 回执；真实断言前置 G-B1（批次门禁连续 0/0、保护容器零漂移、稳定基线 merge ok＋`audit_ready=35/35`、env 补 `REQUIRED_VTE_TABLES`/`ETL_VTE_KEY_MODE`、源 commit 固定 `4264bcd6`）。合成/造数/自测通过不得在台账写「五表采样已闭环」。
- 回执形态与 visit 刷新桥（外层 `requestId` vs 内层 `vteSourceManifest.request_id`）见 **qc-ai-vte-rules**「visit 刷新回执桥」节。

## 2026-11-10 批量质控：材料不完整按就诊隔离 + manifest 校验按回执声明域（e2a8d5b6）

批量质控连环族的续篇（四根因/409 两节之后）：真实批次里单个就诊 ETL 材料读回失败把整批后续全拖死；catalog-scoped sync 的回执被字段预检按全量合同拒收。两条定稿口径：

- **故障隔离域＝就诊级，批级阻塞只留环境/契约级变更**：`HIS_QC_ETL_MATERIAL_INCOMPLETE`（`prepare_encounter` 判该就诊材料不完整）在 batch worker 内映射为 `BATCH_ETL_MATERIAL_INCOMPLETE` 走 **per-item `fail`**——该就诊单条失败、批次继续跑剩余就诊；此前它和其他 HTTPException 一样批级 `block`。批级阻塞保留给：`BATCH_SOURCE_CONFIGURATION_CHANGED`/`BATCH_RULE_CATALOG_CHANGED`/`SOURCE_CONNECTION_NOT_CONFIGURED`/`QUALITY_TYPE_UNAVAILABLE` 及权限/许可（其余 HTTPException 统一泛化成 `BATCH_PERMISSION_OR_LICENSE_CHANGED`，排障按 11-07「泛化终态码」节做 prepare 阶段只读诊断）。判断标准：失败是否由**这一个就诊的数据**引起——是就 fail 单条，是部署/配置/合同级就 block 整批。
- **manifest 校验域＝回执声明域，不是全量 table_contract**：字段预检 `his_qc_etl_field_checks.verified_snapshot_field_context` 此前要求回执含全量合同所有 families，而 47c831a3 起 sync 是 catalog-scoped（只同步 catalog 能消费的 families），未引用的可选 families 本就不在回执里——**有意裁剪被误报 `SOURCE_MANIFEST_SNAPSHOT_MISMATCH`**。定稿：只对回执 receipt 实际声明的 families 逐一比对（viewDefinitionDigest/sourceView/relationKind/requiredSourceColumns）；**被引用 family 缺失仍显式失败**（`SOURCE_FAMILY_OBSERVATION_UNAVAILABLE` 等），reviewed lineage 不放水。
- **通用规律（与 11-07「VTE 表合同两侧漂移」同族）**：收紧同步产出域（catalog-scoped）时必须同步收紧校验域（receipt-declared）——ETL 产出侧裁剪了、qc-server 校验侧还按全量合同比对，正常裁剪就被当漂移拒收；同一合同两侧（medqc_etl manifest ↔ qc-server 校验器）改任一侧都要核对另一侧的比对范围。
- 修复落 `e2a8d5b6`（`qc_batch_worker.py` 隔离分支＋`his_qc_etl_field_checks.py` 声明域校验＋`qc_batch_worker_test.py` per-item 断言）；截至本节写入未见 199 overlay 发布回执，接手发布按「2026-10-29 编译一致性」API+worker 成对配方走。

## 2026-11-10 VTE worker 部署三件套：entrypoint POSIX 守卫与 .env.template 入库（W8-5/W4-1 实证）

VTE worker 部署资产在 `qc-server/deploy/vte-worker/`（compose / entrypoint.sh / .env.template）。两个坑会让"三件套已备"在库内不成立：

- **dash 下 `. 缺失文件` 会直接退出，`|| true` 救不回**：`entrypoint.sh` 里 `. /entrypoints/load-secrets.sh 2>/dev/null || true` 在 POSIX dash 下，dot 内建遇缺失文件即终止 shell，`|| true` 根本没机会执行，容器启动仍失败。守卫必须写成 `if [ -f /entrypoints/load-secrets.sh ]; then . /entrypoints/load-secrets.sh; fi`。验证要用 dash 真跑（容器 entrypoint 或 `dash -c`），bash 下通过不算数；部署契约测试应含 dash 用例。
- **`.env.template` 被 `.gitignore` 的 `.env.*` 规则静默吞掉**：`qc-server/.gitignore:229` 的 `.env.*` 命中 `qc-server/deploy/vte-worker/.env.template`，普通 `git add` 静默跳过，克隆方永远拿不到第三件模板，而回执/门禁却把它当"三 env 契约位齐"证据。用 `git ls-files --error-unmatch <path>` 判是否已追踪、`git check-ignore -v <path>` 看忽略规则；`git add -f` 纳入后即免疫忽略规则（`git check-ignore` 对已追踪文件 rc=1），克隆可复现。三件套验收逐件确认在库，不只确认工作区存在。
- 相关审查方法（暂存快照对账、同窗自洽、未跟踪主交付物＝高危）见 **qc-ai-vte-review-station**「收工快照对账」。

## 2026-11-11 VTE 契约镜像与 X14 worker 常驻部署（199 实发实证）

- **ETL 契约 env 随代码版本核对，旧“四键齐”不再充分**：保留 `ETL_VTE_ENABLED` / `REQUIRED_VTE_TABLES`（VTE 五表逗号串）/ `ETL_VTE_KEY_MODE=source_id`；2026-11-13 双语义修复还要求独立的 `ETL_VTE_SOURCE_CAMPUS_ID`。四种码域、错误做法与代码/配置配套发布规则统一见 [qc-ai-vte-rules「VTE 外部视图与 ETL 的租户/院区双语义」](../qc-ai-vte-rules/SKILL.md#vte-外部视图与-etl-的租户院区双语义2026-11-13-实证)，不得沿用“只补 source tenant 即齐”或把 tenant 改成院区码的旧建议。
- **旧镜像不认新契约 env**：现网旧 ETL 镜像 `2e81902719f0` 只消费 `ETL_VTE_ENABLED`/`ETL_VTE_HOSPITAL_ID`，**不读** `REQUIRED_VTE_TABLES`/`ETL_VTE_KEY_MODE`——契约 env 写得再全，旧镜像也注册不出 VTE 任务、也不会报 VTE 错（现象＝静默少任务、0 条 VTE etl_sync_request）。发布前先核运行镜像消费链，再谈 env 补齐。
- **换契约镜像的发布动作**：先 `docker tag <现网镜像> <回滚tag>` 打回滚点 → 旧容器 stop 后 `rename` 成 `<name>.rollback-<date>` 保留 → `docker run` 契约镜像，保留 4 个 bind mount（logs/run/.env ro/secrets ro）、backend 网络、`unless-stopped`、user `medqc-etl`、entrypoint `medqc-etl --env-file /app/.env worker`，并显式带 `ETL_REVIEWED_SOURCE_TRANSPORT`/`ETL_RUNTIME_CONFIG_KEY`。**契约是否真生效用运行容器自身的 `load_env_file`+`Settings.from_env` 回读**（vte_enabled/vte_key_mode/vte_source_tenant_id/vte_source_campus_id/vte_hospital_id/hospital_id），别只看 .env 文件内容；换镜像后用 `docker exec qc199-pg-etl python -c "from medqc_etl.mappings import TASKS; print(len(TASKS))"` 与源码对数。
- **X14 worker 常驻形态**：`docker run --entrypoint python -m app.workers.vte_qc_worker --network qc-oneclick-v8-exact-etl-isolated-backend --restart unless-stopped`，**不暴露端口**（deploy/vte-worker 三件套禁 HTTP endpoint）。代码用 `docker cp` 覆盖 `/app/app/**` 的 VTE `.py`；容器里 `__pycache__` 目录属 root 不可写 → `compileall` 只能编出 13/17 个 pyc，**其余靠 Python 运行时内存编译，功能不受影响，不要当部署缺陷**。
- **改了 qc-server 路由/契约要 cp + restart**：E1 `POST /tasks/start` 改 202 属运行态文件变更，补 `docker cp` 进 `qc199-pg-qc-server` 与 worker 后 `docker restart qc199-pg-qc-server`；验证用容器内路由回读 `status_code=202`、`/health`=200，并确认生产 :8001/:3002 容器 StartedAt 未变。
- 回执：`artifacts/vte-w55-infra-20261111/RELEASE_RECEIPT.md`（真实 PG 并发 claim 6→恰 1 durable、kill-restart lease reclaim、dead-letter `VTE_WORKER_DEAD_LETTER` 等演练证据在该目录）。

## 2026-11-11 W61 qc-server overlay：base ENV 会静默篡改 provenance（build.txt vs build_retry.txt 实证）

- **坑**：FROM 现运行镜像做 overlay 时，若 base 镜像已有同名 `ENV BUILD_SHA`/`RELEASE_ID`，Dockerfile 里 `ARG`+`ENV BUILD_SHA="${BUILD_SHA}"` 的写法会被 base ENV 掩盖——`docker build --build-arg` 传的值不进 LABEL/ENV。首轮构建出来 `revision=aff510b5`/`version=vte-na-r19-20261105`（真实 master tip 是 `4d738309`），镜像"成功"但烙着陈旧 provenance。
- **正确做法**：一次性 overlay 的 LABEL/ENV **硬编码**目标 commit/release 值，不经 ARG 透传（见 `artifacts/vte-w61-infra-20261111/Dockerfile.overlay`）；构建后立刻 `docker inspect` 回读 `Config.Labels["org.opencontainers.image.revision"]` 与真实 commit 比对，不等部署后才发现。tag 相同（两轮都叫 `qc199-w61-a09-20261111`）不证明内容相同，以 image digest + label 回读为准。
- **log-only 验收口径**：A10 log-only 的"新 decision 已记录"与"应用层 403"要分开写——nginx `vte_admission.log` 新增 `DENY_WOULD`（src=真实容器 IP）证明规则在记日志且不阻断；探针拿到的 `VTE_UNAUTHORIZED_DOMAIN`/`VTE_LICENSE_DISABLED` 403 是应用层医院头/license 拒绝（`ASSISTANT_CLINICAL_HOSPITAL_ID` 与目标医院不一致时无头探测给 `VTE_LICENSE_DISABLED`），**不是网络层 DENY**，别写成 log-only 已拦截。
- 回执：`artifacts/vte-w61-infra-20261111/W61_INFRA_DEPLOY_RECEIPT.md`（保留 .py 源码、回滚 tag/容器、四挂载/固定IP/alias/10001:10001 复用、:8001/:3002 前后回读不变）。

## 2026-11-11 W62 医院绑定修正与启动日志验收边界

- **场景**：199 `qc199-pg-qc-server` 的 VTE License/A1/A10 链出现 `VTE_UNAUTHORIZED_DOMAIN` / `VTE_LICENSE_DISABLED`。实测容器 env `ASSISTANT_CLINICAL_HOSPITAL_ID=DF_RMYY`，而库内 `system_runtime_config.assistant_clinical_hospital_id=XJ-KUERLE-YGT`。**错误做法**：只靠显式 `X-Hospital-Id` 让请求通过，或把 nginx log-only 的 `DENY_WOULD` 当成应用 403 根因；这会漏掉无头请求的部署值回落链。
- **正确做法**：脱敏比对容器 env 与库内运行配置，确认目标医院及 `hospital_license.enable_vte` 后，把部署 env 对齐为 `XJ-KUERLE-YGT`；`ASSISTANT_PLATFORM_APPLICATION_ID=04` 等无失配证据的键不动。`docker update` 不能修改 env，须按标准切换流程在同一镜像上 recreate，保留固定 IP、`qc-server` 别名、挂载、UID/GID、CMD、restart/shm/log-opt 和回滚资产；验收同时打直连与经 `qc199-pg-qc-web` 的真实接口，不能只看容器 healthy。
- **启动日志只算启动窗口**：错误做法是把 recreate 后全时段日志混在一起，将后续业务请求的 `rule_id` / `task_handle` 校验错误算成启动失败。正确做法是按 `StartedAt → Uvicorn running` 窗口统计 ERROR/CRITICAL/Traceback 并核启动标记；启动完成后的请求体校验错误单列为流量/合同问题，同时复核容器持续 healthy。
- 证据：`artifacts/vte-w62-infra-20261111/W62_INFRA_ENV_FIX_RECEIPT.md`；修正后 License/A1/A10 直连与经 Web 均 200，同机生产容器指纹未变。

## 2026-11-11 W56 实做补充：属主通道、错库探针与凭据投递

**场景**：在 199/152 对 HIS 侧对象做授权收口与规则库操作（W56 K26/ACL），连续踩到账号权限、目标库、shell 展开、凭据投递四类坑。

- **改属主对象的授权必须用属主账号（更正「改数据只能用 w 版」的适用范围）**：199 HIS 源库 `df_his` 上 `df_waibujk.medqc_vte_*_view` 五视图的属主是 `df_waibujk`，REVOKE 属主对象的授权要以**属主账号**执行（`q199.sh`＝`df_waibujk`）。**实证错误做法**：用写账号 `df_zhushuju`（`q199w.sh`）REVOKE → `permission denied`，事务未提交、权限零变化；`SET ROLE df_waibujk` 同样被拒（MEMBER=false、USAGE=false）。**正确做法**：**改业务数据用 w 版（df_zhushuju）、改属主对象的授权用属主版（q199.sh）**，回执写清用的哪个账号。
- **「执行前已是目标态」≠「本单执行了 REVOKE」**：152 执行前五视图就只剩 SELECT（属主无权执行、事务未提交），此时回执写「**目标态复核**（独立只读回读：五视图逐行 SELECT=true、其余六类 false、actual_grants=SELECT）」，不写成整改成功或执行完成。
- **0 行 ≠ 不存在：回读先指明目标库**：HIS 的 `df_waibujk.medqc_vte_*_view` 在 **HIS 库 `df_his`**；在 qc-ai 应用库 `medqc_preprod_20260830` 里查 `df_waibujk` 恒 0 行（该库没有 HIS schema）——**这是查错库，不是视图缺失**。ACL/视图/对象计数类回读一律在回执里写明库名与 host，避免用错库的 0 行当「对象不存在」的证据。
- **152 侧 qc-ai 库不存在（阻断口径，不是环境故障）**：授权的 152 PostgreSQL（192.168.1.154:5432/df_his）内 `medqc*`/`qc*` 数据库计数为 0、`medqc` schema 与 K26 两表不存在 → qc-ai 库类操作在 152 无落点；只有 HIS 对象类操作（菜单/参数/视图 ACL）能在 152 落。别在 HIS 库里硬造 qc-ai 表。
- **嵌套 SSH 的 `$var` 会被本地 shell 提前展开**：经 1.10→1.54 双跳时，远端批处理循环里的 `"$code"` 写在本地双引号 heredoc 中会被**本地** zsh 先展开成空，远端拿到空参数（表现为 `--explain requires --rule-code` 这类"参数缺失"报错）。正解：远端驱动脚本**落盘**再执行（脚本内 `"$code"` 只在远端 shell 展开）。
- **凭据不进 argv**：`PGPASSWORD=<真实口令>` 形式会被安全策略拒绝（凭据暴露风险）。正解：运行时从既有公司环境资料读取口令、经 **SSH stdin** 传给远端 psql，不出现在 argv、日志与回执里；角色名先做标识符校验再拼进 SQL。

## 2026-11-13 HIS 侧发布归属勘误与读路径授权（W103）

- **撤回原“1.54 发布脚本就是 HIS 199 发布链／152 为 Docker 链”的结论**：原记录未提供命令实际连接的集群证据，不能推出“199 不走 Jenkins”或直接执行默认 `kubectl set image -n prod`。场景、错误做法、实测证据及正确核查顺序统一见 [集群身份与 Nacos 发现链](../dfhis-company-environment/references/company-environment/本地15.3预发布环境.md#升级后仍命中旧包集群身份与-nacos-发现链2026-11-13)；选择部署入口前先完成该核查。
- **版本判定须属于实际入口**：在已核实的目标集群回读运行 JAR 的 commit 与目标类/字段，并与注册实例、网关和门户响应对齐。**tag 名相同不证明内容相同**，另一集群的新 JAR 不证明当前入口已升级。
- **199 侧地址速查**：门户 `192.168.199.101:8015`、HIS 库 `192.168.199.102:5432/df_his`；qc-ai 预发栈仍在 `192.168.1.54:3199`（同宿主机、不同栈，别混）。199 无 `df_yiliaogl.vte_chufagz`（仅 152 建）属预期。
- **正文在别处的两条（本技能只留指针，不复制）**：跨 schema 读要「表 SELECT + schema USAGE + 视图 SELECT」三件套（缺 schema USAGE 的报错 `permission denied for schema df_yiliaogl` 只出现在服务端日志 cause 里）——见 **qc-ai-vte-rules**「W103 工作台读链路根因」节；改 `gy_canshu` 后必须清 Redis `GONGYONG:CANSHUXX:*`（TTL=-1）——见 **dfhis-canshu-getlist-cache**。
- **证据**：`qc-ai/artifacts/vte-dev-plan-20261109/wave2/ENV_199_PUBLISH_CHECK_20261113.md`、`READPATH_GRANT_RECEIPT_20261113.md`、`HSZ_PARAM_SAMPLE_152_20261113.md`。

## 2026-11-13 E 工位：199 门户侧连通性与门户事实

**场景**：在 199 门户上做 VTE 读路径端点取证时用到的门户侧事实（只列事实，方法见 **qc-ai-vte-rules**「199 门户真实端点探针工作法」）。

- **连通性**：门户 `192.168.199.101:8015` 可用；网关 `192.168.199.101:9000` 可达；**BFF/mic 的 NodePort（9015/9041）本机不可达**（101 与 102 都连不上）→ 探针只能走门户 nginx → 网关。
- **199 的 VTE 菜单与 152 同号同形、已开通**（派单简报里「199 系统号不同」的假设**不成立**）：`gy_gongneng` xitongid=82「VTE防治管理」，其下 82020001 `/workbench`、82020002 `/history`、82020003 `/config`；`gy_caidan` yingyongid=820102 四行；`gy_xitongxx` 82 的 qiyongbz=1；`gy_juese` 含 `vte-preview`/`vte-configuration`（DBA 账号只绑了 `vte-preview`）；`gy_quanxian` 无 8202* 行；病区含产科(112)/呼吸与危重症(117)/全科医学科(124)/重症医学科(131)。
- **查菜单要用 `df_zhushuju` 通道（`q199w.sh`）**：`df_waibujk` 对 `gy_gongneng`/`gy_caidan` **无 SELECT**，用属主/写账号查，否则 0 行会被误读成「没开通」。
- **`gy_yingyong 820102` 停用标志 ⇒ 门户登录下拉里没有 VTE 应用**（52 个应用里无 82）→ 复用已登录标签页**直跳 `/apps/82/`** 仍可加载；下拉里看不到不代表未开通。
- **199 上的 VTE 前端是陈旧占位构建**（`vte.534b35e7f90fe223131e.js`）：零端点调用、runtime-config 的 apiBase 为陈旧值 → 会话头须从门户自身 `/api/` 请求捕获。
- **指针**：探针方法与判定词表 → **qc-ai-vte-rules**；脚本化登录的凭据取值与回落陷阱 → **dfhis-company-environment**；构建指纹/404 归属 → 记忆 `his-actuator-packingtime-build-fingerprint`。
- **证据**：`qc-ai/artifacts/vte-dev-plan-20261109/wave2/E_PROBE_199_20261113.md`。

## 2026-11-27 his-knowledge 下线与 df-his-mcp（qc199-df-his-mcp）接入与防坑

- **场景**：在 199 预发（`192.168.1.54:3199`）联调智能体实时查 HIS 业务数据、排查 `MCP_RESULT_SCOPE` / `404` / 199 BFF 降级，或部署/升级 `qc199-df-his-mcp`（原 `his-knowledge` 已下线）。
- **`his-knowledge` 下线，`df-his-mcp` 接管（`his-ops` 保留）**：
  - **错误做法**：继续往 `his-knowledge` 加工具，或看到 `POST /mcp/his-knowledge` 返回 `404` 时误判为 `qc-server` 路由缺失。
  - **正确做法**：`qc-server/app/api/his_knowledge_mcp.py:363-364` 已对 `his-knowledge` 固定返回 `404`（`"his-knowledge MCP 已下线移除，请改用内置 df-his-mcp"`），`his-ops` 保持 `200`；实时 HIS 能力统一走 `qc199-df-his-mcp`（默认端口 `18090`，端点 `/mcp/all` 与 6 角色 `/mcp/{profile}`），在 `medqc_preprod_20260830.medqc.mcp_node_catalog` 以 `server_id='df_his_outpatient'` 挂载（就绪基线：29 个 `read` 工具启用含 `get_inpatient_orders_and_execution`、5 个 `write` 工具禁用）。
- **服务间 Bearer 隔离与上游 HIS JWT 分流（`bb4ef386`）**：
  - **错误做法**：关闭服务间令牌让端口裸奔，或把 `qc-server` 携带的服务间 `Authorization: Bearer <service_token>` 直接透传给 `his-gateway`，导致下游拒签或过期校验误杀。
  - **正确做法**：通过 `DF_HIS_MCP_SERVICE_BEARER_TOKEN` 做 `hmac.compare_digest` 门禁，拦截无/错 Bearer 的 `GET`/`POST /mcp/{profile}` 返回 `401`；命中服务令牌后不再复用该 `Authorization` 调下游，改取 `X-HIS-Authorization` 或由 `GatewayServiceTokenProvider`（`DF_HIS_GATEWAY_AUTH_MODE=login|static`）经 `/df-authorization/userLogin` 自动换取并续期下游 HIS JWT。`prod` 模式强校验：`admin.token` 与 `service_bearer_token` 均 `>=16` 位且禁 `CHANGE_ME`/`REPLACE_WITH`、`cors.allowed_origins` 禁 `*`、`gateway_base_url` 禁 `localhost`/`127.0.0.1`。
- **严格顶栏锁界：同时防 `patient_id` 与 `visit_id` 跨就诊篡改（`73c92ba4`）**：
  - **错误做法**：只校验 `bingRenId == ctx.patient_id`，允许调用方在工具参数中传入不同的 `bingRenZyId`/`zhuYuanId`/`jiuZhenId` 跨就诊越权拉数据。
  - **正确做法**：请求带 `params._his_scope` 且含 `patient_id` 或 `visit_id` 即开启 `locked_patient_scope=True`；`McpToolDispatcher`（`df-his-mcp/app/kernel/dispatcher.py:100-151`）同时拦截受保护患者键名（`hospital_id`/`patient_id`/`visit_id`/`case_no`/`admission_no` 等，含 camelCase 归一化）、`resolve_his_entity(PATIENT)`、`bingRenId != ctx.patient_id` 以及 `bingRenZyId`/`zhuYuanId`/`jiuZhenId != ctx.visit_id`，均返回 `PERMISSION_DENIED`（`retryable=False`）。
- **`qc-ai` 兼容响应契约：规避 `MCP_RESULT_SCOPE` 与传输超限**：
  - **错误做法**：将含 `patientId`/`visitId`/`hospitalId` 或超大原始嵌套体的结果直接回传给 `qc-server`，触发 `qc-server/app/services/mcp_provider.py:196-197` 的 `MCP_RESULT_SCOPE` 或 `MCP_RESULT_TOO_LARGE` 拒收。
  - **正确做法**：检测到 `params._his_scope` 或 `X-HIS-Compat: qc-ai` 时，`df-his-mcp`（`app/web/mcp_router.py:21-33,69-135,276-293`）必须执行受保护键重命名（`yuanQuRef`/`bingRenRef`/`jiuZhenRef`/`bingAnRef`/`zhuYuanRef` 等）、递归裁剪 `structuredContent`（`<= 11_500` B，滤除 `opentrack`/`dtostate`/`originalvalues` 等噪声键）与 `content[0].text`（`<= 1_600` B），并附带 `_meta["his/business_result"]`。
- **199 HIS BFF 兼容兜底与 `clinicalPathway` 过滤修复（`bb4ef386`、`73c92ba4`）**：
  - `qcAlerts`：`winbff-binglizk /bingLiJsTx/getPage` 失败时回退 `lc-binglizk /bingLiJsTx/getSuoDingJlByBingRenZyId`（`inpatient_doctor.py:141-146`）。
  - `costSummary`：`winbff-linchuanggy` GraphQL `getFeiYong` 为空时回退 `winbff-zhuyuansf` GraphQL `getBingRenFyByBingRenZyId`（`inpatient_doctor.py:488-496`）。
  - `clinicalPathway`：`winbff-linchuangzy /luJing/getLuJingXxByConditions` 须同时传 `bingRenZyId`、`bingRenZyIdList: [visit_id]`、`yuanQuId`（有 `zhenDuanLb` 时同步带 `zhenDuanLbList: [zd_lb]`），失败且具备 `bingZhongKsId`+`zhenDuanLb` 时回退 `/luJing/getLuJingRuJingXx`（`inpatient_doctor.py:473-507`）。
  - `patientsWithUnexecutedOrders`：`agg-service /ZhuYuanCwGl/countPatientsExistsUnExecutedYiZhu` 失败时，经 `winbff-linchuangzy /bingRenXx/getJianYaoBrList` 校验并按 `bedBoard` 中 `isXinYz` 计数兜底，避免病区概览宏降级（`inpatient_nurse.py:155-163`）。
- **199 就绪验收套件与日志核验**：使用 `df-his-mcp/deploy/qc-ai/verify_production_readiness.py` 一次性校验 401 鉴权、跨就诊防篡改、`his-knowledge=404`/`his-ops=200`、29 读 5 写目录、6 角色 15 个活接口（含身份证/手机号脱敏正则与三大修复源无降级）、`qc-server` 3 轮活对话（含 `WAITING_CLIENT_TOOL` 超时回退服务端 MCP）、20 并发、`qc199-pg-qc-server` 零 `MCP_RESULT_SCOPE` 与 `medqc.mcp_tool_invocation` 落库、`qc199-df-his-mcp` 日志 `MCP_AUDIT` 实名归因且零服务令牌泄露。
- **架构演进与文档漂移提示（2026-11-27 工作区未提交态）**：`bb4ef386`/`73c92ba4` 提交时 `df-his-mcp` 为 JDK 17 + Spring Boot 3.3；当前工作区已整体重写为 **Python 3.10 + FastAPI + uvicorn**（`pyproject.toml` `0.2.0`、`app/main.py`、`Dockerfile` `FROM python:3.10-slim`、`deploy/qc-ai/start-local.sh` 改为 `uvicorn app.main:app`，旧 `build.gradle`/`domains/mcp-domain-*` 待删且尚未提交），但 `df-his-mcp/README.md`、`docs/production-runbook.md`、`docs/qc-ai-integration.md` 仍写旧 Java/Gradle 路径与命令——后续构建、启动与代码定位以 `Dockerfile`、`pyproject.toml`、`app/`、`start-local.sh` 为准，勿按旧 README 跑 `./gradlew`。
- **证据等级**：源码实读核验（`qc-ai` master `bb4ef386`/`73c92ba4` + 2026-11-27 21:17 工作区 `df-his-mcp/app/`、`Dockerfile`、`verify_production_readiness.py`、`qc-server/app/api/his_knowledge_mcp.py`、`qc-server/app/services/mcp_provider.py`）；本条沉淀未执行 shell，199 实机与 Python 版 `pytest` 需现场执行确认。

## 2026-12-08 VTE 就诊刷新：单次总预算、协议回退边界与 E5 实例级冷却（ec9a75a2）

**场景**：HIS 触发 VTE 评估（E4 智能评估建议 / E5 评估时机事件求值）时，qc-server 要经 `etl_sync_request` 定向补采本次就诊（外部接口视图 `qri_external_*` 或老表 `legacy_tables_v1`）。此前 E4/E5 各自吞异常后**再串行跑一次另一种 transport**，两段超时叠加；E5 的冷却与在途合并挂在模块级 `id(self)` 键上。下列口径直读 `qc-server/app/services/his_qc_etl_sync.py`、`vte_event_evaluation_service.py`、`vte_assessment_suggest_service.py`、`app/core/config.py` 与 `medqc-etl/src/medqc_etl/config.py`。

- **单次总预算，不是每段各自超时**：`refresh_visit_with_budget(timeout=…)` 只算一个 `deadline = started + timeout`；回退老表传的是**剩余预算** `timeout=deadline-now`，剩余 < `MIN_FALLBACK_BUDGET_SECONDS`（0.5s）直接失败（outcome=`incompatible_budget_exhausted`），不再起新超时。错误做法：给 primary 与 fallback 各传一个完整 timeout。
- **只有「明确协议不兼容」才允许回退**（`is_external_transport_incompatible`）：`TimeoutError`、队列 `not_found`、普通业务错误一律**不回退**，rollback 后直接抛出。算不兼容的只有两类：① 队列 `status='error'` 且 `last_error` 恰为 `EXTERNAL_VIEW_TRANSPORT_REQUIRED` 或以 `unknown task: qri_external_` 开头；② `ValueError('ETL_EXTERNAL_FACT_TRANSPORT_REQUIRED')`（外部回执 `reviewedSourceFacts.contractVersion` ≠ `etl-reviewed-source-facts.v2-external-views`）。排查「为什么没回退」先核 `last_error` 是否落在这两个白名单，**不要放宽成「任何 error 都回退」**。
- **60s 协议不兼容负缓存**：只有上述明确拒绝才 `mark_external_transport_incompatible(ttl)`（`VTE_REFRESH_PROTOCOL_CACHE_TTL_SECONDS` 默认 60s），期间直接走老表且不回退；外部刷新成功即清零。显式配 `legacy_tables_v1` 时**不读不写**该负缓存、也不允许回退。
  - **负缓存只由①写入，②不写（2026-12-09 复核代码补）**：`mark_external_transport_incompatible` 在 `qc-server/app` 内只有两处调用，都要求「队列 `status='error'`＋外部别名拒绝 `last_error`」（`refresh_visit_with_budget` 与 E5 无 `patient_id` 轻量分支各一处）；②外部回执契约不符（`read_refresh_receipt` 抛 `ETL_EXTERNAL_FACT_TRANSPORT_REQUIRED`）只按剩余预算回退、不记负缓存（回归 t5 断言 `expect_proto_cache=False`）。场景：日志反复 `fallback_used=True`＋`outcome=incompatible_fallback`。错误做法：判成「负缓存没生效」去查 TTL 或配置。正确做法：先看 `last_error`／异常落在①还是②——②每次都会先试 `external_views_v2` 再回退，属既有行为。负缓存是进程级模块全局，多 worker／多副本各自探测一次。
- **两侧同名 env 默认值不同（易踩）**：`ETL_REVIEWED_SOURCE_TRANSPORT` 在 qc-server 侧默认空串＝优先 `external_views_v2`＋允许回退，且只接受 `''`/`external_views_v2`/`legacy_tables_v1`，非法值在 `config.py` 的 `field_validator` 与 `his_qc_etl_sync.normalize_configured_transport` **两处显式报错**（不再静默当 legacy）；而 ETL worker 未设时默认 `legacy_tables_v1`。即「什么都不配」时 qc-server 先排 `qri_external_*`，靠 worker 的显式拒绝触发上面的负缓存＋剩余预算回退。改这个 env 前先确认两侧各自默认值，并按 2026-11-11「旧镜像不认新契约 env」核运行镜像是否消费。
- **E5 冷却/在途合并必须挂实例属性**：`VteEventEvaluationService.__init__` 持有 `_inflight_event_refreshes` 与 `_recent_refresh_cache`（键 `(hospital_id, scene, visit_id)`，LRU 上限 4096），FRESH 冷却 `VTE_EVENT_REFRESH_COOLDOWN_SECONDS`（15s）、STALE `VTE_EVENT_REFRESH_FAILURE_COOLDOWN_SECONDS`（10s），只缓存 FRESH/STALE。错误做法：模块级 dict 以 `id(self)` 为键——多实例/生命周期错配。
- **`asyncio.shield` 首调用方被取消时不能摘掉在途任务**：创建方在 `finally` 里必须先比对 `self._inflight_event_refreshes.get(key) is current_task` 再 pop，并 `add_done_callback` 消费后台异常；无条件按 key pop 会让仍在跑的刷新从在途表消失，后续并发请求重复发补采。E4（`vte_assessment_suggest_service`）仍是模块级 `id(self)` 键的 `_INFLIGHT_VISIT_REFRESHES`（摘除已做身份比对），改 E4 时按 E5 口径迁到实例属性。
- **失败边界**：E4 刷新失败一律降级「未给出建议」（`_refresh_with_transport` 记 warning 后重新抛出，**不缓存回执**）；E5 失败/超时降级 `STALE`，不阻断事件求值。无 `patient_id` 的 E5 分支只等队列 `done`、不调 `validate_manifest`（避免缺 patient_id 误拒），但同样遵循配置路由、单 deadline 与剩余预算回退。
- **排障入口**：E5 每次刷新打 8 字段结构化日志 `E5 轻量刷新观测 visit_id transport fallback_used outcome elapsed_ms remaining_ms cache_hit cache_age_ms`；`outcome` 词表区分 `cooldown_fresh/cooldown_stale`（冷却命中，未真刷）、`inflight_shared_*`（共享在途）、`fresh`、`incompatible_fallback`、`incompatible_budget_exhausted`、`fallback_timeout/fallback_error`、`timeout`、`not_found`、`error`。判断「到底刷没刷 / 有没有回退」看 outcome，不要只看是否返回 FRESH/STALE。
- 回归：`qc-server/tests/vte_visit_refresh_budget_test.py`（提交说明称 21 项场景：T1–T17＋4 项守卫补强；文件内 16 个 `test_` 函数，其中 t3–t5、t7 两个函数带 `parametrize`（3 例、8 例），按装饰器推算 pytest 收集 25 项，与「21」不是同一口径；未执行）。
- **证据与边界**：隔离工作区工位目录名 `dfhis-33464-vte-refresh`，分支 `feature-DFHIS-33464`（2026-12-08 自 `gitlab/master` 建），提交 `ec9a75a2`；**云效单号已核**（2026-12-09）：提交说明自带工作项 URL，且与归档需求 `~/workspace/yunxiao/DFHIS-33464/requirement.md` 一致（DFHIS-33464【新疆巩留医共体】医生站打开VTE加载慢，父单 ORIGIN-11883，Project=云HIS项目、非 YGT）。未跑测试、未见会话记录；**推送与合入 `master` 状态（2026-12-09 核实）：未合入**——该分支在本仓无远端跟踪 ref（从未推送）；提交约 1 小时后 `gitlab/master` 的推送 `ebaedf50..1bcb4b98` 是 33472 工单（VTE 17 指标按院区权限过滤）的单提交快进，与 `ec9a75a2` 同以 `ebaedf50` 为父、互不包含；33472 另有追修推送 `1bcb4b98..9f855e50`，本工作区尚未 fetch、是否含 `ec9a75a2` 未核。**排障口径**：在 199/152 验证「VTE 打开慢」时，若 qc-ai 侧仍是旧行为（双回退叠加超时、冷却挂模块级键），先核 qc-ai 运行镜像对应的 `master` 是否已含 `ec9a75a2`，不要先去调 HIS 侧参数。**判「某提交进没进 master」的坑**：只看本工作区 `gitlab/master` reflog 末条会漏掉别的工位／克隆推上去的提交，须对照该工单的 `merge-comment.md`／`patch-comment.md` 推送区间。2026-12-09 二次评审已按该工位代码复核本节各条（常量、回退白名单、实例属性、`shield` 身份比对、8 字段日志）一致。
- **同工单 HIS 侧并行方案的契约边界（2026-12-08 补）**：`~/workspace/yunxiao/DFHIS-33464/L2_PRE_GATE_PLAN.md:5,35` 写明该单归口 `df-bff-binglizk` + `df-web-vte`、「`qc-ai` 由营造司并行修复」、须保持 `POST /api/v1/vte-qc/events/evaluate` 入出参与 `E5_EVENT_EVAL_SOCKET_TIMEOUT_MS = 30000` 不变。错误做法：改 E4/E5 刷新时顺手改 evaluate 的入出参或 30s socket 超时——HIS 侧按「契约 100% 向后兼容」并行施工，会失配。正确做法：qc-ai 侧只收敛刷新预算、冷却、回退边界与观测日志，契约不动（`ec9a75a2` 提交说明未列契约变更，未读 diff 核）。该方案另写 HIS 侧自带 Redis 跨副本在途锁（`SET ... PX 45000 NX`）与失败退避上限 10s，属 HIS 仓实现、qc-ai 侧未核；排查「重复刷新／没刷新」时两侧冷却都要看。

