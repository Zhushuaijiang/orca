# Access And Runtime Unblocking

Use this reference when an approved verification path is blocked by credentials, shell access, a child-app mount, missing tooling, or a stale runtime. The objective is to change the hypothesis or evidence surface, not to loop on the same failure.

## Bounded recovery loop

1. Write the exact failure and classify it as credential, permission, routing/proxy, mount/base-path, dependency/toolchain, data, or stale package.
2. Choose one safe fallback that tests a different hypothesis and record command, result, and next action.
3. Do not repeat the same deterministic command unchanged. After three materially different safe attempts, stop and report the exact gate and owner.

Never bypass a gate by inventing a password, brute-forcing, scraping tokens, disabling security broadly, modifying production data, or committing secrets.

## Credential source order

Use, in order:

1. Credentials already injected by DFHIS Setup, the current process, Orca environment configuration, or an approved secret store.
2. The matching company-environment reference and its approved read-only parameter/account lookup.
3. An existing authorized SSO/OAuth session or test account with the required application permission.
4. An approved read-only account/permission check by an administrator.
5. Ask the user or environment owner for the missing credential, permission, system, tenant, or site choice.

Use secrets only in the current process or ignored local input. Do not print them, store them in reports, or put them in command arguments that become durable logs.

## GitLab 域名网络失败：经授权的内网 IP 入口

GitLab 网络分类、授权 IP 验证、内存认证、显式推送和远端 SHA 回读统一使用 [gitlab-network-delivery](../../gitlab-network-delivery/SKILL.md)。本文件不重复维护命令副本；云效侧只负责在推送成功后更新服务端变更并纠正旧“未推送”评论。

## Online shell and local child app

- Keep the online shell as the shell. Trace its real menu, tab, `viewList`, qiankun container, and child registration before opening a child route.
- Resolve the actual child entry, `config.json`, HTML, hashed assets, and concrete route. Mount the local child only at the exact deployed path (for example `/apps/<app-code>/`) using a test-only interception or approved dev configuration.
- Verify that the browser requested the local entry and its assets, the container is visible and populated, the page route is concrete, and the loaded assets contain the target keywords or commit/package marker.
- A blank child, HTML returned as JavaScript (`Unexpected token '<'`), or a shell home page usually means wrong mount path, base URL, externals, or menu state. Fix that hypothesis and recapture evidence.
- Complete the real login and system/application selection. Token injection may help isolate an unrelated auth problem, but it is not integrated E2E proof.

## Tool fallbacks and cleanup

- Use the harness-selected Node/JDK/package manager before changing versions.
- Prefer an installed browser and a temporary isolated cache over adding browser dependencies to the product repository.
- If `psql`, `mysql`, Docker, or a vendor driver is missing, use an approved existing driver or temporary runtime for read-only checks; remove temporary files and do not add dependencies for one verification.
- Use a test shim only to isolate a known external dependency. Keep the real mount, route, and business assertions in the final pass.
- Stop temporary servers, close browser tabs/contexts, remove test overrides, release ports, and confirm the final browser is loading the intended package.

## Attempt ledger

Record a compact ledger with `failure`, `hypothesis`, `route/tool`, `result`, and `next owner/action`. This makes progress visible and prevents returning to an already disproved route. Final evidence must state environment, execution surface, target commit/package, and remaining limitations.

## Auxiliary-model discuss gate: generation budget（60s 常量 → 300s 总预算）

场景：runtime claim 强制的 `ORCA auxiliary discuss` 编码门禁被环境阻塞（非需求歧义）。机器实测事实（2026-10-20；DFHIS-32799/32800/32806/32808/32809/32816 六单同日复现；证据链样例 `~/workspace/yunxiao/DFHIS-32800/REQUIREMENT_DISCUSSION_ATTEMPTS.md`）：

- `--worktree current` 在会话 cwd 非 Orca 受管 worktree（如需求归档目录）时报 `selector_not_found`；从 `ORCA worktree list --json` 取完整 selector 替换——HIS 多仓根目录为 `id:3cac58b3-bd89-450f-b3c7-dc88bc7f320b::/Users/jianzhu/workspace/code/dongfang/his`，云效 todo pool 会话 cwd（yunxiao 归档工作区，注册为 folder repo `id:16681899-06ff-4962-99f1-792426bb39d6`）为 `path:/Users/jianzhu/workspace/yunxiao`。`path:<绝对路径>` 简写与 `id:<repo-id>::<绝对路径>` 等价（DFHIS-32881 实证，修正后 discuss 被受理）。todo pool claim 模板第 2 步硬编码 `--worktree current`，普通终端领取后首轮必踩——直接替换成 `path:` selector 重试即可，不算门禁失败。
- **新建需求 worktree 的 selector 用 `name:<显示名>`（2026-10-27 DFHIS-32880 实证）**：`orca worktree create` 新建的隔离 worktree 不出现在 `worktree list --json`（列表截断 200 条时更难找），`path:<嵌套worktree>` 报 `selector_not_found`；直接 `--worktree "name:<显示名>"` 派发给 `auxiliary run implementation/testing` 成功（dispatch 回执里解析为 `workspace:<uuid>`）。discuss 门禁仍在已注册父工作区（如 `id:16681899-...::/Users/jianzhu/workspace/yunxiao`）上跑，prompt-file 里写死 worktree 路径。
- **`orchestration check` 落盘文件是 JSONL 不是单 JSON**：等待结算期间每 15s 追加一行 `{"_keepalive":true,...}` 心跳，最终结果在末行；整文件 `json.load` 必报 `Extra data: line 2 column 1`。解析用逐行 `json.loads`（跳过 `_keepalive` 行取末个非心跳对象），或先 `tail -1`。
- **`This auxiliary task is already running in this workspace` = 工作区锁被并行会话占用，不是本会话残留（2026-10-27 DFHIS-32852 实证）**：同机另一个会话（当时 DFHIS-32908）正在用同一个 folder selector 跑 discuss，本会话重跑 discuss 时即被拒，同一回执反复出现。`orca auxiliary status` 不存在（回 `Unknown command: auxiliary status`），`pgrep` 只能看到对方的 `auxiliary discuss` 进程，没有本地锁文件可清——别在"找残留锁"上耗轮次。解法是换锁域：在 folder 工作区 cwd 执行 `ORCA worktree create --name DFHIS-XXXXX --json`，回执给出子工作区 `id:<repo>::<path>::workspace:<uuid>`（displayName 即需求号），用它作 `--worktree` 继续 discuss/派发（同机同目录、独立 workspace 实例），换后 discuss 正常受理。锁粒度看上去是整个 workspace 实例、不分任务类型，但仅 discuss 侧实证；需求隔离 worktree 存在时优先用它派发。更轻的替代锁域（2026-10-29 DFHIS-32948 实证）：需求代码本就在另一个已注册工作区时，`--worktree` 直接换成该 selector（如 HIS 多仓根 `id:3cac58b3-…::/Users/jianzhu/workspace/code/dongfang/his`）重跑即被受理，不必新建子工作区；失败回执先留档（`evidence_discuss_r1_busy.json`）再切换。且锁占用是瞬态的：约 5 分钟后在同一被占 selector（`path:/Users/jianzhu/workspace/yunxiao`）上 `run implementation` 派发一次成功（对方 discuss 已结束或 run 类不撞锁，未分辨），后续派发可先回原 selector 试一次。
- **轮询必须对非终态批次也 `--ack`，且轮询命令禁加 `--types` 类型过滤**：`orchestration check` 的消息按 FIFO 批次投递，heartbeat 批次不 ACK，后面的 `worker_done` 永远不出现（症状是 worker 明明还活着、轮询却长时间零进展）。循环结构：`check --wait` → 命中 `worker_done`/`escalation`/`question` 则落盘退出 → 否则对 `deliveryId` 补 `check --ack` 再继续。只 ACK 终态是实施阶段停摆的常见根因（DFHIS-32852 实测修正后正常收到结算）。`--types` 过滤是同一死锁的第二触发器：过滤会把队头不匹配的投递直接滤掉不返回，想 ACK 也拿不到 deliveryId，队列同样卡死（DFHIS-32913 v1 轮询脚本 `--wait --types` 实测死锁，去掉 `--types` 后正常）——轮询脚本不加 `--types`，所有队头投递返回、在脚本里按类型分流。
- **`--ack` 收的是批次级 `result.deliveryId`（`delivery_xxx`），不是消息 id（`msg_xxx`）**：传消息 id 静默无效（不报错、批次不消失），旧批次永远卡在收件箱，轮询脚本首轮就 grep 到上一笔 dispatch 迟到的 `worker_done` 误判结算（DFHIS-32939 实证）。同 run 先后派发 implementation/testing 时，**终态判定必须绑定目标 dispatchId**（payload 里 `dispatchId":"ctx_xxx"` 匹配再落盘退出），首个 `worker_done` 可能是前一个任务的迟到结算；每轮 check 取 `result.deliveryId` 整批 ack 后再继续。另：`--prompt-file` 与输出重定向一律用绝对路径——orchestration 命令的 cwd 可能停在需求 worktree，相对路径轻则 ENOENT、重则把回执文件写进 worktree 污染 git status（DFHIS-32939 实证）。
- `--primary-agent claude-agent-teams`（claim 给定值）在 2026-10-20 旧版 Orca 上被直接拒绝（`research: Choose a supported default auxiliary agent.`），当时可用值是 `claude`。**2026-10-27 DFHIS-32880 实证已修复**：`claude-agent-teams` 在 discuss / run implementation / run testing 全链路直接可用（四阶段实际执行映射 claude/sonnet，`fallbackUsed=false`），claim 原值照用即可；仅当再报 "Choose a supported default auxiliary agent" 才降级 `claude`。此类 flag 适配属环境适配、不改命令语义：记录后照做，不必询问。
- `Generation timed out after 60s` 是固定的单次生成输出预算，与输入大小/路由无关：小提示探针（`auxiliary run research` 限定 ≤150 字输出）秒级返回证明路由存活，而任何实质性需求分析（输入压到 2.2 KB 仍超时）必然超 60s。**在 60 秒常量时代**压缩输入是死路，不要为其烧重试次数；并行 agent 会话共用同一路由会进一步压低成功率。`orca-data.json` 无 timeout 键可调，`run decomposition` 同样间歇撞此上限。

- **300 秒预算生效后的口径（2026-10-22 DFHIS-32858 实测）**：整份讨论输入仍会吃满 300 秒、在 research 阶段超时；**压缩后的结构化输入可以跑完并返回真实业务结论**（该单压缩后得到 `needs_clarification` 与三项待决口径），所以"压缩输入是死路"只在 60 秒常量时代成立。当前做法：把输入压到「精简需求 + 业务意图 + 代码证据 + 约束 + 待决问题」后重试；若运行结束但结果无法解析为 JSON（长输出被截断），补"只输出单个 JSON 对象、不加代码围栏、限制每阶段字数"后重试一次，仍失败才回退默认模型合并评审。
- **压缩输入也拦不住"中途单阶段超时"（2026-10-25 DFHIS-32884 实测）**：结构化讨论输入下，整场四阶段 `auxiliary discuss` 仍可在中途报 `architecture: Generation timed out after 300s.`——300 秒预算对单个复杂阶段仍可能不够，不是输入没压好。退路阶梯在「补输出约束重试」与「默认模型回退」之间加一档：**同一输入、同一 selector 改跑单阶段 `ORCA auxiliary run decomposition --prompt-file … --json`**；32884 实测成功返回可用回执（实际执行 claude/sonnet，无降级），单阶段也失败才回退默认模型合并评审。
- **waiter 超时零消息且 `orchestration check` 连 result 都读不到时，先查主应用进程，不要按 worker 故障处置（2026-11-01 DFHIS-32964 实证）**：implementation worker 派发后 30 分钟 waiter 零消息，`check` 输出连运行时元数据都缺失——`ORCA status --json` 显示 `app.running:false / runtime:not_running`，即 Orca 主应用在 worker 执行期间退出；`pgrep -fl Orca.app` 见 claude-teams worker 子进程仍存活并把活干完。**主应用崩溃 ≠ worker 死亡**：此时 takeover/stop/send 指令根本发不出去（通道宿主已死），不要误判配额或 worker 卡死而接管或重派；`open -a Orca`（或 `ORCA open`）重启主应用即可恢复结算通道，worker 照常 `worker_done`（本例 succeeded，产物完好：修复+单测+构建+本地提交全在 worktree）。注意 `open -a` 后 status 可能连续几十秒仍报 not_running，恢复的确认信号是 `orchestration check` 重新可读并出现积压消息（含 worker_done），不要在 status 未翻转时误判重启失败而反复拉起或转人工接管。
- **429 takeover `failed` 结算后，先盘点 worker 遗留的未提交工作再接管（2026-11-01 DFHIS-32969 实证）**：worker 在配额中断前后可能已留下有效产物——补强过的 spec（未提交）、重试间隙跑完的 `dist/` 新鲜构建、被 `build/version.js` 回写的 `public/config.json`。接管者按"先盘点后处置"：`git status` 列未预期改动 → 逐项核实归属（dev server/构建进程可能还在跑，别把别的需求残留 dev server 当本需求的）→ **亲自重跑 worker 留下的 spec 验证**（本例 10/10 过）→ 验证通过则并入提交（amend 成单提交）→ 还原被构建回写的 `config.json`。不要把工作区未预期改动当污染整体回滚，丢掉 worker 已完成且已验证的工作；也不要不经验证直接采信 worker 的测试结论。
- **配额死亡 worker 被用户「/model 切模型 + 继续」复活后：先审计再动手，修复已被接管者提交就不重做；dispatch 已结算时 worker_done 拒收即终态（2026-11-05 DFHIS-33062 实证）**：worker 进场即死于周/月配额 429（报文体 `[1310] 您已达到每周/每月使用上限，限额将于 … 重置`——非瞬时限流、终端 read 不会再变活），协调者按上行 429 takeover 规则已实施+提交（修复+测试资产同一提交）并结算 dispatch；约 2 小时后用户复活了这条死亡会话。复活 worker 不做状态审计会重做同一修复、与接管者提交产生重复/冲突 diff。正确动作：`git log` 读 HEAD（接管者可能已按同一任务书落盘修复+测试资产）→ `git status/diff` → 重跑任务书验收测试复核；确认修复已存在就**不重新应用**，只按"复核"口径出证据（回归测试含修复前基线红例、如实写"本次未新增任何改动、未 commit/push"）。此状态下发 `worker_done` 必被 **"dispatch 已结算"拒收**——终态，不重试 send、不补交代码，收到拒收即优雅结束（证据文件留在原路径即可被协调者读到）。
- **主应用死亡后 `open -a Orca` 拉起即退时，先查旧版残留 Helper 是否仍占 daemon 角色（2026-11-01 DFHIS-32974 实证）**：新实例启动扫描后 `self_tree_kill` 自行退出、status 连续 `running:false`，根因是 rc.10 时代的旧版 Orca Helper（已运行 1 天 22 小时）仍占着 daemon 角色。处置：`pgrep` 找出占 daemon 角色的旧 Helper 与孤儿 crashpad，**只杀这两个 Orca 自家残留，不动仍存活的 claude-teams 会话子进程**（可能属于其他在跑需求），再拉起应用并以 runtime ready 确认恢复。未结算 dispatch 的处置三件套：宿主停机时长 + `worker-read` 转录为空 + worktree 零落盘 = worker 从未执行 → 按 `outcome_unknown` 取证后 `worker-stop`，再 `worker-start --task <taskId> --retry-of <旧dispatchId>` 重派同一 spec（新 dispatch 无半成品合并风险）。
- **structured worker 会话空转：input_accepted ≠ 在执行，化身终端空闲空提示符即死证（2026-11-01 DFHIS-32974 实证）**：dispatch 回执 input_accepted / 状态 ready，但 15+15 分钟两轮监督窗 worktree 与 evidence 零落盘。深挖链路：运行时记录显示 worker 会话进程"启动即退出"；会话化身标题为任务名的终端（如 "DFHIS-32974 住院草药发药卡顿"），自某时刻起空闲于 `❯` 空提示符、零转录、无 worker_done。这与「无声卡死先 send 唤醒」（stage 停 input_accepted 但进程活着、send 可达）不同：空转是会话从未真正跑起来，send 与再重派均无效（实测二次 `--retry-of` 新化身同样空转、terminal 裸跑 claude CLI 被权限分类器拒）。同机有并行需求会话时，读终端内容确认归属再处置，避免双头驱动。正确收口：`worker-stop` 空转 dispatch → 判定本机 worker 会话通道当日不可用 → 按回退规则由主 agent 自行实施+验证+交付（任务书与验收口径不变，`REQUIREMENT_DISCUSSION`/Run 记录如实写明实际执行者，不伪造 auxiliary worker 执行记录）；discuss/generation 通道通常仍正常，不必一并回退。
- **worker 长会话 API 400 中断：按"已写部分"接尸，派恢复 worker 只收尾，不接管续作（2026-11-03 {{SERIAL_mwpipdl}} 传染病报卡实证）**：worker 跑到 448 条消息时报 API 400 中断（`OpenCode Go … tool_reference requires a native Anthropic Messages target` 族，上下文溢出/透传类，非业务失败）——这是编排 worker 中断的第四类，处置分流：429 配额先 terminal read 判活（见 §429 接管条）、Orca 主应用死亡只重启主应用（§"waiter 超时零消息"条）、`input_accepted` 空转是从未跑起来直接 stop 换通道（§"structured worker 会话空转"条），而**会话层 400 是"该 worker 会话已写不下"且无恢复手段，勿再 send/追问/接管续作**。正确接尸：先 `get_work_item` 回读云效线上真实完成边界（本例：交付评论已发且 37 例单测/生产构建/5 场景实测完整有据，但截图未确认上传、客户端变更字段未回写、状态未流转），把核验结果转写成恢复任务书——"已完成勿重做"清单 + 精准收尾清单，自包含引用完整归档（原 worker 已终断不可续作）；**云效评论遵守单次写纪律不重发**，只补附件直传/字段回写/状态流转；派发前先修正任务书里的仓路径笔误（DFHIS-33011 与 {{SERIAL_mwpipdl}} 混写），能用 repo id 则直指 repo id（不依赖 path 选择器拼写）。恢复 worker `worker_done` 后逐项回读核验（本例闭环：5 截图 5/5 直传补齐、字段回写活跃、流转开发测试并交接在职开发）。同 transcript 末段主会话自身首次受撞同型 400——该错误族可能同时出现在 worker 长会话与主会话末段，勿误判为业务失败或要求重发。同日第二例（息县 MDT3 验收 worker DFHIS-33012，~3 小时长会话后死于同款 400）证实此形态当日常态复发：恢复 worker 按新会话命名（如 `-r2`）接力已有验收证据、不重复已通过用例，恢复任务书预置"证据接力清单"可显著降低重派成本。

正确做法（命中此模式时；2026-10-20 DFHIS-32816 用户纠正后修订，旧版"置 `blocked` 停工、向用户呈三选一"作废）：一次小探针（证路由存活）→ 真实 discuss 最多再跑两次 → **直接回退默认/当前模型继续，不置 `blocked`、不停工、不向用户请示**，编码/推送/云效回写照常推进。回退正本规则即为本段（原 `orca-auto-routing` 的「未配置辅助模型时使用默认模型」节已被上游 Orca 托管占位覆盖、不再存在，2026-11-20 核实）：基础设施类失败（`selector_not_found` / 不支持默认 agent / `Generation timed out after 60s`）不属于 claim 门禁所指的"业务分歧或证据缺口"，回退优先于 claim 模板字面门禁。回退时由主 Agent 默认模型以**单个**合并多角色评审完成研究/架构/评审/拆解（不要按讨论四阶段开 4 个并行 agent），归档实际执行模型与回退原因；`REQUIREMENT_DISCUSSION.json` 原样保留最后一次失败回执，`REQUIREMENT_DISCUSSION_ATTEMPTS.md` 记适配后命令、尝试台账与根因；替代结果带 honesty note 如实标注来源，禁止伪装 CLI 输出。用户已两次授权此回退（DFHIS-32799「全部使用当前模型处理」、DFHIS-32816「没有配置使用默认模型呢？」），无需再问；更快路由/更高超时的根因配置作为非阻塞事项提请用户跟进，不阻塞也不推迟回退。任何情况下不得伪造 `ready_to_build`——无真实未决业务/技术阻塞才可继续编码，真实业务决策缺口仍须问用户。用户显式要求重试或指定辅助模型时遵从该指令；若做间隔重试，必须用 Monitor/until-loop 或 `run_in_background` 实现——harness 会拦截前台 `sleep N; cat` 链。

### discuss 反复判 needs_clarification：按证据闭合，不要每轮重跑（2026-10-27 DFHIS-32865 五轮实证）

场景：`auxiliary discuss` 能正常返回，但 R1/R3/R4 连续判 `needs_clarification`。新增阻塞项大多不是业务分歧，而是可用代码/数据库证据闭合的技术事实（枚举域、DTO 字段类型、调用链、下游 `isNull/isEmpty` 等价性、既有按钮权限可见性）。

- **错误做法**：原样重跑同一份输入；把纯技术缺口当业务问题抛给用户；让模型以「需求没写」为由持续判非 ready。
- **正确做法**：每轮 prompt 附编号证据 `E1..En` 与已裁决项 `D1..Dn`，并写明「业务取舍已由用户裁决，不得再以需求未规定为由判非 `ready_to_build`」；只有截图标注含义、存量数据是否订正、混合勾选反馈这类真正业务分歧才用 AskUserQuestion 让用户裁决。DFHIS-32865 按此在 R5 拿到 `ready_to_build`（E1-E10 证据 + 三项用户裁决）。
- **每阶段强制只输出 JSON**：R2 因 research 阶段输出 markdown 标题（`## research...`）整轮失败，回执 `Unexpected token '#', "## researc"... is not valid JSON`；在 prompt 末尾给每阶段 schema（如 `{"stage":"research","risks":[],"gaps":[]}`、`{"stage":"architecture",...}`）后稳定通过。zod 校验失败 `plan[10] Too small`（R1 attempt1）属同类输出长度/格式问题，补约束后重跑可恢复，不必回退默认模型。
- 每次尝试的原始回执保留为 `evidence_discuss_attemptN.json`，命令、状态与闭合证据汇总到 `REQUIREMENT_DISCUSSION_ATTEMPTS.md`。

### 60 秒上限的真实来源与永久修复（2026-10-22，DFHIS-32847 源码实证）

上文"`orca-data.json` 无 timeout 键可调"只说明**没有配置项**，不等于不可修：`60_000` 是 Orca 源码里写死的常量，辅助任务复用了 source-control（提交信息）文本生成的执行器。

- **调用链**：`src/main/text-generation/source-control-generation-limits.ts`（60 秒常量）→ `source-control-generation-executor.ts`（本地/远程两端定时器、`target.execute`、超时文案共用同一值）→ `src/main/runtime/runtime-auxiliary-generation.ts` 与 `src/main/runtime/rpc/methods/auxiliary-generation.ts`（RPC 层）→ `src/cli/handlers/auxiliary.ts` / `auxiliary-discussion.ts`（CLI 层）。
- **外层 CLI 等待救不了**：`auxiliary.ts` 调 `auxiliary.generate` 时传的是 `{ timeoutMs: 180_000 }`，但内层 generation 仍先在 60 秒终止——所以"CLI 明明等 180 秒却报 60 秒超时"是预期现象，不是配置没生效。
- **换路由/换模型也救不了**：改用当前模型 `custom-local:codex/gpt-6.1-sol` 后四阶段同样撞 60 秒；上限在执行器层，与 `--primary-agent` 无关。四阶段实测进程耗时约 43 / 45 秒，贴近上限但并非"必然超 60 秒"——上条"任何实质分析必然超时"应读作"常在 40–60 秒区间，复杂阶段被截断"，超时里还含启动、排队开销。
- **永久修复形态**（2026-10-22 已写入 Orca 源码 `~/workspace/code/git/orca`，尚未验证）：新增 `src/shared/auxiliary-generation-timing.ts`（`AUXILIARY_GENERATION_TIMEOUT_MS = 300_000`、`AUXILIARY_GENERATION_REQUEST_TIMEOUT_MS = 360_000`）；辅助任务显式传较长**整次生成总预算**，fallback 模型与 retry 只花剩余时间（否则单次改长仍会被多次尝试叠加超时）；本地/远程执行与 CLI 等待同步改用共享常量；提交信息生成与模型发现保留 60 秒，不改公共旧常量。
- **开放环状态（2026-10-22 复核）**：该修复已在本机 Orca 生效——DFHIS-32858 的 discuss 不再死于 60 秒，而是按 300 秒总预算运行并最终返回 `ready_to_build`；剩余问题是超大输入仍会吃满预算、长输出偶发 JSON 解析失败（处理口径见上节）。若再看到 "Generation timed out after 60s" 文案，先确认当前安装版本是否回退到旧执行器，不要直接按输入大小归因。

**用户口径**：用户问"这个 60 秒上限合理吗 / 为什么总是触发"时，是在要求**修根因**，不是要再听一遍解释。此时不要再交付本地 5 分钟执行器、改路由、压输入这类绕过方案当作结论；先定位源码常量、给永久修复，绕过只作为临时不阻塞手段并明确标注"正式 CLI 仍未修"。
