# qc-ai-199-preprod — 2026-10～11 预发排障与专题发布实录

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

- 批量预计算与HIS取用的完整结果、原序、API/Worker引擎一致性及零新增模型调用验收，见 技能 `dfhis-domain-bingli-bingan`（`references/dfhis-qc-rule-mapping-scoring.md`「批量预计算与HIS即时取用必须验收同一完整结果」）。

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

个人/科室（可关联病区）/全院模式、逻辑身份策略、删除 tombstone 与 bootstrap 清缓存、SQLite 漏测 PostgreSQL 时间绑定，以及本次受控镜像整理与保留 Web 增量重定向，见 [技能范围与删除验收](assistant-skill-governance.md)。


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
- **同日续修：复用终态 409「本次就诊补采完整性回执缺失或身份不匹配」（7824c398 → c3e0e6ad → 9ef30c72）**：ee80dcc1 后用户仍见 409；真实 detail 已不是 `HIS_QC_ETL_MATERIAL_INCOMPLETE`，而是 `validate_manifest` 身份/完整性拒绝。根因：`freeze_result` 的 envelope `etlReceipt` 只保存 sourceObservation/reviewedSourceFacts/documentProcessing/selectionObservation sections；`reuse_result` 返回该 partial receipt，`_reused_response` 又用它覆盖 result body 原本完整的 `executionStats.precomputedEtlReceipt`；status 端把 partial 当 current complete manifest 使用。修复：`reuse_result` 优先保留 body 内 complete receipt；status 对完整 embedded receipt 先 `validate_manifest` 再读当前 ETL rows（快速路径），不完整才按 verified transport fresh refresh，并把 `ValueError`/`TimeoutError` 映射为 409 而非 500。**错误做法**：每个终态轮询强制 `refresh_visit`，实测约 20s/次，违背批量后 HIS 快速取用；**正确做法**：完整冻结回执校验当前落地行，partial sections 只作旧证据比对或触发兜底刷新。验收：3199 API image `c6c68d1c9796`，探针等待阶段全 200、终态重复 5 次全 200（约 2s/次）、`modelCalls=0`、复用 batch run `8f68c932…`，115 项定向测试通过。`llm_qc.py` endpoint 与 `his_qc_precomputed_results.py` 均不在 `engine_revision()` 集合，引擎摘要不变，API-only overlay、worker 保留。HIS BFF 侧对节点终态原始响应仍有独立 1MiB 上限，出现“原质控任务返回格式无效”时见 技能 `dfhis-domain-bingli-bingan`（`references/dfhis-qc-rule-source-integrity.md`） 的 2026-11-07 节。
- **2026-11-08「合同无效」/ 等半天没结果（qc-server 已跑完但整单被拒）**：BFF validateAssessments 全有或全无，11 条首页字段行无可锚定 HIS 文书拖垮整份结果；验收规则、服务端自验配方（bad=[] 才可让用户点击）与首页扣分暂停取舍见 [qc-ai-evidence-fidelity](../../qc-ai-evidence-fidelity/SKILL.md)「2026-11-08 HIS AI 质控合同无效」节，勿再让用户反复点击验证。

## 2026-11-06 库尔勒现场（172.21.43.0/24）ARM64 离线包交付通道

现场生产不在 1.54，交付走一台外网可达的 Windows 跳板：

- **通道**：`ssh -p 2288 Administrator@119.3.123.58`（端口以用户当时提供的截图为准，曾从旧记录端口纠正为 2288；SSH 卡壳时的备用入口是 RDP `119.3.123.58:7470`）。该跳板机镜像存放目录按现场约定定位（例如 `<jump-host-image-dir>/HIS智能体镜像-arm64`），旧包 `release-20261016-bd5379ba-kuerle`（linux/arm64，`images/his-agent-arm64.tar.gz`，旧包只重建过 qc-server 和 Web）。目标现场主机 **172.21.43.50**（arm64，另有 MinIO 主机 172.21.43.71:9000、账号 admin）。
- **包构建口径**：现场"最新包"不能在旧基线上增补——旧包基线 bd5379ba（10-16）之后 ETL/平台/初始化器/Web 都有实质变更，须按当前 master 重建**完整运行包**（app 四镜像；数据库/Redis 基础镜像可复用已验证的 ARM64 版）。包命名 `kuerle-arm64-<日期>-<gitsha>`（本轮 `20261106-11f8b3e3`）；验收 = 七镜像均 `aarch64` + `docker load` 回读 + gzip/SHA256。**坑：arm64 Web 构建首次被 npm 私有源鉴权拦截**，原因是构建命令没带仓库现有 npm 配置——复用本机已配置的只读 npm secret、不写进镜像/包。
- **网络断点（截至 2026-11-06）**：从 119.3.123.58 探测 172.21.43.50 的 22/2288/10081/80/8000 全超时，从 192.168.1.54 探测同样超时——**不是账号/密码问题，是跳板机没有到 172.21.43.0/24 的路由/VPN**。现场升级（换镜像、MinIO 配置、一键初始化核对）须先打通路由或提供中转机，打通前别再反复试 SSH。
- **Windows OpenSSH 传包陷阱**：`scp` 面对 Windows 目标路径会直接卡死（OpenSSH Windows 端对 `C:\` 风格路径不兼容）；改用 sftp 时**路径必须写成 `/C:/…` 或 `/D:/…` 形式**——写 `C:\` 兼容层路径小文件看似成功、长文件实测不落盘（617MB 包在 ~434MB 停滞）。大包分片上传先落 Windows，回读核对 SHA 再继续。

## 2026-11-06 库尔勒门诊/住院质控闭环与实现坑（现场已恢复）

Windows 跳板到 `172.21.43.50` 的 SSH 已恢复，不再沿用上面的暂时断点。后续库尔勒专项发布、线上切换、父子类型/模型生命周期排障、来源配置修复和技能触发入口统一见 技能 `qc-ai-offline-hospital-delivery`；实际运行基线见该技能的 `SKILL.md`，本节不再重复维护实现细节。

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

- **ETL 契约 env 随代码版本核对，旧“四键齐”不再充分**：保留 `ETL_VTE_ENABLED` / `REQUIRED_VTE_TABLES`（VTE 五表逗号串）/ `ETL_VTE_KEY_MODE=source_id`；2026-11-13 双语义修复还要求独立的 `ETL_VTE_SOURCE_CAMPUS_ID`。四种码域、错误做法与代码/配置配套发布规则统一见 技能 `qc-ai-inpatient-auto-qc`，不得沿用“只补 source tenant 即齐”或把 tenant 改成院区码的旧建议。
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

- **撤回原“1.54 发布脚本就是 HIS 199 发布链／152 为 Docker 链”的结论**：原记录未提供命令实际连接的集群证据，不能推出“199 不走 Jenkins”或直接执行默认 `kubectl set image -n prod`。场景、错误做法、实测证据及正确核查顺序统一见 技能 `dfhis-company-environment`（`references/company-environment/本地15.3预发布环境.md`「升级后仍命中旧包：集群身份与 Nacos 发现链」）；选择部署入口前先完成该核查。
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

