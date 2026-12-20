# 3199 / DF-5178 镜像发布流程

适用于“发布最新镜像到3199”“5.178也更新”“两套环境同步发布”。这是宿主机上分容器部署的流程；生产8001/3002、ARM单容器、新医院首次部署及桌面安装包分别按其专项流程处理。**只执行用户指定的目标环境**。两边均授权时逐站完成并分别回报，不把199的数据库、医院、模型、密钥或运行配置复制给178。

流程依据为2026-10-30已完成的3199与178发布。通用步骤如下；容器名是环境识别提示，镜像/网络/端口/数据库/源码基线始终现场核验。

## 1. 确定交付版本与受影响服务

- 读取仓库指令、`git status`、remote、已推送分支；qc-ai通常在master，remote以实查为准，旧origin可能是本地迁移bundle。
- 固定一个已提交、已推送的40位源码提交，保存它与运行镜像身份的对应关系。远端在发布中推进时，完成当前固定版本或重新开始新版本构建；不混用两次提交的文件。
- 由相对**已验证运行程序基线**的改动确定API/Web/platform/ETL/worker。前端新增接口所需的后端依赖也要进入清单；不能只取聊天中最后一次提交。
- 工作区含别人的WIP时从`git show`/干净checkout取提交内容。不要reset、整仓暂存或把dirty树当已提交构建。
- API/worker共享代码或引擎材料有变化时，考虑两个执行进程；引擎摘要改变的发布须在已有维护机制下暂停提交与消费者，待两端新代码和摘要一致后再恢复；不能在新API与旧worker并存期间接新批次。引擎摘要覆盖文件及新增import闭包必须完整。无该类变化可保留worker，但仍核摘要兼容性。平台、ETL没有变更则保留现版本。
- 数据库/源视图迁移是独立交付项。普通镜像发布不自动重跑旧迁移或全量ETL；本次明确授权且确实缺失时才按对应迁移流程验证和执行。

## 2. 连接与现场快照

| 目标 | 起始识别线索 | 特有处理 |
|---|---|---|
| 3199 | 192.168.1.54，`qc199-pg-*`、`qc199-mcp-transparent-platform` | 绝不动同机生产`qc-server/qc-web`与8001/3002；API可能仅容器内部8000 |
| DF-5178 | 192.168.5.178，`qc-ai-qc-server-1/qc-web-1/qc-batch-worker-1/etl-1/platform-server-1` | 通常`qc-ai_backend`动态IPAM；以实时容器和Compose文件为准 |

优先使用当前主机已有SSH配置/身份并核host key。3199无本机直连部署密钥时，已验证通道是`hermes-prod`（1.10）→root@1.54。178优先已有密钥或ControlMaster；用户已经提供的连接凭据可按其授权使用一次交互认证并复用短时control socket，不再索要超级用户、不把凭据写进skill/命令行参数/包。不要固定密码或关闭host-key验证；不要为了发布擅自安装新登录密钥。

每站新建独立release目录，mode0700。保存完整`docker inspect`、原镜像ID/tag/architecture/layers、Config/HostConfig/Mounts、网络别名、端口、启动命令、运行UID、Compose文件与当前入口。原始Env/inspect/数据库备份只存该站root-only文件，不回显、不随证据打包。另存可回传的脱敏inventory。

- 实际数据库从API运行配置和网络解析确定；199的旧`medqc-postgres17`不是3199当前库。快照含API、worker、Web、platform、ETL及实际PG/Redis身份；未选择更新的列入保护集合。
- 临停前核`qc_batch_job`的queued/running/pausing/cancelling及`qc_batch_item`的running均为0。忙则继续独立准备、等任务终态后再核，不杀批次。
- `command -v python3`返回路径也可能断链，实际试跑。无可用宿主Python时，用已核验的本机不可变Python镜像作一次性运维解释器，不安装/替换宿主系统Python。
- 运维容器需要调用Docker时，先在宿主`command -v docker`。178本次路径是`/usr/local/bin/docker`；不能猜`/usr/bin/docker`，bind不存在源会创建目录并导致Permission denied。使用`--mount type=bind`可让源不存在时直接失败。只挂实际Docker二进制、socket和release根；此模式拥有Docker管理权限，仅执行审阅过的本技能操作。

## 3. 暂存与构建（停服务前完成）

`scripts/stage_sources.py`可将固定提交中的运行文件复制到新目录并生成tar/SHA清单，**不读取脏树文件字节**：

```bash
python3 /ABS_SKILL/scripts/stage_sources.py \
  --repo /ABS_REPO --ref RESOLVED_COMMIT --baseline VERIFIED_RUNNING_COMMIT \
  --root qc-server/app --out /NEW_RELEASE/source-stage
```

不知道运行源码基线时，先用运行Python比较不可变镜像代码对象、构造审阅后的仓库路径JSON清单，再用`--file-list`代替`--baseline`。不要从tag名猜基线。删除/重命名不能只COPY新增文件，脚本会阻止删除，需单独列出删除审查并使其成为可回滚构建的一部分。引擎整套闭包可通过显式清单补全。

- API：以**该站当前不可变镜像ID**为FROM，overlay白名单运行文件。运行镜像已有gitignore内知识包/规则/资料，全量从干净checkout构建会丢这些内容。依赖变更须另做运行依赖审查；纯文件overlay不能掩盖依赖缺失。
- Docker context先设严格白名单：仅source/build/Dockerfile及本次必要受审材料。不要把同目录的Env、inspect、DB dump、连接文件送进context。
- 在目标Python minor中编译并验证代码对象，再使程序普通运行UID可读/可遍历（a+rX）。**qc-server overlay 不得删除目标`.py`强行做成sourceless**（2026-11-11 W61实证）：FastAPI/Pydantic的`get_type_hints`与字符串注解反射会读取源码，删源码会导致启动或运行期失败。直接COPY保留`.py`，让Python按source mtime/size失效旧`.pyc`；不要沿用“compileall后删除全部`.py`”的旧配方。其他服务只有已确认运行时不依赖源码反射才可使用sourceless方案。检查**全部程序文件**可读，不只health import到的模块。Mac Python不能替代Linux目标Python。
- 对候选镜像：白名单文件的源码/暂存/tar成员SHA一致；其`.pyc`与源码编译代码对象相等；其余程序文件摘要不变。`scripts/verify_code_objects.py`在目标Python中做该比较，不用marshal序列化字节判等（frozenset顺序受哈希随机化影响）。
- 同minor API/worker共享引擎使用**一份canonical pyc**，从API镜像COPY到worker或由API候选派生worker，保留worker自身Entrypoint/Cmd/heartbeat健康检查。不要分别编译后只比较源码。
- Web在固定提交的干净目录完成相关测试、typecheck、build与SDK/bundle合同。重用上次已验证build须证明Web源码/依赖锁定/配置未变。发布加新hash资产及新入口，保留旧资产、50x.html、demo页和已核实的增量重定向，避免仍打开的页面失效。
- Web从本站现容器保存runtime-config.js，并用该站启动hook在容器每次启动时恢复相同字节；复制静态文件一次不够，entrypoint可能重写它。不要把199医院/模型/客户端配置带入178。
- platform/ETL只在本次有变更时更新，并保留现有种子/知识/模型/文件数据策略。层数将尽时合并COPY/RUN或目标Python预编译单COPY；需要压平时按已有独立受控流程，绝不export运行过临床业务的容器。

## 4. 候选预检与冻结计划

1. 运行相关测试。涉及事务/锁/PG类型时用临时PG/Redis、内部网络、合成资料；不连接临床库跑测试。运行镜像无源码时，`inspect.getsource`类测试只挂同提交源码供检查，不修改产品镜像；模拟LLM传有效合成URL，避免空base_url导致假失败。
2. 候选在本站网络上做依赖、只读数据库、license/Redis/配置读取预检，无正式服务监听、不执行启动迁移/临床写操作。预检与运行候选镜像ID一致。
3. Entrypoint可能把PG参数写入PID1环境，`docker inspect.Config.Env`或fresh exec不等于实际运行环境。需要时在受保护进程内读取`/proc/1/environ`合并到root-only探针profile，不回显。孤立探针落到127.0.0.1:3308时先查此差异，不能改医院业务配置去迁就探针。
4. 记录候选镜像、源码、基线容器ID、测试、代码比对、profile及schema审查结果，形成有时效的preflight证据。冻结切换计划，不把一份站点计划改host后给另一站使用。
5. 用切换脚本时先读[切换计划合同](switch-plan.md)。默认dry-run只读本地计划，`--execute`仅在本次发布已授权且预检真实完成后运行；该开关不是要求用户重复确认。

## 5. 切换与失败恢复

`scripts/switch_containers.py`提供本次机制的参数化执行器：固定两站容器白名单、基线/镜像/预检绑定、站点锁、批次门禁、保留原Config/HostConfig、网络别名、健康门禁和反向回滚。它不构建、不做迁移、不替代业务验收；只接受引擎摘要保持不变的普通发布，引擎变化需单独的耦合维护切换。

```bash
python /ABS_SKILL/scripts/switch_containers.py /PRIVATE_RELEASE/switch-plan.json
python /ABS_SKILL/scripts/switch_containers.py /PRIVATE_RELEASE/switch-plan.json --execute
```

- before inspection与候选ID立即复验后，stop旧容器、rename到`.rollback-RELEASE_ID`、断开旧网络、创建新容器、恢复别名、start并验证。保留原Env、挂载、User、端口、安全/资源配置；不把image默认Env替代医院Env。
- **回滚记录先于stop/rename/create落盘**；即使create失败尚无new ID，也能重新接回并启动旧容器。Docker stop/start的304视为幂等成功。
- 不把inspect中的动态IPAddress强塞成IPv4Address。保留用户明确配置的IPAM，动态网络仍动态分配。178因此避免“user specified IP address is supported only when connecting to networks with user configured subnets”。
- API需`/health`和`/ready`200，Web需`/healthz`与两上游连通，worker/ETL需自身heartbeat健康。platform端口从真实进程/配置核实，不根据宿主端口猜。
- API/platform换IP后，Web也要重建或重启，使nginx更新DNS。仅容器内getent/wget通不能证明nginx已丢弃旧上游。
- 任一切换/候选健康失败：逆序停新容器并保留failed现场、恢复旧名/网络/进程、刷新Web DNS、验证旧服务健康；回滚不完整明确列出服务，停止后续发布。SSH进程意外中断时先查`switch-journal.json`及现场ID按相同步骤恢复，不能重跑整个切换覆盖旧回滚容器。不要删除旧容器/镜像。
- helper的站点锁只协调使用该流程的发布者；其他会话仍可能发布，所以业务验收后还须重新核镜像身份。

## 6. 运行与业务验收

- 当前容器ID/镜像tag和ID、程序代码对象、Web build入口和runtime-config、Env/挂载/别名、API与worker的engine_revision均与计划一致。保护集合ID/配置保持。
- 不继承代理误报：容器内probe或`curl --noproxy '*'`，证明API health/ready、Web healthz和通过nginx的两上游实际路径。
- 新请求字段/新增路由须真实HTTP验证，泛health或仅OpenAPI存在不足。认证探针复用受保护进程内已有合法身份和短期token，不能猜密码、打印token、伪造跨医院身份或把token写入浏览器存储。只输出计数/状态；负控确认无凭据被拒。
- 模型功能用该站自己的配置，以非患者目录元数据或合成内容完成一次调用。记录实际模型、分析项/匹配项/待确认项及耗时；不硬编码199的模型给178，不把一次样本时间当SLA。
- 配置预览验证前后快照一致；不要为“测通”自动应用真实模板默认、签名、HIS文书或评分。需要正式配置应用时按用户本次范围单独执行。
- 重新读取实际镜像ID。如果其他发布者覆盖了本次镜像，当前验收失去归因，不能报告本版本仍在线。

## 7. 持久化与可分发镜像包

- 写入该站Compose override，保留此前已验证的Env/secrets/source protocol/hospital/worker配置。新override通常只改本次服务镜像；`compose-current.sh config --quiet`通过。
- 既有运维入口须备份后指向新配置/新脚本，防止下一次按旧入口up退回旧镜像。不单凭临时recreate宣称发布持久化。
- 3199和178分别记录交付状态；另一站不因本次站点验收通过而自动算完成。给178交付镜像时保留该站配置；跨站只传程序/已审镜像材料。
- 主包合同为`qc-ai-image-release.v1`，**仅qc-server/platform-server/qc-web三镜像**；ETL和worker放`qc-ai-companion-images.v1`配套包。未更新的服务沿用并标注现有已验证镜像，不为凑版本重启。
- 主包tar.gz顶层为`qc-ai-image-release.json`和`images.tar`，manifest含contractVersion/version/createdAt/images[{service,image}]。Companion顶层为`companion-manifest.json`和`companions.tar`。使用唯一发布版本和tag，保存每个tag→实际image ID的映射。
- 每包生成SHA-256，`gzip -t`，`docker load`回读；用该站platform镜像的`app.image_release.read_manifest`验主包version和三服务合同。save/load前后复验tag绑定，不能load时无声覆盖另一个同tag版本。
- 不把整个release目录作为Docker context或压缩交付：包内不得有Env/inspect原件、连接文件、DB dump、运行临床缓存或私钥。回传仅选择脱敏证据；备份/秘密留该站root-only目录。

## 8. 最终回报与本流程的验证边界

报告每站独立的source commit、release version、实际服务image IDs、health/ready、业务调用结果、配置保留、是否应用迁移、镜像包路径/SHA、Compose入口与rollback位置。不把预览写成配置应用、模型阶段时间写成整次生成耗时、打包写成线上已切换、某站完成写成两站完成。线上站点切换与第6节业务验收全部通过后，立即按 `dingtalk-group-notify` 技能自动发送钉钉群发布通知（写明生效站点、版本号/镜像 tag 与核心更新内容，无需等待用户提醒；dry-run 或仅离线打包未上线时不发）。

本流程已在真实环境分别完成：3199源8b646c9e、178源b7e16d6b，发布记录在qc-ai仓库`artifacts/smart-defaults-20261029/REPORT.md`与`artifacts/df5178-smart-defaults-20261030/REPORT.md`。这些是案例证据，不是下次应复用的SHA、镜像或包路径。新增参数化helper由本包tests验证源码暂存、代码比对、越站拦截、部分创建失败/健康失败/写日志失败回滚。2026-10-30 已在3199执行一次真实 Web-only 切换（源码78b34b30、releaseId sidebar-78b34b30-20261030），验证preflight绑定、批次0/0、保护集合8服务、旧容器保留、Nginx认证正负控和Compose持久化；证据 qc-ai/artifacts/sidebar-3199-78b34b30。该实战只覆盖Web，不代表API/worker/ETL/platform及DF-5178路径均已实战验证；其他路径首次使用仍走全部门禁。
