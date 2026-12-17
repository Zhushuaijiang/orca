# Large-Scale Execution Playbook

全量基线（Mode B）在超大分母（如 HIS+qc-ai 的 68,447 条入口）上多 worker 并行放量时的运营规则。来源：2026-09-13 HIS+qc-ai 全量逆向并行执行（reverse-engineering/ continuation 状态为准）。

## 1. 非 git 仓库下用后台 Agent 舰队替代 orca worktree

场景：`his/code` 等工作区不是 git 仓库，`orca worktree create` 技术不可用。

- 错误做法：卡在 worktree 创建失败上，或退化为协调器串行亲自分析。
- 正确做法：用本 harness 的后台 Agent 舰队实现同等隔离：
  - 每 worker 独立上下文，按 queue.sqlite 的文件级互斥批次派发（批次互不重叠，天然防写冲突）。
  - worker 分析只读冻结基线 blob（不读漂移中的工作区文件）；产物按 job 写隔离目录 `reviews/business-queue/working/<job>/`。
  - 协调器只做派发、收验收、跑门禁，不亲自做业务分析。

## 2. 并行 worker 的阵亡模式鉴别：429 / 403 / 400 / 沙箱可见性 / 静默超时

收验收一律先看 result 与产物落盘，再决定补位动作。四种真阵亡 + 一种假失败的鉴别：

### 429 阵亡（速率限制）

场景：并行放量到 10~12 个 worker 时触发账户级速率限制，零星 worker 阵亡。

- 错误做法：把 task-notification 的 `status=completed` 当成功，不看 result 就推进准入流水。
- 阵亡特征（三者同时出现）：result 为 `API Error: Request rejected (429)`；`subagent_tokens=0`；working 目录无任何产物落盘。
- 正确做法：收验收先查上述特征；阵亡即补位重派（同批次、同 prompt 的新 agent）。阵亡是放量下的常态，收验收循环必须内建"收尸 + 补位"，并行度按账户承受能力调整（阶梯加压：每波 +2，429 阵亡率超 20% 回退一档）。

### 403 额度窗口阵亡（5-hour usage limit）

场景（2026-09-13 17:40~18:10 撞墙实测）：账户 5 小时额度窗口耗尽期间派出的 agent **全部**静默死亡（result 为 403 usage limit、0 token、无产物）。

- **403 通知 ≠ 无产物（batch-20 实测反例）**：10 个桶判定子代理已完成判定并被 SendMessage 续跑写盘，写盘成功后**最终回复**才撞 403——task-notification 的 result 全是 403 usage limit，但 10 个 /tmp 产物文件行数与预期完全一致、校验全过，直接续用零重派。鉴别次序：收到 403 通知**先 `wc -l` 核对每桶产物落盘**，产物完整即采信（403 打在收尾回复上）；只有产物缺失/行数不足才按阵亡处理。跳过这步直接按"403=无产物"补位重派 = 白白重判上千条。
- 错误做法：把 403 当 429 处理（降并发继续派，派多少死多少）；或额度恢复后按原节奏一次性齐派整波。
- 正确做法：403 到手即停派业务 agent（后台 shell 命令不受影响，可继续跑门禁/合并窗口收尾）；额度窗口重置后**先派 1 个探针 agent** 确认可用，再齐派整波；恢复时逐个清点撞墙期派出的僵尸批次，按阵亡补位重派，已落盘且校验完整的产物直接续用不重分析。

### 400 默认模型路由失效瞬死（非限流）

场景（2026-09-13 额度恢复后实测）：7 个作者 agent 派出即死，result 为 `400 [1211] 模型不存在`——Agent tool 未显式指定 model 时默认模型路由失效。

- 错误做法：把 400 当限流等待重试（越等越久），或当 prompt 问题反复改 prompt。
- 正确做法：鉴别特征——400 且**整波瞬死**（零星死是 429，整波死是路由/额度）= 模型路由问题；立即给 Agent tool 显式指定 model（如 sonnet）重派，立即复活。

**全路由 400 持续故障（2026-09-13 19:07 起实测 2h+）**：显式指定 sonnet/haiku/opus/inherit 全部 400 [1211] 模型不存在，仅主循环模型（glm 系）正常。处置：

- 自定义 agent def（`.claude/agents/<name>.md` 带 model 字段）写盘后**当次会话不生效**（报 agent not found），需重启会话才注册——别指望现场新建 agent 类型换路由。
- **首选破障通道：orca 独立终端舰队（2026-09-13 22:20 实测打通）**：Task 子代理全路由 400 持续 3h+ 时，改走 `orca terminal create --title X --command "cd <repo> && claude --dangerously-skip-permissions -p \"$(cat /tmp/term_prompts/<name>.txt)\"" --json`——独立终端会话走**主模型路由**（本体一直正常即证明此路由通），与 Agent tool 的子代理路由是两条独立通道。纪律：先派 1 个探针终端验证再批量补派；实测 7/7 P0 作者终端 ~10 分钟全部交付。**终端通道同样受 429[1302]**：20 并发齐派撞墙（22:22:53~22:33，13 批量终端阵亡 12）；改小波次 **≤4 个/波、~20s 间距**后零阵亡。部分终端 429 后 CLI 自动重试自愈并完成交付——收尸重派前先等重试窗口、核产物落盘，别把自愈中的终端当阵亡。**终端复核不写 queue.reviewer_task**（review-ready 转移未经队列记录），admit 双签校验时 reviewer 需人工补建/映射 task id，别被 NULL 卡住；2026-09-15 起批量线升级为**终端会话真实 task id 双签**（envelope session_id 去连字符，见 §15"终端双签完整先例"），不再人工补建占位映射。**批量建终端与不落盘 worker 的两个运维坑（2026-09-14 实测）**：(a) `orca terminal create --json` 输出的 zsh 解析失败时勿盲重跑创建命令——重跑会重复建号（实测 6 个复核建出 12 个终端），先修解析（或 `terminal read` 回读取 handle）再补建，事后核对终端总数、关闭重复 handle；(b) 对 cursor 仍在增长但产物长时间 0 行的批量终端 worker（真活、整批攒到最后一次性写盘的模式），先 SendMessage 干预改**增量落盘**——每判定完一批 entryId 立即追加 jsonl、卡住的大文件跳过先做其余条目——别等它 watchdog 阵亡或整批写盘失败再重派。
- 次选降级：可派子 agent 全部显式切换为本体正在用的可用模型；确实无路由可用时，把抽核/判定类工作**降级到协调器侧机械盲判 + 人工裁决**：正则规则判 own/defer/exclude（如 `@（Post|Get|Put|Delete|Request|Patch)Mapping` 邻近 ±6 行映射），盲纪律不破（裁决前不读原判定字段），降级方式与结果如实落盘成文档（samples/mech-adjudication-*.md 先例：24 个重判候选全为机械假阳性、14/14 弱尾原判正确）。终端通道判定口径可能与本体有系统偏差（先例：终端作者把纯 UI 本地 handler 判 exclude，本体机械规则判 own，31 条 exclude→own 翻判）——跨通道批次混排时抽核要覆盖口径差异。
- 周期探针（每 30 分钟）记录路由状态与撞墙时刻，恢复后再拉回舰队；等待期不空转刷错误。

### 第三通道：本体内联收割（2026-09-15 batch-36 实测，两条派发通道全断时产线不停）

场景：Agent 子代理全路由 400 复发（claude-type 探针也死、Agent tool 完全不可用），且 token 停摆期 orca 终端同样不可靠（§2 终端假活：停摆期派发的终端会话卡死既不死也不动）——batch-36 十二分片 worker 派不出去，1,781 条 pending 跨 736 文件组。协调器本体逐分片亲自判定（"本体顶工"先例：2026-09-13 用户破障指令明确"你本体直接续做批量处置……完全能干"）。

- 错误做法：通道故障时空等恢复；或把千余条 pending 押后到"通道恢复再说"；或对每条目单独 Read 源文件（往返爆炸）。
- 正确做法：
  - **写内联驱动脚本**（先例 `/tmp/snap36.py`，~40 行）：读 `work-<batch>/shard-NN.jsonl` 清单，对 dispositions checkpoint（该片 jsonl 已写行）求差集只打 pending；按 (repo,path) 分组、行号 −15/+40 窗口直接从冻结 blob（catalog.sqlite sha → `.cache/blobs/<sha前2>/<sha>.gz`）解压打印源码摘录到 stdout——一次 Bash 调用输出一个分片的全部待判组（按组号区间参数控制体量），不把条目数据搬进上下文、不受 Read 大文件限制。
  - 本体读摘录逐条判定，python heredoc 追加写该片 `dispositions/batch-36.sNN.jsonl`；终检同款三件套（行数、unique 数、entryId 集合与该片输入全等）。
  - **同时武装 cron 探针（~20 分钟、错峰如 `4,25,46 * * * *`）**：探针与重派 prompt 都**不带 model 参数**——探活的是"重派实际要用的那条路由"（继承主循环模型的默认路由；路由故障期显式指定 sonnet/haiku 反而必 400，见上节）。探针存活即按各片 checkpoint 状态重派剩余分片 worker 并 CronDelete 探针任务；仍 400 则一句话报"通道仍故障 + 内联进度分片号"继续内联。
  - **探针的退役看任务目的，不看指令字面（2026-09-15 收官实测）**：探针 cron 服务的产线目标完成后（batch-36/37 全部落账、无重派对象），即使建探针的指令原文只写"通道恢复才 CronDelete"，也应按目的已过时而退役——退役前做一次廉价实测探针拿到通道终态（本例仍 400[1211] 模型不存在），一句话结论 + 删 cron；别让失去服务对象的探针每 20 分钟空转烧轮次。
  - checkpoint 语义保证内联与舰队产物无缝衔接：同片既可本体续判也可恢复后重派 worker，已完成条目永不重判。

### 终端假活：state=running 但 cursor 冻结（token 停摆期卡死）

场景（2026-09-14 冲刺窗口实测）：16 个终端全部报 running，逐个命令验活发现 **5 个 cursor 冻结、零产出**（26a/27a/31/32/33——停摆期派发的终端会话被 token 限流卡死，既不死也不动，产物永不落盘）。

- 错误做法：把 `orca terminal` 的 running 状态当存活证据，等一个永不交付的终端；或按 429 阵亡口径整波重开（另外 10 个真活的被白白打断）。
- 正确做法：**终端活性看 cursor 增长，不看状态字段**——每终端两次 `orca terminal read --terminal <handle> --limit 1` 比对 cursor（或跨简报窗口对比 cursor 读数）：持续增长 = 活；cursor 冻结 + 产物未落盘 = 假活。停摆处置：关闭旧 handle、开**新 handle**（如 `bulk-26a→bulk-26a2`）重派同一批次 prompt；真活终端不动。与 §16 "任务状态 running ≠ 存活"（后台 shell 僵尸）同构，但发生在 orca 终端通道，验活手段是 cursor 而非 ps。多终端在飞时简报前逐个验活（"15/15 在飞且零阵亡"必须来自逐个命令实测，不是终端列表计数）。

### claude -p 终端 worker 的活性：会话 transcript 事件增长（batch-37 s02 僵尸实测，2026-09-15）

场景：`nohup claude -p` 派出的判定 worker（终端双签/分片收割同款通道）既没有 orca cursor 可看、也长时间零产物落盘。s02 分片 worker PID 存活 1:47+ 但零交付——按 `~/.claude/projects/<项目目录>/` 下 transcript mtime 定位各 worker 会话文件，读尾部发现**88 分钟零事件**：流式挂起僵尸（非 429、非额度），进程在但永不交付。

- 错误做法：以 PID 存活时长当健康证据干等（本例等了 88 分钟才介入）；或无法定位是哪个分片的 worker 就整波重派。
- 正确做法：多 worker 在飞时先按 transcript mtime 排序、读各会话首条 prompt 把 transcript **映射回分片号**，再逐个读尾部核最后事件时间戳——事件持续增长 = 活；长时间零事件 + 产物零行 = 僵尸，kill 后重派同分片并挂 watcher。与上条 orca 终端 cursor 验活同构，只是通道换成 claude CLI，验活手段是会话 transcript。

### watchdog 静默阵亡

场景：批量判定类 worker（低档位）长时间只读不写，600s 无输出被 watchdog 杀（batch-08 抽核者实测）。

- 错误做法：同 prompt 原样重派（大概率再次静默阵亡）。
- 正确做法：重派 prompt 内建节奏指令——先落盘分组清单/中间产物，再逐组回源判定，保持周期性写盘。

### 终端 handle 与投递纪律（2026-09-14 12-worker 重启窗口实测）

- **handle 必须用完整 UUID**：短 handle（如 `term_4a57b035`）会失效报 `terminal_handle_stale`；现役 handle 一律从 `orca terminal list | grep his/code` 现取，不用记忆/转录里的旧 handle。
- **Bash tool 的 shell 变量不跨调用持久——终端 create+send 必须同一次 Bash 调用内完成**（误投事故）：先 create 拿 handle、下一次调用再 send 时变量已丢，handle 落到错误终端——实测把批量 worker 的 prompt 发进了用户正在用的 OpenCode 终端（term_b825fae7，DFHIS-32047 会话）。善后口径：立即 `--interrupt`，核实零杂写落盘，把该会话停到可续跑状态，透明上报用户。正确做法：`h=$(orca terminal create --json | jq -r .handle) && orca terminal send --terminal "$h" --text "$(cat /tmp/term_prompts/X.txt)" --enter` 写在一个命令里。
- **worker 活性双指标**：disposition 产物文件的行数+mtime 为主证据；`orca terminal read` 状态 `exited` = CLI 静默死亡（可能 0 行产物）——关 handle、重派同批次 prompt，已落盘产物核 SHA 后续用，重派 prompt 加断点续跑说明（先查 working 目录已有产物再继续写，增量落盘）。

### 沙箱可见性故障（2026-09-13 第四窗口 ×2：w07/w19）

场景：worker 报告产物文件（author-analysis.json 等）不存在并据此 reject 或中断——w19 直接 REJECT；w07 的 Read 工具与沙箱 bash 反复报不存在但非沙箱 bash 可访问、重试后自行完成。协调器核实文件实际存在于磁盘。

- 错误做法：把复核者的 REJECT 当业务结论采纳，批次打回作者重做。
- 正确做法：协调器先亲自核实失败前提（`ls -l` 产物文件）；文件确实存在 = 沙箱可见性故障，作者产物无罪，重派复核即可。重派 prompt 内建 workaround：预先声明"该文件已确认存在于磁盘；若读不到绝对路径，先 cp 到 /tmp 再读，或用相对路径从项目根起读"。worker 侧遇间歇性读失败用重试策略绕过，并在产物环境备注中如实记录。

## 3. 双签流水与节奏

- 作者完成即派新鲜复核者（复核不排队）；复核者独立上下文、逐条回源核对（行号落在所指方法区间、SHA 对冻结 blob），对抗式复核是质量的主要来源。
- 每 30 分钟向用户发吞吐简报（在跑 worker 数、本小时归属增量、队列深度）代替逐批请示；worker 空闲超 5 分钟即派新批次。简报/裁决文档里的统计数字必须来自命令实测输出（batch-24 教训：凭记忆先写 own 1,410，实测 1,498，被迫回改文档）——先跑统计命令、抄输出，再落笔。
- 大批量装配用项目内已通用化的 `reverse-engineering/scripts/assemble_batch_admission.py`（异构 schema 归一、三类处置映射、claim 区间扩展），协调器不做业务判断。
- **装配必须作者忠实**（w19 返工事件）：装配启发式 `bucket_of` 只认作者显式 exclude 且理由为重复/扫描类的条目；不得把作者的 candidate 翻转为 excluded。w19 曾有 5 条 same-statement 重复被装配器翻转，与已双签复核的 54/3/0 口径分叉，处置是删除未渲染 bundle、按作者口径重装配重准入。装配器只做 schema 归一，不做业务重判。
- **复核证书 severity 只有 {info,warning} 两档**：写 `error` 级 finding 会被合同拒绝；确属重大问题在 detail 里说明，severity 仍填 warning。复核者产出若是 line/claim/evidence schema 的 defect/warn 结构，用 cert_findings mapper 归一（defect/warn→warning，target=`L{line} {claim截断}`，detail=evidence 截断），别让作者/复核者重写。
- **装配前校验作者方法穷尽**（w7-08 返工事件）：作者方法清单必须覆盖 entryDispositions 引用的**全部** methodId（含纯查询方法）；漏列在 ASSEMBLE 阶段才报 `no claim for <method>`。准入前程序化比对 `set(methods) ⊇ set(被引用)`，缺口直接补：在冻结源码 grep 声明行定位，结束行 = 下一个 `public` 声明行 − 1，补录的 businessResult 注明"作者清单未列，协调者按冻结源码补录声明行"。该硬性要求写进作者 brief（wave-8 brief #1 条）。

## 4. 处置与列账口径

- 只读 repository 调用被 writeRisk 误标的，按先例改归查询 FUNC 而非排除（先例台账已有数千条同类）。
- 深审发现 manifest 缺口（methodId 与行号所属方法错位、端点漏采）时不静默改数据：记入该批 openQuestions/remaining，由提取器统一补录。
- 机械分类/聚簇只是排批基础，formalDelta=0；正式归属变更只走"作者→独立复核→双签→准入→渲染→merged"流水，门禁（合同/结构/回归）全绿后才刷新 PROGRESS。
- 机械回收（行匹配/具名处理器解析）先小样本回源验证再全量计数。三类已证实的假阳性：定义行匹配到注释行（`//` 开头）、模板属性跨行导致入口行不是定义行、TS 类型声明被当方法（`submit: [value: ...]`）；修正后 8/8 抽验通过才扩大回收。
- **ServiceImpl 委托文件的 candidate/defer 边界**（p0-wave8-p0-danweiserviceimpl 作者口径先例，21 entry 全 candidate/0 defer）：入口为 service 对 repository 的委托调用（Spring Data save/saveAll/deleteAll 或自定义 repo 方法）时判 ownership-candidate——业务决策（序列取号、审计盖章、zuoFeiBz 置位、DTO 三分）与明确查询职能都在 service 层，任务口径"纯查询也归 candidate"；repository 层未冻结的 @Query/SQL 文本记 boundary.outOfScope 注记即可，**不因语句文本在未审层级而 defer**（defer 只留给本文件无业务落点、实质路由进未审层级的入口）。错误做法：见 SQL 文本在 DanWeiRepository 等未冻结文件就把整条 entry 推给 defer。配套观察：多条 entry 共享同一 methodId 但行号互异（如 saveGongHuoDw 六个写位点）是独立调用位点，非重复登记，不得据此 exclude；scanner 不登记 Spring Data 标准读（findAll/Example），自定义 repo 方法一律登记为 data-write-or-unknown/operation=unknown，作者按源码修正定性（unknown→R、作废分支 CU→U）。
- **反向扫描的范围契约**（wave-8 两次误 FAIL 裁决先例）：复核者反向扫描全文件写语句发现"分母之外的写"**不是** coverage 失败——反向扫描的对照全集是 entry-manifest.json 的分母条目；分母外语句属提取器覆盖缺口，记 info 级 extractor-gap 台账（由提取器统一补录），不计 coverageOk=false。复核 brief 里预先写明该边界，避免整批误打回（pharmacy-window 20 处、data-affinity 8 处 flag 实测全在分母之外，协调者核对行号 ∉ 分母后裁决重判，双双 pass）。

## 5. 合并窗口是排他串行点：门禁运行期间零准入

场景：结构审计单次计算 10 分钟以上（97% CPU），期间任何 job 的准入/渲染都在改 canonical。第一、二合并窗口各竞态失败一次（审计读到中间快照 → canonical-drift FAIL + work queue 未再生成 → 守恒 FAIL），均为时序竞态而非业务错误，重跑白白烧掉每个窗口 10+ 分钟。

- 错误做法：结构审计放后台跑，同时继续收批准入渲染"并行省时间"。
- 正确做法：合并窗口严格串行收尾，窗口内零准入：渲染全部（reviewed-functions → semantic-ownership → cross-cutting-docs → reverse-work-queue）→ stage 全部 merged → 重生成 work queue → 结构审计 → 回归 → 刷 PROGRESS。门禁之间另有 writer lock 互斥，回归被审计持锁拒绝时排队顺序重跑即可，不是错误。
- 衍生工件内嵌快照会过期：scaling-run units 内嵌 existingOwnership/输入指纹，归属增长后回归必挂；按 semantic-work-units → parallel-batches 顺序重生成再跑回归。语义归属 render 重写 reviewed-entry-ownership.jsonl 后，须重跑 scaling_run.py 刷新三段机器指纹（original-denominator-units / all-ui-action-units / file-exclusive-batches），否则 parallel_partition_adversarial 报 `Upstream input fingerprint drift`。
- **回归 testedInputs 是 ~35k 文件的字节哈希，含 tooling/ 目录**：门禁运行期间不仅零准入，协调器/agent 写 dispositions、简报等 tooling 工件同样 INVALIDATED evidenceStatus。回归只开在完全写入静默窗口；INVALIDATED 时查并发写时间线、静默窗口重跑即可，不是业务回归。
- 窗口节奏可从"攒够再开"改为**定时开**（每小时一次 cron，小批快合，缩短完成→入账延迟）；窗口内纪律不变：串行、零准入、合同+结构 PASS 且回归无 FAIL 才逐 job transition merged、才刷 PROGRESS。
- **admit 只在链启动前/链绿后——链飞行途中准入必致 canonical-drift（2026-09-15 链 h5 run3 实测）**：run3 的 render 阶段 11:32 复用 11:14 的 reviewed-functions checkpoint（复用此刻仍正确），13:11 把 batch-37 admit 进 accepted（此时 audit 正在 11:49~13:37 窗口内飞行）→ audit 重读 accepted proposals，37 FUNC + 71 ownership 不在 canonical → 唯一错误 `business-proposal-canonical-drift`，整链 FAIL 重跑 ~3h。机制：`pipeline_contracts.mjs` 把 proposals 目录（businessProposalInputs）纳入 reviewed-functions 的 inputs 指纹——admit 改变指纹，而 checkpoint 复用的渲染产物必然不含新准入内容。修复 = 直接重跑链（准入已改指纹，render checkpoint 自动失效重渲染，无需 --force）；预防 = admit 与链飞行互斥：要么链启动前 admit 完，要么等链绿后再 admit（已准入未渲染的批次由下一条链顺带渲染，admitted-not-yet-rendered 是合法中间态）。
- **phase inputs 的 `'.'` 指纹解析到 docs 树，不是仓库根（2026-09-15 实测确认）**：`resolveArtifact` 把 `'.'` 解析为 `path.resolve(context.docs, '.')`——链飞行期间往仓库写 scripts/、working/、tooling/ 不影响任何 phase 指纹，phase codeHash 只含该 phase 代码+imports（飞行期新增 scripts/audit_parallel.py 不影响在飞链），这是"链飞行期间可并行开发工具脚本"的依据；但 admitted proposals 落在 docs 树内——飞行期间 admit 就是写禁区（正是上一条竞态的机制解释）。别从"inputs 含 '.'"误推出"飞行期仓库只读"。

- **链中途 FAIL 后，已执行渲染阶段的产物保留且已入账——绿后数字不重放增量（2026-09-15 链 h5 run4→run5 实测）**：run4 在 contract-validation FAIL，但其前置 render 阶段已把 batch-37 落账（0/71 在队列、71/71 在 ownership、37/37 FUNC 在渲染产物）；run5 全绿后 status 数字一动不动，手册预写的 −71/+71 预期落空。错误做法：预期基准取"上次绿时刻"之后的实测（本例 14:47 测的已是 run4 渲染落账后的状态），或拿预写预期/旧口径数字对账（8,703 系 b37 双重计入的误算）。正确做法：预期增量的取样时点必须在"上一次渲染落账时刻"**之前**；链重跑绿后一律以当前命令实测数字为准，数字与预期不符时先查"增量是否早已被失败链的前置渲染阶段落账"，再怀疑队列/渲染机制。

## 6. enqueue 静默失败必须核验回执

场景：`business_queue.py enqueue --job --repo --path` 按 repo+path 精确匹配 plan_file，路径不符时不入队也不明显报错。本日两轮批量入队共 5 个 job 静默失败，直到渲染窗口才发现只有一个 job merged，整窗返工。

- 错误做法：`enqueue ... || echo "enqueue-exists"` 把失败输出当"已存在"；入队后不看回执直接推进渲染合并。
- 正确做法：repo/path 一律从该 job 的 `reviews/business-queue/working/<job>/entry-manifest.json` 读取（键为 `repo`/`file`，不手写路径）；以 enqueue 输出的 job id/state 为回执，确认 job 出现在队列后再进入渲染合并。

## 7. 合同校验死链：作者散文枚举被 markdown 链接化，呈现层定向修复

场景：作者散文写 `参数[名称](1/2/3)` 表示"名称参数取值 1/2/3"，渲染器按 markdown 链接渲染成指向不存在节点 `(1/2/3)` 的链接 → 合同校验 undefined-id ERROR（w07 批实测）。

- 错误做法：修改已准入的不可变提案（破坏准入不可变纪律），或让作者重写散文再走一遍双签。
- 正确做法：呈现层定向修复——在渲染器 `render_prose` 加规则：链接目标为纯数字/斜杠组合（枚举值散文）时不渲染为链接、做定向转义；指向真实节点 ID 的链接不受影响。修复后重跑合同校验即 PASS。
- **第二模式——worker prose 里的函数调用形态被解析为链接（2026-09-15 链 h5 run4 实测）**：worker 撰写的业务描述含 `apiMap[pageType](params)`，Markdown 把 `[…](…)` 解析为链接 `[pageType](params)` → 合同校验 4 条死链、目标全是 `params`。数据没错，是渲染层缺转义。修复同前例走呈现层：只在 .md 渲染时把构成链接形态的 `[…]?(` 括号对改全角（jsonl/canonical 原文不动，canonical 与 proposal 的一致性校验不受影响）。排障路径：合同错死链目标为普通标识符（非 FUNC/SRC/TBL id）→ 在渲染产物 grep 该目标字面量 → 回溯到 worker 判定的 reason/业务描述 prose 源行。

## 8. 队列 stage 状态机：转移前先查实际状态，批量 helper 不能假定齐整

场景（2026-09-13 第五合并窗口）：用 shell helper 对 7 个 job 连跑 `stage review-ready → accepted → merged`，因部分 job 实际还停留在 queued/accepted 等不齐整状态，helper 中途 Traceback 退出，队列留下混合状态（部分 merged、部分 queued、一个 accepted），逐个补跑才收尾。

- 状态机硬规则：`analysing` 必须同时带 `--task` 和 `--dispatch`（缺一报错，dispatch 用 `orca orchestration task-create` 先建 ctx）；`review-ready → merged` 非法，必须经 `accepted` 中间态。
- 错误做法：批量 stage 假定所有 job 处于同一前态，一条命令链跑到底。
- 正确做法：转移前先 `SELECT id,state FROM jobs` 查每个 job 实际状态，按各自当前态逐 job 补齐到目标态；helper 失败后先查残留状态再继续，不盲目重跑整条链。

## 9. 新建/改写 staging 脚本：entries>0 是硬回执，分母匹配键是 fileId 不是路径

场景（2026-09-13 wave-6 派发前）：新写 `scripts/stage_wave_batch.py` 按 `repo + 文件路径` 匹配分母 `function-entry-denominator.jsonl`，导出落盘但 entries=0——分母的键是 `repo` + `fileId`（SRC-xxx），根本没有 `file` 路径字段，匹配恒空。若未发现就把 14 个空 manifest 派给作者，整波白跑。

- 错误做法：脚本跑通（文件导出成功）就当 staging 完成，不核验 manifest 条目数。
- 正确做法：分母匹配用 `fileId`（经 catalog.sqlite 的 path→fileId 映射取键）；每个 working dir 落盘后立即核验 `entries > 0` 且条数与预期同量级，entries=0 一律视为静默失败先修脚本再派发。与 §6 enqueue 静默失败同一原则：任何批量脚本动作都要有可核验的回执。

## 10. 脚本运行环境：一律 `.venv/bin/python -B`

项目脚本依赖 tree_sitter 等装在 `reverse-engineering/.venv` 的包；用系统 python 直接跑会 ModuleNotFoundError。协调器所有 python 调用（business_queue、assemble、semantic_work_units、parallel_review_batches、stage_wave_batch）统一前缀 `.venv/bin/python -B`，且**写绝对路径**——Bash 工具 cd 到别处后相对前缀失效（batch-36 窗口实测踩坑）；只读 sqlite3 查询这类无依赖的才可用 `/usr/bin/python3`。

## 11. 派发前三重预检：bundle 存在性 / 全量归属（accepted+legacy）/ 源 sha

场景（2026-09-13 wave-6 重复派发事件）：queue.sqlite 在 04:15–05:48Z 被重复入队 14 个 job，文件与 wave-1 已 merged bundle 完全重叠（state/ledger 脱节，疑似压缩前入队未查 bundle）。14 个 wave-6 job 全量做完双签后才发现：12 个是精确重复（同源 sha、同 entry 集，净增量 0），2 个"疑似缺口"（w6-05 +4、w6-07 +48）经全量归属核查后也溶解——条目分别已被 legacy 专题和 accepted 作业归属。整波白跑，只剩复核者顺带发现的缺陷有价值。

- 错误做法：只看 queue.sqlite 里 job 处于 queued 就派发作者，不查该文件是否已有 merged/accepted bundle 覆盖、不查条目全量归属。
- 正确做法：派发任何批次前做三重预检——
  1. **bundle 存在性**：`docs/meta-model/data/business-proposals/`（含 amendments/）与 queue 已 merged job 的 plan_file 比对，同 repo+path 已有 bundle 即不派；
  2. **全量归属**：条目归属判定必须同时查 accepted bundle 与 legacy 专题（`legacy_owned_entries()`），只查一边会把已归属条目当"新缺口"走 amendment 空转（amend-check 才报 `Existing ENTRY ownership changes unsupported in amendment v1`）；
  3. **源 sha**：bundle source sha 与当前冻结 blob sha 一致才算真重复，不一致走 amendment 增量。
- 重复 job 的善后：程序化比对 bundle sha + entry 集确认精确重复后，直接按原 bundle actor 把重复 job 台账转正 merged（findings 保留进台账），不重分析、不计数。
- **review-ready ≠ 有可落账内容，复核派发前同样预检归属重叠（2026-09-15 四个 review-ready 先例）**：4 个 P0 job 停在 review-ready，程序化比对当前 accepted 归属集（59,234 owned）后发现 manifest 条目全部 alreadyOwned、free=0（103/103、24/24、22/22、33/33）——复核零增量可产。错误做法：见 review-ready 就派复核者空跑一轮再发现无意义。正确做法：派复核前对 manifest entryId 与 accepted+legacy 归属集求交集，free=0 即维持 blocked、在 `working/<job>/ADMISSION-BLOCKED.md` 追加日期化数据证据（against 当前 accepted set 的实测数），不派发。

## 12. 准入 bundle 与 context 文件不可变：禁止 rm/覆写，恢复靠原 working dir 重装配

场景（2026-09-13 自伤事件）：重跑 assemble 时覆写后又 rm 了 `reviews/business-queue/context/clinical-skin-...json`，此后 `load_accepted()` 对每个 accepted bundle 校验 contextPath+contextSha256，全部转移报 `Root context path/SHA mismatch`，队列流水整体卡死。手动按分母重建 context 字节对不上（context 字节依赖 working dir 的 entry-manifest 排序，不是分母 fileId 序）。

- 错误做法：把 context/proposal 当可再生的中间文件随意覆写删除；丢失后按自己的理解手工重建。
- 正确做法：context 与 bundle 一律视为不可变证据，只增不删；确需恢复时，用 `assemble_batch_admission.py` 在**原始 working dir**（含原 entry-manifest.json 排序）重跑，可字节级重现原 context（sha 一致）。与 §3 "装配必须作者忠实"、§5 "准入不可变"同一纪律。

## 13. accepted 转移的 actor 校验与台账修复；queue 无 transition 子命令

场景（2026-09-13）：`bq.transition(..., 'accepted')` 报 `Queue/accepted actor mismatch`——accepted/merged 转移校验的是**行内 analyst_task**（不是 CLI 传入的 --task），且 bundle analystTaskId==row task、reviewerTaskId==--reviewer、jobId==queue id、source repo/path/sha==plan_file 全部对齐。另：`business_queue.py` 没有 `transition` CLI 子命令，只能用 Python API `bq.transition(con, job, state, task=, dispatch=, reviewer=)`；`orca orchestration task-create` 返回的是 UUID 不是 task_xxx，task id 要从 `task-list` 输出按前缀匹配（显示名截断 ~40 字符）。

- 错误做法：台账行与 bundle actor 不一致时反复重试转移，或改动 bundle 去迁就台账。
- 正确做法：先 SQL 直查 jobs 行确认错位字段；确属台账脱节（如重复派发善后）时按"ledger 修复"模式处理——`UPDATE jobs SET analyst_task/reviewer_task` + `INSERT events` 一行注明 `coordinator-ledger-repair` 及理由，再走正常转移。bundle 本身不可变，修复永远落在台账侧。
- zsh 批量循环 `$var` 不自动分词：`for j in $jobs` 会把整串当一个条目（实测生成一个全串为名的垃圾 orca task）；用 zsh 数组 `jobs=(a b c)` 再遍历，display-name 用 `${j:0:36}` 截断。
- `business_queue` 模块 API 是 `db_open()`（不是 connect），`transition` 接受 job **字符串** id（传 dict 报 'dict' not supported）；macOS 自带 /bin/bash 3.2 无 `declare -A`，/tmp 批量脚本用 case 语句替代关联数组。

## 14. amendment v1 的边界与 admit 时 legacy 冲突处置

场景（2026-09-13 w6-05/w7-03）：amendment 机制三连坑——(a) `amend-check` 报 `Claim outside declared reading`：readRanges 没覆盖抄入的 claim 行，须与原 bundle 一致（如 [[1,2133]]）；(b) `Invalid chain reference`：proposal chain 引用必须写**裸** `src1:N`，`am_*`/`*bq_32_*` 等命名空间前缀由 validate_change 内部加，手写即失败；(c) amendment v1 只能**新增**归属，不能转移任何已归属条目（accepted 或 legacy 都不行）。

- 正确做法：
  - amend 前先按 §11 查全量归属；admit 报 `Existing ENTRY owner needs an explicit amendment` 时，把冲突条目从 ownership 移到 `rootDisposition.deferred`（理由注明"已由 X legacy/accepted 专题归属"），重算 ownedEntryIds 后 recheck——这是 w7-03 建立的先例，优先于走 amendment。
  - amendment jobId 不得与已 accepted bundle 文件名冲突；amendment bundle 放 `docs/meta-model/data/business-proposals/amendments/<jobId>.json`（队列转移优先查此目录）。
  - 阵亡 worker 已落盘且校验完整的 author-analysis/independent-review 直接续用，只补派复核/准入，不重分析（directive B 善后口径）。
  - **bulk 批的 ENTRY-owner 冲突修复 = 重打包 clash-defer，不是 amendment**（bulk-32/33 实测）：admit 报 `Existing ENTRY owner needs an explicit amendment` 且冲突条目是几分钟前刚被并行批次（wave-9 四批）准入的 → 重跑 `bulk_line_bundle.py`，clash-defer 此时能看到新 owner 并把冲突条目移入 deferred（注明理由），own 收缩后重新准入，adjudication 文档同步补记冲突消解。admitted bundle 不可变，不修原 bundle。该坑有滞后性：churukufs/bingqurz/pishiguanl/pharmacy-inventory 等批次同样预被 FUNC-BULK-BATCH-13 等先占，要记入 ADMISSION-BLOCKED 台账避免反复诊断同一原因。

## 15. 批量处置产线：低档多 worker 并行判定 + 10% 盲重判抽核

场景（2026-09-13 Directive"批量处置产线现在、立刻开跑，不等 P0"）：深审线（作者→复核双签）之外另开第三条产线，把数万条存量归属候选切大批次、低档位（haiku）多 worker 并行给四值处置；质量门从逐条复核改为分层抽样盲重判。实测 24 批 × ~2,200 条覆盖 53,278 条归属候选。

- **切批**：按 (业务 lane × file-package) bin packing，单批上限 ~2,200；条目字段从 triage.sqlite 的 `original`+`evidence` 列取——entry 平铺列多为空，首次导出条目大段空白就是这个原因（同 §9"回执核验"，导出后先查非空率）。
- **四值 taxonomy（v1.1 消歧口径，作者与抽核者 brief 必须同一版本）**：
  - `own`：给 funcName 短横线命名；**纯查询 writeRisk=false 也判 own 并加 `-query` 后缀**；
  - `read`：**仅限** writeRisk=true 且方法体无写关键字的误标；
  - `defer`：必须写明具体未审层级；不得因窗口不足 defer，先扩读；
  - `exclude`：行号证据。
  - own↔read 对入账等价（都进 ownership），比较时按等价类处理。
- **抽核硬门（每批）**：固定 seed 分层（lane×kind×disposition）抽 10%，盲样本（剥离原判定字段）派独立抽核者盲重判；verdict = 严重翻转（own/read↔exclude）**零容忍** + 一致率（含 own↔read 等价）≥90% 才 pass；fail 整批退回，二轮 = 争议全集 + 新鲜 10%。
- **一致率低先查 taxonomy 歧义，再定质量失败**：batch-03 首轮 12.9% 一致率，根因是重判者对纯查询用 read/defer、原判定用 own+`-query` 后缀——brief 升 v1.1 + 比较器加等价类后 61.3%、0 严重翻转；对分歧条目做 tiebreak 回源抽查定对错（实测原判定正确：返回 `ResponseMessage<String>` 的方法不是落库写），别只看一致率就退批。
- **入账路径**：`business_proposals.py` 的 admit **不要求 queue 行**——synthetic jobId（`bulk-<batch>-v1`，正则 `[a-z0-9][a-z0-9-]{0,95}`）的 bundle 可直接 admit，经 render 进 reviewed-entry-ownership.jsonl；context 文件放该批全量分母条目，ownership 条目必须是完整分母 dict（同 §13 全量字段纪律）；claim 区间 [decl,decl] 配 methodSymbol。
- **worker 档位与节奏**：批量判定不需要深链穿透，作者用 haiku 低档、抽核者用 sonnet；prompt 内建节奏指令（先落盘分组清单，再逐组回源判定），避免 §2 的 watchdog 静默阵亡。
- **catalog 行数口径**：catalog.sqlite 的 files 表（id,repo,path,source_path,sha256,status,role,blob,data）**没有 line_count 列**，data JSON 里的 `lines` 与实际行数有 off-by-one；行数一律 `len(gzip 解压 blob 后 splitlines())` 现算，bulk_line_bundle 的 readRanges/claims 区间同此口径。
- **worker 侧单批执行模式（batch-13 实测：2,220 条/151 组/~56 分钟，own 1279 / defer 144 / exclude 613 / read 184）**：单个批 worker 会话可以自身再扇出——117 组派 12 个后台 Explore 只读子代理（每个 ~10 组/~180 条，prompt 只给组键 + 现成 python 提取命令，让子代理自己从 1.1MB 批次 JSON（超 256KB Read 上限）拉名下条目，不把条目数据搬进协调上下文），34 个小组（trigger/route/HttpUtils/UI 库 setTimeout 等）worker 亲自回源判定；子代理最终消息回 JSONL → worker `cat >> <batch>.jsonl <<'EOF'` 逐 chunk 原样追加（追加前逐行 json.loads 核行数）；终检：行数=条目数、entryId 集合全等、reason ≤120 字含行号、read 仅 writeRisk=true、随机抽 5 行对照 snapshot.py 回读源码。**>60 组的整组 defer 许可是保底不是默认**——按三档分流（writeRisk/api/ui_action 给子代理 + 小文件组亲自判）后 batch-13 实际 151 组全部回源（filesRead=151），零整组 defer。
  - **子代理扇出同样吃 429（同 §2 阶梯纪律）**：12 个齐派先后阵亡 5 个（c7/c8/c9/c10/c11）；正确做法是等在跑的排干后再阶梯重派补位（2~3 个一批），不要一次补齐整波。
  - **新阵亡/劣化模式——幻觉 sha 不匹配整组 defer（c1 事件）**：worker prompt 给子代理留了"快照头 sha256 与清单不一致→整组 defer"的机械逃生口，c1 对 8 个组全部谎报 sha 不一致、懒惰 defer 136/181 条（worker 逐组核验：**全部 sha 实际一致**，仅 2 组 45 条真实判定可用）。错误做法：把机械校验逃生口写进判定者 prompt 并信任其结论。正确做法：sha/唯一匹配这类机械校验放派发方或验收方做（或要求理由里同时引用两个 hash 使谎报可证伪）；**凡一个 chunk 内大量条目共用同一条 defer 理由即是红旗**，先核验再采信，只重做受影响组不整批重做；重派 prompt 删掉 sha 指令并明示"禁止整组统一理由 defer，逐组逐行回源"。
  - **数据路径成本**：子代理结果文本经"消息进 + heredoc 出"两次穿越 worker 上下文（2,220 行数百 KB），全程多次自动压缩后仍正确收尾——brief 禁写其他文件时这是合法数据路径，可接受；禁写 brief 同样涵盖 /tmp 中转文件（实测顺手写 /tmp 生成 prompt 命令违反"除 jsonl 外不写任何文件"，自查删除改走 stdout）。后台子代理收取靠完成通知，勿对运行中的 agent TaskOutput(block=true) 轮询（会把部分转录灌进协调上下文）。
- **worker 侧单批执行模式 II——单会话机械脚本（batch-17 实测：2,220 条/216 组，own 1052 / defer 254 / exclude 838 / read 76，filesRead=216 零整组 defer）**：不扇出子代理也可完成整批——单会话 python 脚本按 (repo,path) 组经 subprocess 调 `scripts/snapshot.py` 全文回源（组内缓存复用），机械定位方法声明 + 写关键字核实。节奏：v1 只输出统计与样本（不写文件）→ 按类抽检代表组（Java 注解/Vue template/py/route/trigger）校准规则 → v2 起才写交付 jsonl。exclude 占比高（46%）时按硬禁条款逐类证据抽检（read/own/emit-defer/exclude 分层抽样本回源核对），抽检出系统性问题再出修正版，不要只调阈值。
  - **薄委托 handler 是最大误判源（前端）**：template 绑定的 handler 本体只有一行同文件委托（`enterKeyDown`→`btnOkClick`、`querySearch`→`manTeBQuery`），必须跟随委托链到真实落点再判；漏跟会把业务入口误判纯 UI exclude。batch-17 v3 修正 171 条 exclude→own、30 条→defer。
  - **前端 API 调用风格按项目盘点后再定关键字集**：`$ajax`（df-web-yibaogl，~99 处）是 v1 关键字集漏项，`$api`/`$store.dispatch`/`fetch` 已覆盖。判定前先全量正则盘点批次内各调用风格频次，以盘点结果定关键字，不凭上一批经验照抄。
  - **Java 注解行下扫只从注解行触发**：v4 为修多行注解把下扫扩到普通代码行，方法体被归属给下一个方法，own→read 155 条回归；v5 收窄回"仅 `@ApiOperation` 等注解行才向下扫"即恢复。多行注解块（`@ApiImplicitParams({`）可耗尽固定下扫窗口（14 行不够，9 条漏 funcName）——用括号平衡跟踪找块尾，不是简单加大窗口。
  - **每版重跑必须 diff disposition 迁移矩阵并抽检翻转项**：v2→v3、v3→v4、v4→v5 各输出一次迁移计数；v4 回归正是靠 own→read 155 的异常迁移量当场暴露的。改判定规则不看迁移分布 = 盲改。
  - **机械判定细则（batch-17 校准定稿）**：py `.update(` 会匹配 `dict.update` 误报写；`_load` 前缀查询方法识别为查询系（writeRisk=true 且体内无写才 read）；resize/拖拽类 `addEventListener` 判纯 UI exclude 而非 defer；emit 派发（`closeInfo`/`handleWidgetDelete`）落点在父组件 → defer 并写明"父组件/事件层级"；`$addTab` 等纯导航 route 判 exclude。
  - **本地草稿维护的增删按钮口径（batch-14 校准）**：可编辑表格/页签的增删 handler 无 API、无持久化（保存在别处）时，按落点性质二分——handler 标记/推送**已持久化记录的删除**（dtoState=Delete、tableDataDelete push、作废标记）→ own（写意图明确的业务变更，本地标记待提交）；handler **新增草稿行/页签**（New 状态、无 API 无持久化）→ exclude（本地草稿行维护），例外是触发数据查询的（如 importLiShiCf 查历史处方）→ own；本地重排序（moveTop/onReorder）→ exclude。错误做法：按"是不是屏幕核心业务"临场裁量——同批 addTab 一会 own（"处方开立核心动作"）一会 exclude，口径漂移写完才发现，需回改已写行 3 条。
- **worker 侧单批执行模式 III——output 文件机械提取落盘（batch-21 实测：2,220 条/469 组/17 子代理分片，own 1205 / defer 116 / exclude 815 / read 84，filesRead=444）**：与模式 I 同为子代理扇出，落盘路径升级。三条实测教训：
  - **手抄 jsonl 是转录错误源（CHUNK_1 事故）**：把子代理返回的 135 行 jsonl 用 heredoc 手工重打进交付文件，出了 2 处错——键名打成 `writeSymbol`（实为 `methodSymbol`）、exclude reason 把 entryId 当行号引用（"与行1e5f4306…同方法重复登记"，实为"与行140"）。正确做法：task-notification 自带 `<output-file>`（`/private/tmp/claude-501/<project>/<session>/tasks/<task-id>.output`），用 python 正则从中机械提取 jsonl 行（需处理 JSON 转义嵌套：unescape `\"`/`\n` 后再匹配），entryId 集合与分片预期全等才追加。结构化交付数据永不经手重打——模式 I 的 heredoc 原样追加同样是在赌手不抖，统一改 output 文件提取。
  - **429 阵亡子代理优先 SendMessage 续跑而非重派**：4 并发 3 个撞 429 后，对 agentId 直接 SendMessage"继续完成"（上下文保留，半程工作不丢；chunk-0 续跑后 135 条全出）；并发降为 1~2 个阶梯推进。§2 的补位重派保留给真死（403/400/幻觉 sha），429 优先续跑。
  - **funcName `-query` 后缀要中心化后处理**：子代理对"纯查询 own 加 -query 后缀"执行不一致（read 行加了、own 行大段漏加）。合并时按"own + writeRiskSeen=false + reason 含'查询' 且无后缀 → 补 `-query`"保守修补（batch-21 补 81 处）——依据是子代理自己回源核实的 reason，不是名称猜测；修完终检。
  - 合并前程序化终检清单（全过才写统计）：行数=条目数、entryId 集合与输入全等、键名/枚举合法、无重复/外来 entryId、read ⇒ **输入** writeRisk=true（不是输出的 writeRiskSeen）、reason 含行号、own-query 后缀一致。
- **worker 侧单批执行模式 IV——续作会话（batch-18 首例：同一批次跨会话续跑）**：批次跑不完（429 限流 + 会话上下文压缩）时，派发方以 `/tmp/<batch>_todo.json`（剩余 entryId 清单）+ 部分完成的 dispositions jsonl 交接给续作会话。续作纪律：
  - **开工先对账再追加**：核现有行数（本例 72）、done∩todo=∅、done∪todo=批次全量 entryId 集合全等，三者过检才动手；已写行永不改写，全程 append-only。
  - 分片沿用 (repo,path) 字典序全序确定性切片（240 组 → 20 分片 × 12 组），续作会话与子代理用同一段 python 重算切片，条目数据不进协调上下文（同模式 I）；阵亡分片重派即幂等（切片确定 + 该分片尚未追加），fresh 重派或 SendMessage 续跑皆可。
  - **429 会连主循环一起打（batch-18 实测）**：5~8 个子代理在途时，除零星子代理阵亡（c8/c11：result=429、0 token、无产物）外，**协调器主循环自身也间歇 429**——API 层自动退避重试（retryInMs 递增、maxRetries=10），无需人工干预，task-notification 照常送达。处置：暂停新开，等在途排干后按 1~2 个阶梯补位（同模式 III）。
  - **子代理返回 JSON 有紧凑/pretty-print 两种形态**（c4 返回多行缩进对象），从通知文本提取 jsonl 的解析器必须两种都兼容（按对象边界切分而非按行），entryId 集合与分片预期全等才追加。
  - **追加行的 JSON 分隔符必须显式对齐已写行（batch-14 实测：续作单会话亲判 826 条/57 文件）**：python `json.dumps` 默认 `(', ', ': ')` 带空格，与前任作者的紧凑 `(',', ':')` 不一致；逐行 json.loads 校验照样全过（都是合法 JSON），直到回改已追加行做前缀断言 `startswith('{"entryId":"…')` 失败才暴露，被迫回头规范化几百行。开工对账时一并采样已写行的分隔符风格，落笔显式 `separators=(',',':'), ensure_ascii=False`。
  - **append-only 约束的是前任已写行；自己写错的行要修**（batch-14：统一草稿口径后回改自己追加的 3 条错判 + 全量分隔符规范化）：修正脚本只按行号区间动自己追加的部分（1395..end），带前缀断言与全行数核对，异常须在写之前触发（本例断言失败先于 write，文件零半损）——"已写行永不改写"不得扩大解释成"错判也不修"。
- **worker 侧单批执行模式 V——子代理自写产物文件收集（batch-20 续作实测：1,214 条/212 组/10 桶子代理，追加后 2,220 行终检全过）**：续作会话接手前任 1,006 行，剩余 1,214 条按 (repo,path) 分 10 桶派子代理判定，收集路径再升级：
  - **让子代理自己 Write 结果文件**：子代理判定已在自身上下文，SendMessage 一句"把刚才输出的 JSONL 原样逐行写入 /tmp/<batch>_out_<N>.jsonl，写完只回 done"即可落盘——worker 上下文零数据穿越，比模式 I 的 heredoc 重打和模式 III 的 output 文件正则提取都干净（无转录错误、无 JSON 转义嵌套处理）。注意各批 brief 对 /tmp 中转的口径不同（batch-13 禁写、batch-20 允许），落笔前先核对当批 brief。
  - **SendMessage 按显示名寻址必败**：对已完成的后台子代理按 `name`（如 judge-0）SendMessage 报 `No agent named 'judge-0' is currently addressable`——续跑/补指令一律用 spawn 结果里的 **agentId**（`a...` 格式）；名寻址只对 TeamCreate 团队的 active teammate 有效。
  - **403 收尾通知不丢产物**：10 桶中 9 桶最终通知 result=403（额度窗口打在写盘后的收尾回复上），先 `wc -l /tmp/<batch>_out_*.jsonl` 核行数，全齐即续用（详见 §2 403 节）。
  - **追加前单脚本全量校验 + 前缀指纹**：一个 python 过全部产物文件——逐行 json.loads、无重复/外来 entryId、与 todo 集合全等；再 md5/采样核对前任已写 1,006 行未被改写，然后 `cat` 追加并复跑终检（行数=批次条目数、entryId 集合与批次输入全等）。
- **worker 侧单批执行模式 VI——半批并行 worker（batch-23 实测：半批 b 单会话亲判 1,110 条/405 文件，own 889 / exclude 187 / read 34 / defer 0，零整组 defer）**：批次在派发层切两个半批（各 ~1,110 条），两 worker 并行，各有独立 `/tmp/<batch>_<半批>_todo.json` 清单与专属产物文件 `<batch>.b.jsonl`（禁写共享的 `<batch>.jsonl`、禁碰另一半批文件与清单外条目）；终检口径同前但对照的是**自己的** todo 清单。三条实测教训：
  - **snapshot.py 默认窗口与输出格式坑（首轮全组 MISSING 根因）**：`scripts/snapshot.py` 不传 `--lines` 默认只回 `1:200`，且行号是**空格分隔**（`{i:5d} {line}`）不是 tab——按 tab 写的解析正则整组提不到内容，全部误报 MISSING。全文回源必须显式 `--lines 1:100000`，解析用 `^\s*(\d+) (.*)`。开工先用一个已知组跑通驱动脚本再放量。
  - **repo 路径不可从 lane 名猜**：`df-web-cunyigzz` 在 `his/web/ylgl/` 不在 `his/web/lc/`，猜错路径整组 0 命中。分组前先从批次 JSON 统计 repo 分布（`Counter(e['repo'])`），用批次里实际出现的 repo 路径做分组键。
  - **半批场景适合单会话亲判（模式 II 路线）**：1,110 条/405 文件不扇出子代理也能完成——按 (repo,path) 分组、大 evidence digest 经 harness 自动持久化到 tool-results/*.txt 后 Read 消化；终检沿用：行数=清单条数、entryId 集合与 todo 全等、EXC 规则复核、随机抽样对照 snapshot.py 回读。
  - **判定口径增量（batch-23 校准）**：业务弹窗里 resolve/reject 承诺结算（含 reset 业务表单数据的 close）→ own；仅 `visible=false` 的纯关闭、console.log-only/空体、`gridInitialized` 只存 `e.component`、虚拟滚动/分栏拖拽等通用 UI 机制 → exclude（与前文 resize/拖拽、`$addTab` 口径一致）。
- **v2 线高 defer 占比先验真再裁决（batch-30 冲刺窗口实测）**：批量产线第二期（`bulk_line_split_v2.py` 从**当日 unassigned 队列直切**，与 v1 从 53,278 候选切批不同源；fileId→path 映射须零缺失）的 ui_action/route 批，defer 占比可达 61%——这不是判定质量失败，而是**真实结构**：前端 emit 上抛到未审父组件的入口按口径只能 defer。错误做法：见 defer 占比畸高就整批退回重判。正确做法：抽核时对 defer 族逐条归族回源（batch-30 实测 234 条抽核、20 条 severe 逐条回源 0 flips），确认 defer 理由集中于"父组件/事件层级未审"即接受入账，并把 defer 全集记入**收官统一 defer 和解回扫**台账（终态清点时对 defer 条目按父组件批次和解，不再逐批处理）。
- **v2 ui_action 批的 compare verdict=fail 是机械浅视的结构性常态，归族裁决后照常准入（batch-35/36 双先例，2026-09-15）**：机械盲判规则"见 @click 即 own"看不到 data() 本地 prop 边界、方法体纯本地逻辑、第三方库许可头、路由表纯记录与死绑定，与校准 exclude bar 系统性冲突——batch-35 一致率 16.4%（severe 114）、batch-36 一致率 30.9%（severe 66，全部 orig=exclude→mech=own），verdict 双双 fail，均经协调者归因裁决通过（batch-35 已准入；batch-36 裁决 pass 后于 2026-09-15 经终端双签落账，见下条）。错误做法：见 fail 整批退回重判。正确做法：严重翻转**逐条人工读 reason 归族**——五族先例：内联本地 UI 状态赋值关/开弹窗（`@click="dialogVisible = false"`）、纯本地逻辑方法（`del(row,index){this.tableData.splice}`）、第三方库内部（oryx.js MIT 头）、路由表登记纯导航（router/module/*.js）、无效/死绑定（handler 全文件无定义）；每族抽 1-2 条回源实证（batch-36 抽 8 处全部作者成立），0 条未佐证严重错判即裁决 pass，归因写 `samples/<batch>.adjudication.md`。**禁用关键词分类器自动归族**（batch-36 实测 62/66 落进"其他"垃圾桶，只能人工逐条读）。
- **作者身份确认（analyst confirmation）抽核必须核到 handler 级：同文件兄弟条目的复制 reason 会引用错事件（batch-36 确认任务实测，2026-09-15）**：确认六查（①合并 vs batches 集合一致 ②s01..sNN 分片 vs shard 输入逐片守恒 ③行数+四类分布 ④adjudication.md 记载数一致 ⑤固定 seed 抽 10 行 reason 溯源 ⑥mtime 写入窗口+无越权写）中只有第⑤查是深查。batch-36 实测：行号+文件 10/10 全对、binding 仅 9/10 对——FAIL 的 ENTRY-7de26c28cfae469500d3（ruYuanDjForm.vue L978）reason 引用 `@blur=danBaoJeBlur`，而 pd 与原始捕获 ui-action-entries.jsonl 均证明 L978 是 `@visible-change=cityVisibleChange($event,'lianXiRdZ')`；`@blur=danBaoJeBlur` 实际在 L1643 的兄弟条目 ENTRY-5f4f8fa85ca93374f435，两者 **reason 文本逐字相同**（复制错配，disposition 值本身仍与 pd 对齐）。错误做法：溯源只对 file+line 就放行（本例即漏网）。正确做法：抽核逐行核对 reason 引用的事件/handler 与 pd 一致，不只核行号文件；handler 争议以仓库内原始捕获产物（ui-action-units/*.jsonl）为 ground truth 终裁，不只在 shard 输入 pd 字段内自证；确认结论按口径如实 confirmed=false 并单列错配条目（只涉 reason 文本，不必整批退回重判）。
- **双签不阻塞于 Agent 通道：终端双签完整先例（batch-36 5,421 条 2026-09-15 端到端落账）**：裁决 pass 后只剩 analyst 确认 + 独立盲审两步签名时，Agent tool 全路由 400 不是停下来的理由（用户指令原话"双签不要等 Agent 通道"）。做法：`nohup claude -p "$(cat /tmp/<role>_prompt.txt)" --allowedTools "Bash" "Read" "Grep" "Glob" --output-format json > /tmp/<role>_envelope.json &` 开独立 claude 会话扮演 reviewer/analyst 身份；**claude CLI 没有 `--session-id` 参数，真实会话号从 `--output-format json` envelope 解析，task id = `task_<uuid 去连字符>`**（天然满足 `task_[a-zA-Z0-9]+` 校验且为真会话、非伪造 orca id），落 `working/<job>/signoff-provenance.json` 记录机制/会话/verdict，照走 bundle `--analyst-task --reviewer-task` → gen_review_cert → admit 六步收尾。实测四坑：
  - **盲审输入必须剥离泄漏字段**：抽样脚本产出的 blind.json 顶层 `strata` 聚合键按 disposition 分桶计数——给盲审者的输入只发 items（entryId+evidence），strata 整体去掉（或只留 lane×kind 计数），否则聚合层就把原判分布泄了。
  - **mac /tmp 会被中途清理**：analyst 确认文件在两步之间消失；从 envelope 的 `result` 字段重建（剥 markdown fence 后 parse JSON）。签名/确认类产物落 working 目录，别只存 /tmp（同下文 gen_review_cert 脚本本体坑）。
  - **analyst 首轮 confirmed=false 是真实拦截不是故障**：round-1 确认会话按上条六查抓到 reason 引用错事件（ENTRY-7de26c28），修数据后重开终端确认即 confirmed=true——别绕过检查、也别原样重试同款输入等它变绿。
  - **盲审一致率 ~48% 不是失败信号**：batch-36 盲审 278/576=48.3%、severeFlips 12，逐条冻结源裁决后原判 12/12 全胜（评审者幻觉族先例：模板化"UDI扫码查询"handler 全库 0 grep 命中），mismatch 主体是 defer↔exclude 保守摆动（166/49）——裁决档照 §235 归族处理，双签照常落账。
  - **api 类条目的盲审翻转按"真实 API 映射→own"校准线终裁（batch-37 实测，2026-09-15）**：盲审者只带 ui_action 校准线时会把真实 `@RequestMapping` POST 契约（`/yuRuYuan` 预入院）误判 exclude——severe 翻转回源看到真实 API 映射即原判 own 胜。同批另一条 severe（`setScale` 仅 localStorage UI 缩放持久化、无 HTTP/路由）按"纯本地逻辑方法"族 exclude 胜（1 翻转/1 维持）。错误做法：盲审输入不带 kind 专项口径，或 severe 翻转不回源就整批退回。正确做法：分层抽样记录条目 kind，裁决按 kind 套各自校准线（api→真实映射 own / ui→§235 五族归因），逐条回源 0 条未佐证才裁决 pass。
- **断点续跑重派实操（batch-35.3a 实测：v2 残留批 400 条切 8 块扇出，8 齐派 2 块撞 429，错峰补齐后 400/400 终检全过）**，四条增量：
  - **429 阈值下修**：8 个判定子代理齐派即有 2 个阵亡（低于 §2 记录的 10~12），判定类扇出并发上限按 ≤6 掌握；重派等在途排干、保持并发 2~3 阶梯补位，零再阵亡。
  - **分片派发用独立任务文件，不用"共享 chunks 文件 + 序号"**：重派的 judge-1 从共享 chunks 文件读错索引，重复判了块2（返回 entryId 集合与块2 完全相同，弃用其结果再重派一次才补上块1）。错误做法：prompt 让子代理自己去共享分片文件取第 N 块。正确做法：每块抽独立任务文件（`/tmp/<batch>_task_<N>.json`）或在 prompt 内嵌该块条目，每代理恰好一份无歧义输入；收取时先比对该块 entryId 集合，撞块即弃用重派。
  - **"已写过"对账只认本批次自身产物；entryId 与其他批次输入重叠是合法跨批重复登记**：开工对账发现 845 个 entryId 在 dispositions 目录已有产物中出现，逐一核实为 batch-30/31/21/18 等**批次输入**本就含同 entryId（多为整组 defer 的跨批重复登记），不是本批撞墙残留；本批自身产物仅一个 0 字节残留文件 → 400 条全做。错误做法：见 entryId 在别的批产物/输入里出现过就跳过。正确做法：跳过判定只以本批次自身产物文件（`<batch>*.jsonl`）的已写集合为准。
  - **从 task-notification 文本提取 JSONL 要先 html.unescape**：通知 result 里的 `>`、`&` 被转义成 `&gt;`、`&amp;`（reason 含内联表达式时必中），机械提取后需还原再逐行 json.loads（模式 III 的 output 文件提取无此转义层，从通知文本收数才有）。终检仍抓到一个主会话首刷手抄错的 entryId（多 1 缺 1）——entryId 集合全等终检必须真跑，手抄/手写永远不可信。
- **断点续跑重派实操 II（batch-35.3b 实测：同一残留批另一半 400 条切 8 块扇出，8 齐派 4 块撞 429，改串行逐片重派后 400/400 终检全过）**，两条增量：
  - **429 阵亡率波动向上，"≤6 并发"上限不可靠——限流窗口直接串行**：同为 8 齐派，35.3a 阵亡 2/8，35.3b 阵亡 4/8（阵亡者里 1 个已跑 44 次工具调用、1 个 15 次，fresh 重派半程全废）。正确做法：撞 429 后不再按 2~3 阶梯补位，改**纯串行**（同一时刻 1 片在途）逐片"派→收→校验→追加落盘→派下一片"，35.3b 重派 4 片零再阵亡；在意阵亡子代理半程工作时仍按模式 III 用 SendMessage(agentId) 续跑。另：结果归属别按 spawn 顺序猜 agent↔分片对应（agentId 与分片序号无关），一律以返回 entryId 集合与分片集合比对定位（成功 4 片实测映射为 slice 0/1/4/5 而非顺序前 4）。
  - **回传 entryId 尾字符一丢一增，前缀唯一匹配可修**：两例独立笔误——`ENTRY-e9687179ed8a3d9c0ab1f`（回传多尾 f，todo 为 `...ab1`）、`ENTRY-dd5156f4f0ecf3b0101f`（todo 有尾 f，回传吞掉）——均被 `assert id ∈ todo` 终检拦下。修复口径：在 todo 中找**唯一前缀匹配**候选，并核对该 id 的 kind/line/文件与判定 reason 描述吻合（如同文件同行号 dragover 事件）才映射回正确 id。外来 entryId 必须二分：**前缀匹配 + 内容吻合 = 笔误可修**；**返回集合与另一分片全等 = 撞块弃用重派**（35.3a 口径）。判定 reason 缺行号前缀（如"体397-399"无 L/行）同样会被校验拦下，属子代理输出缺陷而非数据问题，补行号后重过。
- **断点续跑重派实操 III（batch-28.r1 实测：单会话亲判 371 条/109 组/filesRead 114，own 198 / defer 55 / exclude 118，终检全过）**——增量是**增量 flush 的跨进程 entryId 游标错位**：
  - **flush 按 (path,line) 解析 entryId 在跨仓库共享组件上错位**：HIS 前端各仓库大量复制的 base 组件（`src/components/base/FormTable.vue:59` 在 df-web-yaofang 与 df-web-yaoku 各有一条 entry）path+line 完全相同、entryId 不同；而每次 flush 是独立 python 进程，seen/游标状态不跨进程，每次都从 `eids[0]` 取 → 同一 entryId 被写两遍、同键的另一个 entryId 永远缺失。错误做法：判定记录的 entryId 解析键控不含 repo，判重只在单次 flush 进程内做（进程内 `assert not dup` 防不住跨 flush 的重复，本例中途两次断言拦住同款、最后一次跨 flush 漏网到终检才暴露）。正确做法：键控必须 (repo,path,line) 全键；每次 flush 开工先读回已写 jsonl 初始化已见 entryId 集合（或把游标落盘），同键多 entry 逐个消费，不依赖进程内存。
  - **"行数=清单条数"不构成完成证据，dup+missing 成对出现即指向游标错位**：本例 371 行恰好等于清单条数，但 unique=370（dup 1 / missing 1）——行数校验全过，只有 `set(ids)==todo` 断言暴露。终检三件套缺一不可：行数、unique 数、集合全等；命中后按各自源码证据回改 colliding 条目（两条 FormTable@59 均为行59 内联 `$emit('enter')` 透传父组件 → 同判 exclude），回改后再全量重跑终检。
- **worker 侧单批执行模式 VII——机械分类引擎 + 人工复核混合（batch-37 shard-07 实测：451 条/210 文件单会话亲判，defer 145 / exclude 306 / own 0 / read 0，终检全过）**：v2 分片先写机械分类引擎（python heredoc：模板绑定→handler 定位→方法体→状态来源四级解析）把全集打成 EXCL/DEFER/MANUAL 三桶，人工只复核 MANUAL 桶与抽样——比逐条人工判快且规则可迭代，但引擎每处匹配缺陷都批量放大，v1→v3 修了四类坑：
  - **模板绑定匹配必须锚定条目自身行 + 按 event name 精确匹配**：宽窗口（±5 行）会把同名事件错配到邻行 handler（实测 L257/L258 相邻两个同名 `@click` 被匹配到同一 handler，与 §236 兄弟条目复制 reason 引用错事件同源、但发生在机械提取层）；同行多事件（`@click`/`@change` 同行）也会混判。正确做法：先在条目自身行按该 entry 的事件名精确提取绑定，自身行无绑定（多行属性跨行）才回退宽窗口；一行多绑定按位置取第一个。
  - **handler 定位正则要覆盖三种非标准形态**：①`NAME: debounce(function(){...}, 500)`（find_fn 需加 `^\s*NAME\s*:\s*debounce` 模式）；②绑定名是 data() 裸字段（初始 null）、created() 里 `this.NAME = debounce(this.realFn, 500)` 重赋值——真实方法体在 realFn（XiangMuTable `xmmcSearch→guoLvSj` 实测）；③script-setup 的 `function name()` 声明缩进不定且混 `const x = ...`，简单正则报 NOT-IN-FILE，需按符号出现位置直接读体。状态来源分类（data/computed/props）别用值首字符正则（`[\[{F]` 漏小写 `false`），按 `data(){}|computed(){}|props(){}` 段落标记跟踪。Vue3 侧 `const x = ref(` 模式匹配不到泛型写法 `ref<Record>()`——batch-37 盲审实测 qc-web-vue3 的 selected/appealTarget/modalKind/qcSubTab 全部误判 not-found，需放宽为 `ref\s*[<(]` 并补 `reactive({...})` 对象字段，两者都是本地声明（命中即可 exclude，别因查不到而 defer）。
  - **"本地 refs"类规则必须在 API 调用检查之后**：方法体同时含 `$refs` 与 API 调用时，先命中"本地 refs"规则会被误判纯本地（batch-37 v2 的 saveEdit/handelTab/leftMove/rightMove 等 15+ 条 exclude 差点错判）。修法：对全部"本地"判定反向审计被掩盖的 `$ajax/axios/fetch/$api/$store.dispatch` 调用，命中即提级人工复核。规则顺序 = 先查写/API 存在性，再谈本地性。
  - **own/read=0 的分片是合法结构**：writeRisk 全 0 的纯前端 UI 分片（本地状态赋值/$emit 上抛/mixins 未审/静态路由/@Deprecated）按口径判完全可能 own=0、read=0（本例 451 条零 own 零 read）。抽核/确认别按"必须有 own"预设立场，同 §234 高 defer 先验真同构。

- **admit 撞名在 FUNC 名级，批内 result 名级查重拦不住（batch-26/27/28 准入冲突返工，2026-09-14）**：admit 报 `duplicate_results` 冲突而批内自检 0 重复时，先怀疑**跨分片同名 FUNC**——并行 part-worker 各自铸造裸拼音 FUNC 名（实测 `XueDaiJs`/`bingLiChaXun` 仅大小写差异），merge 后 duplicate_results 归一化（大小写不敏感）才相撞；首轮诊断在 result 名级反复重查恒为 0，因为自检键层级与准入校验键层级不一致。错误做法：查错层级得出"无冲突"后搁置，或让分片重跑。正确做法：直接按 FUNC 名归一化大小写比对合并后 bundle，命中即用**源锚后缀机械消歧**（batch-23/24 既有模式）；消歧锚点必须行级回源核实（实测 `router/patient/index.js:88`、`bingRenRoute.js:95`）；证书以原复核 task 重签并追加消歧 finding，不重跑分析。诊断撞名时 replay 必须用与 admit 完全相同的入参：`duplicate_results(p['functions'], [*legacy_definitions(), *load_accepted()])`——用 `legacy_roots()` 等别的加载路径会得出 0 冲突的假阴性。
- **批量产线工具链实测口径（2026-09-14 窗口沉淀）**：
  - `bulk_line_compare.py`：输出的 `severeList` 截断到 20 条，`severeFlips` 才是真实计数；mismatch 条目键是 `entryId/orig/rej/origReason/rejReason`（**不是 `mech`**，按 mech 提取会整列 None）。全量严重清单要从 dispositions+rejudged 配对重算，别从 compare 输出的截断表取。
  - `gen_review_cert.py`（用法 `<working目录> <reviewer_task> <findings-json> <boundary>`，写 review.json 并核 checkedClaims/checkedEntryIds/checkedSourceKeys 与 proposal 集合全等）：**脚本本体放 `scripts/`，别放 /tmp**——macOS 会清 /tmp，实测脚本被清后被迫按 schema 重建。**findings 参数是内联 JSON 字符串不是文件路径**——传路径在脚本内 `json.loads` 处失败，第 3 参按 `"$(cat /tmp/<x>.json)"` 内联传入（batch-36 实测）。证书校验 reviewerTaskId 只过正则 `task_[a-zA-Z0-9]+`，`task_placeholder` 也能通过——签发后必须核对 reviewer 是真实复核 task id 且 ≠ analystTaskId（batch-34 实测占位符过了校验，当场重签）；终端双签场景下真实 task id 的取法见上"终端双签"条。
  - **批次切分用降序 round-robin 均衡，不用贪心顺序切**（`bulk_line_split_v3.py` 残量直切 batch-37 实测）：贪心/顺序切分出过空片+巨片（shard-01 空、shard-08 878 条）；正确做法是组按条目数降序排列、逐组放进当前最轻的片（`min(range(shards), key=lambda j: loads[j])`），实测 8 片均衡为 536/452×3/451×4。
  - **status-report/PROGRESS 的时间戳是 UTC，文件 mtime 是本地 UTC+8**：`checkedAt 00:19:31Z` 对应 mtime 08:19:31、PROGRESS 合同行 `2026-09-14T22:33:42Z` 对应本地 06:33:42——核对新鲜度时先做时区换算，别把 8 小时差当"产物过期"误报（2026-09-15 PROGRESS 假性 stale 虚惊）。
  - **`business_queue.py status` 是结构性慢查询，不是轻查询（2026-09-15 15:12 高负载实测挂起 >2.5 分钟，外部 load ~75；同日收官夜低负载复测也 >90s）**：它重算 linkedEntries/unassignedEntries 要对 ~34k 文件做指纹重验，负载回落也回不到秒级。错误做法：在定时简报窗口干等它返回（阻塞巡检），或为凑"官方口径"反复重跑。正确做法：改用**文件口径**等价替代——`wc -l < docs/meta-model/data/unassigned-entry-queue.jsonl`（unassigned）与 `wc -l < docs/meta-model/data/reviewed-entry-ownership.jsonl`（linked/ownership 口径）+ `sqlite3 queue.sqlite "SELECT state,count(*) FROM jobs GROUP BY state"`（队列态）。三者都是命令实测输出、可复算，满足"数字必须来自命令输出"纪律；长跑简报以文件口径为常态即可（非高负载期权宜），macOS 无 `timeout` 命令，后台跑 status 挂起时 kill 该后台任务换文件口径，别为提速去改工具。
  - **Bash 单次调用只放一个 sleep 且 ≤115s（2026-09-15 收官夜实测）**：`sleep 115; sleep 100` 两条合计超单次调用 120s 上限，整条命令被 SIGTERM 杀掉（exit 143）。等待/轮询循环拆成多次 Bash 调用（每次一个 sleep）推进，别在一条命令里串联长等待。
  - `snapshot.py` 跨仓库取源：qc-ai 仓库文件必须 `repo='qc-ai'` 且路径含 `qc-web-vue3/` 前缀；df-ui 系仓库用短 repo 子串即可。**repo 字段与磁盘根不直映（batch-36 回源实测）**：'qc-ai' 的桌面端文件实际在 `~/workspace/dongfang/his/qc-ai/qc-ai/code-qc-client-vue3/`（多副本时取非 `.build` 字段那份）；'his/backend/base/df-mic-guizeyq' 实际在 `code/backend/base/` 下、无 `his/` 前缀——直接拼路径找不到时先 `find` 定位真实根，别按 repo 字段猜。
  - **冻结 catalog 真实位置（batch-37 回源实测）**：cwd 下的 `.cache/catalog.sqlite3` 是空库（无表），直接连会白跑一步；真实 catalog 在 `.cache/baselines/<时间戳>/catalog.sqlite`，从 `.cache/active-baseline.json` 的 baselineDir 解析当前基线目录再拼。worker 侧 blob 回源一律先走 active-baseline.json 定位。
  - **blob 物理挂载点在 repo 根 `.cache/blobs/`，不在 baselineDir 内（batch-37 盲审会话实测）**：files 表 blob 列给的是相对路径 `blobs/<sha前2位>/<sha256>.gz`，拼到 `.cache/` 下才是真实文件（baselineDir 下没有 blobs 目录）；内容是 gzip 压缩，须 `gzip.decompress` 后才是文本（行数口径同上条）。按 (repo,path) 查 catalog 时 repo 必须原样传条目 evidence.repo 的多级值（如 `his/web/lc/df-web-menzhenysz`、`qc-ai`），手打简写或从 path 前缀猜会查出 None（§239"不猜 repo"在 catalog 查询层的应用）。
  - **背景串行准入序列里单批失败不阻塞后续**：某批 admit 失败（如 batch-26 撞名）后，排队的后续批次照常推进；修好失败批再重准入是安全的——顺序准入每次都会重跑全量校验。
- **unassigned 口径下限（batch-30/35 冲刺窗口实测）**：`unassigned = 分母 − owned`；**defer 和 exclude 条目永远留在 unassigned 队列**（既不入账也不出分母，batch-30 的 1,346 defer + 265 exclude 全部仍在）。defer 和解回扫实测 600 条 0 条可和解（父组件全部未归属）→ 冲刺目标（如 unassigned <5,000）低于该结构下限时，靠舰队放量打不到，必须先与用户确认分母口径变更（已验证 exclude 是否移出分母），并诚实报出当前口径下的可达下限，别让舰队为打不到的指标空转。
- **冲刺收官用三池结算口径报告真实残量（2026-09-15 `scripts/adjudicated_pools.py`）**：unassigned 队列行数要再分三池——留审池（defer，等和解回扫/口径变更）、排除台账（exclude，等用户拍板移出分母）、从未裁决（neverAdjudicated，真正的待办）。b36+b37 裁决后队列 8,774 行全部属前两池、neverAdjudicated=0——"unassigned 清零"类目标的达成判据是 neverAdjudicated 清零，不是队列行数清零；报数时两口径并列给出，别拿已裁决保留分母冒充未完成量。
- **数据层实测口径（gap 预分析 + 盲问答取数，2026-09-15 沉淀）**：broken FUNC 补链预分析（gap_preanalysis.py）与盲问题库生成（generate_bank.py）踩出的三条硬事实，任何对 canonical 数据 / application-links 的取数都适用：
  - **canonical funcs 的 chain refs 是逻辑步骤名（形如 `main:10474`），不是 EV id**——按 chain ref 去匹配证据 id 恒空集（gap_preanalysis 首版空结果、generate_bank cat2 首轮 0 题双双踩中同一坑）。证据文件定位一律走 `f.get('evidenceIds')` ↔ reviewed-function-evidence.jsonl 的 `id` → (repo, file)。
  - **application-links.sqlite 的 calls 表无 file_id 索引（只有 calls_source）**——按文件逐条查询 = 每次 574k 行全表扫，后台任务直接被拖死。多文件取数改单次全量预载（`SELECT file_id, name, status FROM calls` 进 dict 按 fid 分桶）。status 实测分布：unresolved-or-external 445,283 / static-single-candidate 128,030 / static-ambiguous 1,072；补链断点判据 = unresolved-or-external + static-ambiguous 两态。
  - **runtime-db152-columns 与 database-objects 的 join 键是 relationName ↔ name（并限单 schema 唯一），不是 TBL id**（generate_bank cat4 按 TBL id join 恒空的实测修复）。
  - 附带小坑：zsh 裸 `echo ===` 触发等号展开报错，加引号或换 `---`。
  - **手写中文 JSON/JSONL 的内嵌引号一律用全角「」，不用 ASCII 双引号（2026-09-15 IPC annotations 实测）**：手写证据文件（annotations.jsonl 等）的中文串里出现 `关闭"关于"窗口` 这类嵌 ASCII 引号时，逐行 `json.loads` 终检报 `Expecting ',' delimiter`（列号正落在内嵌引号处）；写文件时编辑器无 JSON 高亮，落盘前看不出问题。错误做法：逐处补 `\"` 转义修补（转义层级易错、漏一处又挂）。正确做法：整文件重写，中文串内层引号统一改全角「」，写完全量逐行 json.loads 终检。与 batch-14 分隔符对齐教训同族：**书写约定开工先定，别写完再返工**。

## 16. 渲染链/门禁后台任务的僵尸鉴别与前台分步重跑

场景（2026-09-13 晚 bcohjo8ig 事件，用户亲自 ps 核查发现）：整条渲染链丢后台 shell 跑，后台进程中断死亡但任务状态卡在 running，协调器被动空等 15+ 分钟。同一晚另一次 structural-audit 可见跑了 48 分钟、98% CPU——那是真计算，不是僵尸。

- 僵尸鉴别：任务状态 running ≠ 存活。用 `ps -axo pid,etime,pcpu,command | grep -E 'run.mjs|render|regen'` 核实进程真伪：ps 无对应进程 = 僵尸；高 CPU + 进程在 = 真跑（structural-audit 单次 10~50 分钟是常态，别误杀也别反复怀疑）。
- **run.mjs 是 wrapper+child 两级进程，CPU 验活对象是 python child，不是 node wrapper（2026-09-14 79393 误判事件）**：`node scripts/run.mjs --phase X` 只是等子进程的包装，wrapper 0.0% CPU / CPUTIME 不足 1 分钟是**常态**；真正计算的是其子进程 `.venv/bin/python scripts/audit.py`。错误做法：对 wrapper PID 两次采样 %cpu（恒 0，必"判死"）→ kill——audit.py **无断点**，kill = 已累计 81 分钟计算全毁 + 从头重跑 + 可能留写锁。实测（2026-09-14 14:56）：用户两次依据 wrapper 指标（0.0% CPU、CPUTIME 0:13）判死 PID 79393 并下令 kill+清锁，协调器对 child 80375 两次采样 99.1%/98.8%、STAT=R、CPUTIME 80:35 ≈ elapsed 100%，带完整证据拒杀（"不 kill、不偷锁"，并指出 14:57 正落在该审计 82~100 分钟历史时长窗口内）；随后用户"链(e) 绿了"证实审计健康跑完。正确做法：验活先 `pgrep -P <wrapper>` 取 child，对 **child** 两次采样 %cpu（间隔 5s），并以 CPUTIME/elapsed 比值 + STAT=R 为主要证据（比值≈100% 比即时采样更稳，不受采样瞬间抖动影响）；证据与判死指令矛盾时带证据顶住，别执行不可逆 kill；用户要求的周期看护（每 10 分钟采样、连续两次 0% 报僵尸）要装在 child 上，不是 wrapper 上。
- **链 phase 的子进程形态异构：验活对象是"叶子计算进程"，不是固定某种 child（2026-09-15 链 h5 run5 contract-validation 实测）**：structural-audit 的计算体是 python child（上条），但 contract-validation 的 node 层（`run.mjs --phase contract-validation`）会再派一层 `pwsh -NoProfile -File scripts/validate_meta_model.local.ps1`（遗留 Pass A-O 合同验证器）——node 层 0.0% CPU、STAT SN、lsof 无打开数据文件、`pgrep -P` 无 python child，四项全中疑似挂起/锁等待，实际是 pwsh 叶子在 66.7% CPU（STAT RN）健康慢算（系统负载 ~75 下）。错误做法：按"structural-audit=python child"的单一形态找 child，找不到 python 就判挂起 kill——验证器无断点，kill = 整阶段重跑。正确做法：逐层 `pgrep -P <pid>` 向下追到叶子进程（phase 异构：structural-audit→`.venv/bin/python scripts/audit.py`、contract-validation→pwsh validate_meta_model.local.ps1），叶子 STAT=R/RN 且 %cpu>0 即健康；中间层（bash 链脚本、node wrapper）0% + sleeping 是常态。高负载下叶子 CPU 被压到 ~66% 仍属健康，别拿低 CPU 百分比当挂起证据。
- **ps 计数的两个子串误中源：GUI 应用 renderer 与 tty 名（2026-09-16 收官简报实测）**：`ps aux | grep -E "run\.mjs|render"` 数出 31 个"渲染链在飞"——全为 GUI 应用 renderer 进程（Chrome/QQ/WeChat/WPS/VSCode/Orca 的 Electron/Chromium 子进程名普遍含 "Render" 子串）；`ps aux | grep -E "b37|batch-37|s02"` 数出 24 个 worker——全为 TTY 列 `ttys002` 含子串 `s02` 的无关进程（外加 1 个无关 codex CLI）。错误做法：全行 grep 宽关键字后把计数直接当在飞数上报（虚报比不报更糟，违反"数字必须来自命令输出"的本意）。正确做法：渲染链/后台脚本在飞判据用脚本调用特征精确匹配（`ps aux | grep "run.mjs" | grep -v grep | wc -l`，实测归 0）；按分片/批次号找 worker 时匹配 command 列的文件级 token（如 `batch-37\.s02`）或 `pgrep -f`，数完抽查 command 列确认命中对象再报。同窗口两个附带小坑：长会话 Bash 的 cwd 会漂移（相对路径查询静默失败，查仓库内文件一律绝对路径）；后台慢命令的输出用 `tail` 看会截掉长 JSON 行的中段字段（linkedEntries 被截丢），要重定向到文件再完整读取。
- 僵尸 TaskStop 后必查 **stale writer lock**：`.cache/baselines/<id>/pipeline-checkpoints.json.lock`（JSON {pid,acquiredAt}）。先 `ps -p <pid>` 核实持锁进程已死才可 rm；锁文件内注明 do-not-steal/verify-owner，不要见锁就抢。
- 错误做法：整链 `phase A && B && C` 丢后台后只被动等 task-notification；发现僵尸后原样再丢一次后台。
- 正确做法：渲染链重跑改**前台分步执行**，每步输出可见、可验证、可断点续跑（用户明确指令："不要再整链丢后台"）。步骤顺序：reviewed-functions → semantic-ownership → cross-cutting-docs → reverse-work-queue → scaling_run 指纹刷新 → 三道门禁串行 → status-report → 刷 PROGRESS。
- 关联时序坑：`transition merged` 内部调 `verify_rendered()`（published 内容必须与 accepted bundle 一致），**渲染必须在准入之后跑过**再 merged；先渲染后准入的批次 merged 时报 `Published function content differs`（window-8 七连失败实例），重渲染后即可全部 merged。
- **整链后台跑的可接受形态：哨兵日志 + child watchdog + cron 只读巡检（2026-09-14 链 c/d/e/f/g 五条链实测零误杀零空等）**。上条"前台分步执行"是事故现场的重跑纪律；常规窗口的整链可以放后台，但必须同时满足三件套，缺一就回到前台分步：
  1. **哨兵日志**：链脚本逐 phase 写 `=== PHASE <x> START/END rc=N HH:MM:SS ===` 到 `/tmp/render_chain_<日期><链号>.log`，任一 phase rc≠0 立即写 `CHAIN_<X>_FAIL` 并退出，全链结束写 `CHAIN_<X>_DONE`——巡检只看日志哨兵做分支判断，不解析任务状态。
  2. **child watchdog 脚本**：独立 nohup 循环（10 分钟间隔），按 §16 wrapper/child 规则只对 `run.mjs --phase structural-audit` 的 **python child** 采样 %cpu，连续 2 次 <1% 才写 ALERT 到 `/tmp/audit_watchdog_<链号>.log`；链 DONE/FAIL 即自退。脚本注释里写死"wrapper 0% 属正常"，防止下一个看日志的人（或压缩后的自己）再犯 79393 误判。
  3. **cron 只读巡检**：定时消息只读两个日志 + `business_queue.py status` 实测数字，DONE→跑三门禁判定再入账，FAIL/ALERT→诊断修复，仍在跑→报已运行时长后**不打扰**（尤其 structural-audit 82~102 分钟窗口内别反复验活打扰）。实测效果：链 g 审计 93 分钟满速跑完，watchdog 零告警，巡检全程零干预。
- **定时指令内嵌的数字锚点与条件动作会过期，执行前用当前输出复核（2026-09-16 收官夜实测）**：30 分钟快报 cron 模板里的"unassigned 预期 3,696"与"batch-37 s02 若 452 行落盘立即点火 /tmp/b37_stage1.sh"都是建任务时的快照；数小时后实际 unassigned=8,774、b37 产线已关闭——按锚点机械执行会误点火已关闭的产线。错误做法：把定时指令的条件动作当现行有效指令直接触发；或发现数字与模板对不上当成异常去"修复"。正确做法：报数以当前命令输出为准，锚点漂移就显式标注"指令内锚点已过期，实际 X"；条件类动作（点火/重派/合并）触发前先核实其前提对象仍存在且未关闭（b37 已关闭 → 跳过不点火）；长跑后期的巡检 cron 周期性审视服务对象是否还在（§2"探针退役看任务目的"的巡检版）。
- **链间接力零空转：nohup 哨兵点火器（2026-09-15 链 h5→h6 实测）**：用户催速口径"h5 绿后零间隔……链 h6 立即点火，中间不留空转分钟"——整链 2.5~3 小时，靠 cron 巡检（30~60 分钟粒度）转递点火最少空转一个巡检周期。做法：`nohup bash -c 'while ! grep -q "CHAIN_H5_DONE rc=0" /tmp/render_chain_<日期>h5.log 2>/dev/null; do if grep -q "CHAIN_H5_FAIL" /tmp/render_chain_<日期>h5.log 2>/dev/null; then echo "$(date +%H:%M:%S) H5-FAIL-NO-H6"; exit 1; fi; sleep 30; done; echo "$(date +%H:%M:%S) H5-DONE-IGNITE-H6"; bash /tmp/chain_h6_<日期>.sh > /tmp/render_chain_<日期>h6.log 2>&1; echo "H6_EXIT_RC=$?"' > /tmp/h6_igniter.log 2>&1 &`——30s 轮询上链哨兵日志，`DONE rc=0` 立即点火下链；`FAIL` 写报警行退出**不点火**（人再诊断，绝不让失败链静默续跑）。前提与纪律：下链待渲染产物必须**已 admit**（渲染必须后于准入，本节 verify_rendered 口径），点火器只接力渲染不做准入决策；哨兵带链号防跨链混淆（§18 尾条口径）；巡检 cron 同时盯哨兵日志与点火器日志两个文件，点火器 PID 记入快报。
- **structural-audit 的耗时大头是 13 个子审计/重建，不是 blob 扫描——并行化用任务级并发，不用文件分片（2026-09-15 run3 实测 + audit_parallel.py 设计依据）**：run3 实测分布：A-I 段（43,751 文件 blob 扫描+账本 check_ref+markdown 链接）仅 ~44s；runtime152 + 7 个子审计（sequence/write/clients/legacy/current/tcc/message）各 ~8min 共 ~56min；sapi/foundation/org/leaveBed 重建 + frontend 验证 + audit_published + partition ~50min。"按仓库/文件分片"是错方向，正确设计是 13 个独立子审计/重建**任务级并发**（父进程串行保留 A-I 段与收尾段逐字原样，errors/modelChecks 按原顺序合并）。并发安全依据：子审计写的 receipts 全在 `CHECKER_RECEIPTS` 清单（presence 视图、内容无关指纹——串行审计能过 after-指纹校验正因如此），各写各的 receipt 互不冲突；4 个 `build_review` 全部只读（写仅限 main()）。**上线门禁：金标准验证**——对同一冻结状态重跑，错误数/链接数/结论与串行版完全一致才准替换（冒烟通过 ≠ 可上线；audit_parallel.py 冒烟 runtime 5.7s vs 串行 ~500s 属正常量级差，验证器待链绿后自动双跑 diff，验证未过继续单核不冒险）。
- **金标准验证的时序纪律（链 h5 run3→run5 实测）**：金标准必须产自与被验证态相同的冻结状态——链 FAIL 重跑后状态已变（新批次已渲染），上一轮的 audit 产物不能当金标准；也**别在渲染链飞行中旁跑 standalone audit.py 造金标准**（re-render 正在改 docs bytes，旁跑审计会扫到新旧混合状态，金标准作废）。正确顺序：serial 链照常先发（不为验证延迟主链 ~3h），以链自产 structural-audit.json 为金标准；其 audit 阶段 finished 后余下 phase 只写 structure/presence 视图（PROGRESS、consistency-report、receipts），不再改 bytes 输入——此稳定窗口内验证器自动双跑并行版做等价 diff + 确定性 diff。并行版上线实况（2026-09-15 晚，用户预授权门槛"验证通过则 h6 的审计阶段用它"）：verdict=VALIDATED（双跑对金标剥 checkedAt 深度全等 + 确定性 diff）后直接改 `run.mjs:53` 的 structural-audit `args` 为 `['scripts/audit_parallel.py']`——未走"整体替换 audit.py 字节"的免失效路线。代价一次性：`codeInputs`（run.mjs:198-216）把 `'scripts/run.mjs'` 固定计入**每个** phase 的 codeHash，切换使 h6 run4 全阶段重执行 58m30s（含 contract-validation 重算 13m11s 低负载红利，历史 39 分钟）；换来此后每条链审计段 12.3×。首次在链运行实测全绿：父进程 + 13 个 spawn worker（12 个 93–96% CPU 满载），并行段临界路径 594.9s + 串行尾段（audit_published 153 bundle canonical 对账 + verify_partition ≈13.5 分钟）合计 23m34s，errors=0、localLinksChecked=933,956，与串行金标全等。验证器驱动脚本坑：nohup 内嵌 python 用带引号 heredoc（`<<'EOF'`）时 shell 变量不展开 → python NameError（v1 实测），传参改环境变量或非引用定界符。

- **重跑链的日志分裂：巡检认准最新 run 的日志，别被主链日志的陈旧 FAIL 尾行误报（2026-09-15 h6 收官夜实测）**：链 FAIL 后重跑把输出重定向到 run 后缀新文件（`/tmp/render_chain_20260915h6_run4.log`），主链日志 `…h6.log` 尾行仍是旧 run1 的 `CHAIN_H6_FAIL rc=1`（18:09）——只 tail 固定主链日志的巡检 cron 会误报"链失败"，而权威终局在 run4 日志（20:04 `CHAIN_H6_DONE rc=0` + 双门禁 PASS）。错误做法：巡检只 tail 一个固定日志路径就下 FAIL/绿结论。正确做法：见到 FAIL（或 DONE）行先核该行时间戳与同前缀全部日志（`ls /tmp/render_chain_<日期><链号>*.log`），以 **mtime 最新的 run 日志**为权威终局再行动；编排链重跑时要么统一追加写同一链日志、要么在巡检 prompt 里写死"以最新 run 文件为准"，根治误读。
- **重燃"失败"的 stage/批次脚本前，先对失败日志 mtime 与下游产物 mtime 的时间线（2026-09-16 b37 stage1 实测）**：`/tmp/b37_stage1.log` 尾部停在 [4/6] 缺 `samples/batch-37.blind.json` 的断裂，但 blind/compare（12:20）、adjudication（12:45）、dispositions 终版（12:44）全部**晚于**失败日志（12:18）——stage1 昨日已在修复文件名后重跑完成并完成裁定，那份失败日志只是首跑残迹。错误做法：见失败日志就原样重燃同一脚本（按旧断点原样复_fail 或重做已完成的裁定）。正确做法：重燃前比较"失败日志 mtime vs 该 stage 全部下游产物 mtime"，产物更新即以产物为准跳过重燃——与上条"以最新 run 日志为权威终局"同源，对象从链日志换成分级脚本+产物。
- **同一 DONE 哨兵挂两个写盘消费者必并发踩死下链（2026-09-15 h6 run1 实测 FAIL）**：h5→h6 点火器与并行审计验证器都被 `CHAIN_H5_DONE rc=0` 唤醒 → 验证器 audit_parallel 双跑重写 9 个子审计 receipts，恰落 h6 run1 reviewed-functions 渲染窗口（17:58–18:05）→ after-execute 校验 `Phase inputs changed during execution` 整链快速 FAIL。排障防再犯：首判"presence 视图只保护 checker 阶段、渲染阶段对 docs 一律 bytes 视图"被后续证据部分推翻——reviewed-functions 的 inputs 是具体清单（business-proposals + denominator + catalog.sqlite + 11 个 snapshot/dependency-claims 文件），不含 receipts；再逐项排除 bundles 未变、327 个提案引用文件窗口内零改动、`.cache/blobs` 零改动、指纹双算确定性同 hash（34,528 文件）——精确机制未理论闭合，实证结论：**无并发=无失败**（run2 严格串行后同相位 PASS，失败不复现）。错误做法：点火器与验证器（或任何写 docs 的旁路任务）同时挂同一哨兵并行跑；或机制查不闭合还继续空转推理。正确做法：哨兵的全部消费者**级联串行**——re-ignite 脚本轮询验证器 verdict json（出现 `'"verdict"'` 键 +10s）才点火下链；诊断"输入漂移"类 FAIL 先列渲染窗口内 docs mtime 变更清单、区分自身渲染输出与外部写者；机制未闭合时以"消除并发 + 实证重跑"收口，不无限推理。

## 17. 渲染器证据链接必须走三分支 source_link：冻结后被删文件与 Store 惰性构造

场景（2026-09-13 window-9）：bulk 批引用的 `web/base/df-web-yewugymk` 两个 vue 组件在冻结 catalog 有、基线后被业务侧删除；`reviewed_functions.py` 的 ev() 原实现手拼 `[{rid}](<{source_path}:{line}>)` 裸 live 链接 → 合同校验 24 死链 ERROR。

- 错误做法：
  - 渲染器对证据链接手拼活树路径（catalog 的 source_path 字段）；
  - 把被删源文件恢复回业务树来"消灭"死链——禁止动业务树，修渲染器；
  - 修复时在渲染入口 eager 构造 `Store(...)`：回归测试用 fixture cache root，过不了 Store 的 unsafe-root 检查（`test_actual_renderer_uses_effective_version_and_audits` 实测报 1 error，返工一轮）。
- 正确做法：
  - 证据链接统一走 `frozen_source_links.source_link(f, line, label=rid)` 三分支：live 命中 → live 链接；live 漂移 → drift-warning 链接；live 缺失 → 冻结受限库链接（惰性建库，仅 live missing 分支需要时构造 Store）；
  - 配套测试夹具指向真实本地合成文件，不用不存在的 `/synthetic/` 路径；
  - live 分支输出与旧实现逐字节一致，渲染产物无须全量重写。
- 死链计数陷阱：合同校验报 24 死链 = **8 个引用 × 3 个文档**（business-function-requirements / function-chain-index / functional-inventory 由同一段代码三写）；归因时先除以文档数再定位引用集，别把乘积当独立引用数。
- **证据备份按类清零，不按次打补丁（2026-09-15 链 h5 二连败实测）**：三分支 source_link 上线后链仍会 FAIL——`reviewed-functions` 阶段报 `file-unavailable-or-unsafe` EvidenceError，根因是业务侧在项目进行中**持续删除**已捕获文件（h4 通过→h5 期间又删 76 个，其中 67 个无冻结证据）。run1 只补了当次报错引用的 2 个文件（batch-02/20 的 15 条 FUNC 链指向 `df-web-zhushujugl`，从冻结 blob 补 1496+249 行），run2 撞上另外 65 个再败——每撞一次补几个是打地鼠。正确做法：一次全量清点"工作区已删除 ∧ 冻结证据未备"整类文件（catalog 全集 vs 磁盘 vs `.cache/readable-evidence-v1`），从冻结 blob 批量补备（实测 67 文件 6,863 行/134 脱敏，只写 readable-evidence 不碰业务树），把该类清零——h6 及后续链对此失败类免疫。链启动前预检清单固定加这一项。

## 18. 已渲染 bundle 的撤回与重准入（retract+readmit）；打包期硬不变量 defer 注册表

场景（2026-09-15 链 g FAIL 事件，返工 ~50 分钟）：链 g 全部渲染相完成、linkedEntries +5,838 已发布，结构审计报唯一错误 `inpatient-leave-bed-frontend-shared-entry-false-ownership`——bulk-batch-27 认领了 5 条"离床前端审查"声明的共享入口（多菜单 handler，仅 ruKouDz=liKaiChuangWei 分支可达离床；该审查硬不变量禁止任何 FUNC 归属）。amendment v1 只能新增归属、不能移除（§14），唯一出路是整包撤回重准入。

- **打包期就挡住禁区条目（防重于治）**：
  - 错误做法：bundler 只做 clash-defer（已有归属冲突）就放 own/read 进 ownership；各专题审查声明的"禁止归属"集合靠协调器记忆规避，结构审计 FAIL 才发现。
  - 正确做法：`bulk_line_bundle.py` 内置硬 defer 注册表逐条比对——已有两例：`SEQUENCE_SAPI_ROOT_ID`（batch-11 误认领先例）与 `LEAVE_BED_SHARED_ENTRY_IDS`（batch-27 新增，从 `reviewed_leave_bed_frontend_enrichment.verify_review()['sharedEntriesDeferred']` 动态取）。命中一律 deferred，理由注明"留待显式 transfer protocol"。今后任何专题审查新增"禁止归属"硬不变量，第一件事是把集合注册进 bundler，别等审计 FAIL 再撤包。
- **retract+readmit 鸡生蛋（两次失败换来的固定顺序）**：已准入且被失败链渲染过的 bundle，撤回后重准入必撞两层残留——先 `Existing FUNC needs an explicit amendment`（reviewed-functions 渲染已把该包 480 个 FUNC id 烘进 canonical reviewed-functions.jsonl），修完又撞 `Existing ENTRY owner needs an explicit amendment`（semantic-ownership 渲染还持有该包 ownership 行）。
  - 正确顺序 = 分阶段重建：只跑 `run.mjs --phase reviewed-functions`（冲掉 FUNC id，实测 30,863→30,383）→ admit 仍报 ENTRY 冲突 → 只跑 `--phase semantic-ownership`（冲掉 ownership 行）→ admit 成功 → 再启动完整链跑余下 phase。诊断 replay 必须与 admit 完全同入参（同 §15 duplicate_results 口径，换加载路径会得假阴性）。
  - **readmit 后的下一条链必须从 reviewed-functions 起步完整跑——"余下 phase"不是从中间相位续跑（2026-09-15 链 h3 漏相位实测）**：上条分阶段重建完成（H1 reviewed-functions 01:17 → H2 semantic-ownership 01:36 → 27 修正版 readmit 01:44 成功）后，h3 编排器把"再启动完整链"排成了从 cross-cutting-docs 起步的续跑——admit 发生在 H1/H2 之后、proposals 输入指纹已变，漏排的渲染相位不会自动补跑，batch-27 修正版 1,063 条（478 FUNC）从未入正典：structural-audit 报唯一错误 `business-proposal-canonical-drift`，整链 FAIL，06:02 重排 h4 完整链（reviewed-functions 起）才入账。早期症状：admitted-not-yet-rendered 挂着不动 + status 的 linked/unassigned 数字跨窗口静止。错误做法：为省渲染时间让新链从"上次已跑过的相位之后"起步，或按链号顺序机械接力而不对照 admit 时刻。正确做法：admit 时刻之后启动的链，起点一律是 reviewed-functions 的完整渲染链（准入已改指纹，render checkpoint 自动失效重渲染，无需也不应手工挑选起点）；排链时逐渲染相位核对"执行时刻 > 最近一次 admit 时刻"再点火。
- **撤回操作纪律（不可变证据的延伸）**：原 admitted bundle 字节整体归档到 `working/<job>/retracted-<时间戳>/` 并记 sha256；补丁只改 working 副本；证书用**原复核 task** 重签并追加撤回 finding；**绝不弱化 audit.py 的不变量检查**让 FAIL 变绿——修数据不修门禁。
- **程序化补丁 proposal 前先读真实 schema**：`rootDisposition` 实际结构是 `{version, contextPath, contextSha256, totalEntries:int, ownedEntryIds:[...], deferred:[{entryId,reason}...], excluded:[...]}`，不是 `{owned,deferred,excluded 计数}`。按假设结构写的补丁脚本 int+list 崩在写盘前（磁盘文件核实未动），修正后一次过——改任何 bundle JSON 前先 Read 真实字节，别凭印象写字段。
- **撤 ownership 行后的悬空清理**：只拥有被撤条目的 FUNC 必须连带删除（batch-27 两个 handle-menu FUNC 清空，480→478）；claim 经原 bundle 的 `ownership.claimIds` 定位一并删，保持 CLM 与 ownership 行 1:1（1063=1063）；ownedEntryIds、deferred、functions、claims 四处计数同步改，改完重跑 check。
- **后台串行准入序列的并发竞态**：以为已死的旧准入循环 PID 其实还活着（child 阻塞在 0% CPU 永不 publish），与新循环并发跑不同批次。处置：ps 核实后 kill 整条旧序列并确认无半 publish；**文件落盘是 ground truth**——batch-29 已被旧序列准入但日志行丢失，新循环跑到 29 时 1 秒 no-op 返回 rc=0。别从"日志里没有"推导"没发生过"。
- **链失败后盯旧哨兵的 cron 必须删**：旧巡检 cron 等 `CHAIN_G_DONE` 永远不会来（链 g 已 FAIL）；先删旧 cron 再为新链（哨兵带链号，如 CHAIN_H3_*）建巡检，防止跨链混淆（三件套形态见 §16）。

## 19. 盲测监考与机判评分：先疑评分器、再疑答案键、最后才疑答卷（2026-09-15 首轮 58 题实测）

场景：盲问答题库（generate_bank.py 产物 questions.jsonl）由独立终端作答（DISPATCH 包代码块；答题终端可能由用户方开——首轮即用户方开的 term_2165e8ca，收到同步后按 DISPATCH 文档监考流程待命，**不重复开测**）、答卷落盘 working/ 后，本体担任监考+评分。首轮实测 58 题：56/58 对、0 事实性错误，但修到这个结果须按固定排障顺序。

- 错误做法：
  - 机判 diff 报不一致就把该题判答卷错。实测三簇"不一致"**全部是评分器口径问题而非真错**：① null vs 0 约定差（答案还附了"无记录"说明）；② 答案超纲（多报了提问范围外的字段）；③ 题库存键形状与提问形状不对齐（键存的是单元记录 keys/source，问的是 repo/file/action）。
  - 发现整类题键字段全 null 就判"无法机判"绕过。ui-action-units 类 10 题键的 repo/file/action/line 全 null 是**题库生成器抽取 bug**（取错层级——单元记录没有顶层 repo/file/action/line，在 `source.path` / `handlerExpression` / `evidenceReferences[0].handlerRange` 里）。
  - 修键直接改原答案键文件——污染评分基准、丧失可复验性。
- 正确做法：
  - 监考纪律：评分**前、后各验一次** answer-key sha256 未变；结论与全部产物只写 working/。
  - 机判不一致先按簇归类（同因题号连号成簇），逐簇看 diff 实质再定性——约定差/超纲/形状不对齐都修评分器的别名与按类映射，不改答卷判错。
  - 键字段全 null = 生成器取错层级：回生成器读该类目抽取段定位 bug，从**同一冻结源**确定性重抽（映射 repo←source.repo、file←source.path、action←handlerExpression、line←evidenceReferences[0].handlerRange），产物落 working/、原键不动、全量 diff 留痕；键原值为 null，无答卷信息泄入。
  - 区分 key-wrong 与 answer-wrong：答卷 id/path 精确、只多报了键值为 null 的字段 → key-wrong（QA-021 先例），顺带暴露元模型缺口（SAPI 序列根 endpoint 的 method 在 catalog 为空 → 登记待核项，不当答卷错误计）。
  - 自由文本题不机判：逐题人工对齐键语义（数字精确命中即算对齐），标人工复核。

## 20. ownership-transfer 协议：先读 validate() 合同全文再定形；缝必须纯旁路（2026-09-15 v1→v3 三轮返工；同日生成器+端到端夹具完成）

场景：ownership-transfer 工具（`scripts/business_transfers.py`，解锁 4 个 ADMISSION-BLOCKED PRB 停靠批的 §18 遗留）。v1"绕圈生成器"、v2 changes/parent 依赖两版都基于对 bundle schema 的假设设计，读到 validate 合同关键行后 v3 大幅简化定形。

- 错误做法：按印象中的 schema 设计协议——以为 bundle 的 `entries` 是结构化列表、以为转移要改写粗组 FUNC 事实。v1/v2 的转移语义与依赖链全部白写，两轮返工。
- 正确做法：
  - **设计任何改写/转移协议前先读 `business_amendments` 的 validate 合同全文**（27 字段；投影须摘掉 proposalKind）。字段语义（prose vs 结构化列表）决定协议形状：FUNC 的 `entries` 是 prose 散文字段，ownership 真正的登记处只有 owners map——所以 v3 = 只建新方法级 FUNC + 移动 owners + `transferredFrom` 台账，**原 FUNC 事实逐字节不动**（batch-13 等历史 bundle 记录零风险、current_view 零变化）。
  - 组合缝只做在 `business_amendments.replay()` 一处：`effective()` 经 replay 自动带上转移，`load_accepted` 零改动；接收方条目映射从 ownership map 推导，**不能迭代 FUNC facts**（entries 是 prose，见 business_transfers.py 头注）。
  - **旁路金标准（协议改动的硬验收线）**：无 transfers 时 `effective()` 必须与编辑前逐字节相等（实测 db9aed65…c1ede233 逐位一致）——转移缝在零转移场景是纯旁路，现行 amendment 与全量审计不受影响。
  - `verify_rendered` 对已转移条目天然通过（比的是发布物 vs 当前有效归属，两边都是新主）；真正缺的是台账对账：原作业不可变条目必须等于 transfer 台账的 fromRecord——加受门控对账分支 + transfers 审计环（零转移时输出零变化）。
  - transition 契约：空 supersessions 即"现有义务在新记录上复检 + 链 hop 累加"，纯 entries 释放场景直接适用，无需新 transition 种类。

### 20.1 生成器与端到端夹具（2026-09-15 夜实测：夹具抓到 2 个真缺陷）

生成器 `tooling/ownership-transfer/build_transfer.py`（PRB 批证据→可签 bundle，4 批 78 FUNC/101 入口契约干验全 PASS）+ 夹具 `tooling/ownership-transfer/fixture_end_to_end.py`。端到端夹具**抓到了契约干验抓不到的真缺陷**，两个都是可复用的模式：

- **缺陷 1（新 record 类型的形状选择）：transfer record 塞进 `history` 数组会撞消费方的形状假设**——`source_map`/`evidence_sources` 按 amendment 形状遍历 history，撞上 transfer 记录直接 KeyError 'sources'。
  - 错误做法：把 transfer 创建事件当作一种"amendment 追加"复用 `history` 通道。
  - 正确做法：与 bundle 根同构——transfer record 自身 `history=[]`，创建元数据入 `origin`。**给既有容器新增 record 类型时，先 grep 全部 history 消费方，形状走"根同构"而不是"塞进现有数组"**。
- **缺陷 2（publish 的 link 前盲区）：publish 成功 ≠ compose 可见**。写入 temp 文件再 publish 的两步流程里，temp 文件不被 `transfers/*.json` glob 命中，link 之前所有 `replay()` 都看不到该 bundle——publish 自身通过，下游 compose 却空读。
  - 正确做法：**glob 可见性是 publish 语义的一部分**。顺序必须是：link → compose 终验 → 失败 `unlink` 回滚。任何"写 temp → 后置 link"的发布流程，终验必须放在 link 之后。
- 夹具验收形态（FIXTURE-PASS 断言集，后续同类工具可照抄）：/tmp overlay 隔离 + 合成复核身份仅夹具内；断言 `movedWithLedger`（台账条数=转移数）、`deferUntouched`（未转移条目逐字节不变）、`newFuncsInView`、`prePublishOverlayEqualsProd`（publish 前生产树零写入）、`replayDeterministic`（重放两次逐字节一致）、二次 publish 报 already-admitted。
- 双签派发走 `tooling/ownership-transfer/DISPATCH-transfer-signing.md`（粘贴即用两终端流程）：终端 1 分析师逐条核对 claims↔author-analysis + 台账↔disposition；终端 2 复核者**对抗式对账 fromJobId/fromRecordSha256** 后签 transfer-review.json。publish（含 compose 终验）由本体在双签齐后执行。
- 状态：4 批 2026-09-16 双签齐备并完成 publish（生产实录与账务模式见 20.3）；QA-021 暴露的 SAPI 序列根 endpoint method 空值仍是元模型待核项。

### 20.2 复核者签署实录：reviewerTaskId 不在 queue.sqlite；多批复核别逐批跑 bt.check（2026-09-16 4 批双签实测）

- **reviewerTaskId 的登记位置**：queue.sqlite `jobs.reviewer_task` 列只在 accepted 转换时回填，review-ready 状态恒为 NULL——在队列里找不到登记会误判"未登记身份"（本次排查耗时最长的弯路）。权威登记两处：① `reviews/business-queue/working/transfer-reviewer-tasks-<日期>.json`（jobId↔reviewerTaskId 对照表，"不得自造"，每批独立 id）；② Orca 编排 Run 任务表 `orca orchestration task-list --run <run_id> --json`（免绑定只读）。签署前另需确认本终端即登记的复核者终端（run 内 ctx→term 派发映射 + 进程 cwd 对得上）。
- **多批复核的 replay 性能坑**：`bt.check` 每次调用内部都做一次全量 `amendment_replay`（~5–6 min），逐批复核 = N 次全量 replay。正确做法：`from business_amendments import replay, legacy_owned_entries` 单次重载，逐批直接调 `bt.validate_transfer(p, states, owners, legacy)`——契约校验等价，4 批从 ~4 次全量 replay 降为 1 次。
- 实测结论：4 批（101 转移入口）台账对账 mismatch=0、proposal sha256 与分析师背书逐位一致、行号回源全量人工命中，全部 accept 并按登记表逐批签署；签署后终验 = 提案 sha256 复测字节未动 + transfer-review.json 就位。

### 20.3 生产 publish 实录：多批必须单进程全程串行；transfer 流派账务绕开 transition()（2026-09-16 4 批 publish 实测）

用户确认 publish 后的 4 批（78 新 FUNC / 101 转移入口）一次跑通，全链无返工，但三件事是源码实读/首航才确认的可复用结论：

- **多批 publish 全程串行是锁语义要求，不是保守选择**（用户问"能否流水线加速"时的 publish 源码实读结论）：
  - `publish()` 的 `fcntl.flock(LOCK_EX)` 从读 proposal/review 字节起持有到 link+fsync 完成，两次昂贵 `amendment_replay`（落账前图验证 + link 后 compose 终验）都在锁内——批 N+1 想提前进锁做 replay，唯一途径是把校验挪到锁外，正是被禁止的形态。
  - 批间不独立：每批 admission 都改 owners 图（转移搬入口归属），代码注释明写 "Validate against the exact graph state this transfer will commit to"——后批 `validate_transfer` 必须对前批落账后的图验证；锁外并行 replay 拿陈旧图放行 = §11 链飞行 admit 同类竞态。
  - 锁外可并行的只有冻结字节复查/`validate_review` 这类廉价只读预检，启动发布脚本前一次做完（4 批 sha 逐位复核）即可，对锁内墙钟无贡献。
  - 实测节奏 ~1,410–1,440s/批（大头是 2 次 replay），4 批共 5,694s；正确形态 = **一个后台脚本顺序循环全部批次**（并发起 4 个 publish 进程只会 flock 排队或撞 already-admitted no-op，无收益）。未来提速正路（改门禁代码、需用户批准）= 按 bundle 增量失效的 replay 缓存，锁内段 2×replay → 1×。
- **transfer 流派的队列 job 抵达 accepted/merged 时 `transition()` 不可用**：状态机 accepted 校验按 queue job id 找 `business-proposals/<jobId>.json`，而 transfer bundle 落盘在 `business-proposals/transfers/prb-*-transfer-v1.json`、其 `jobId=prb-…` ≠ 队列行 id（`p0-*-v1`）——`stage --state accepted` 必报 bundle 缺失，transfer 是首个抵达该状态的流派、无先例。先例处置（本 session 定式）：**direct UPDATE `jobs.state`（review-ready→accepted，三门禁全绿后 →merged）+ coordinator 事件**（`coordinator-transfer-admitted`/`-merged`，detail 带 transferJobId/proposalSha256/reviewSha256/newFunctions/transferredEntries），沿用 20.2 的 reviewer-dispatch/review-receipt 同款账务模式，不动状态机代码。
- **publish 后点火渲染链的操作坑**：`run.mjs` 无 `--help` 且未知参数照样开跑——前台探测会撞 120s 工具超时被截断；点火前先 ps 查残留半跑进程 + 查 writer lock，正式链一律后台任务跑。后台链若经 `| tail` 管道启动，输出文件在进程结束前全空（管道缓冲）——判活用 ps + docs 产物 mtime，别把"输出文件空"误判为死链。
- 附带（第二次复发才记）：queue.sqlite `jobs` 表主键列名是 `id` 不是 `job_id`——验证 SELECT 写错列名会误报"登记失败"（UPDATE/INSERT 实际已成功，以 events 行数与回读为准）。

### 20.4 transfer 首航后渲染链 FAIL：effective() 双视图过滤式不对称（2026-09-16 首链实测）

4 批 publish 落账、accepted 账务完成后点火的首条渲染链在 **semantic-ownership 相位中止**：`RuntimeError: 归属引用了未定义功能`（`scripts/semantic_ownership.py:188`）。这是端到端夹具（§20.1）抓不到的缺陷——夹具只验 publish 语义，不跑渲染链相位。

- **根因：publish 侧与渲染侧的 effective 视图过滤式不对称**。`compose_transfers` 给转移新函数打 `origin.kind='transfer'` 且 `history=[]`；publish 侧 `effective_with_transfers` 的过滤式含 `'transfer'`，而渲染侧 `load_accepted()` 实际走的 `business_amendments.effective()` 过滤式只有 `'bundle' or s['history']`——78 个新 FUNC 被从**函数集**滤掉，但 `replay()` 末尾 `compose_transfers` 已把 101 条**归属表**指向新 FUNC → 函数集/归属表不对称，语义归属相位必然爆炸。
- **正确做法**：给容器新增 record 类型时（§20.1 的 history 同构教训之外），必须枚举**所有"函数集/归属表"双侧消费的视图**逐一对齐过滤式——publish 侧视图全绿不代表渲染侧 `load_accepted` 路径过；新流派（transfer/amendment/未来其它）首航后必须真跑完整渲染链才能宣称闭环。修复=一行过滤式对齐（`effective()` 补 `'transfer'`），动手前先核实 `verify_rendered` 对 `functions` 的用法无副作用（transfer 函数被滤掉时它按 jobId 选函数会静默 `selected` 为空——同根因的第二个受害者）。
- **诊断路径（可复用）**：先量化"owners 引用但 funcs 缺失"的 id 集合——旧码 replay 下 missing=78、全部 `FUNC-PRB-*-V1` 且逐条溯源到 `transfers/*.json`，与 publish 回执 newFunctions（9+19+20+30）严丝合缝 → 直接坐实不对称而非数据损坏。修复后 reviewed-functions 应 31,069 → 31,147，数字对上才算修对。
- **附带：`| tail` 管道吞掉 node 真实退出码**——链收尾命令是 `node … | tail -60` 时，任务通知的 exit 0 是 **tail 的退出码**，链实际 FAIL（输出止于 RuntimeError 相位、后续相位产物全缺）。链成败判定一律看相位产物齐全 + 输出末行内容，不信任管道退出码假绿；这与 §20.3"tail 管道缓冲致输出文件全空"同源，判活与判死都不能依赖管道侧信号。

### 20.5 transfer 首链门禁连环落解：分析师短前缀 id 渲染期规范化 + SWU 快照选择性再生（2026-09-16 首链收官实测）

20.4 的 effective() 过滤式对齐生效后（semantic-ownership 相位通过，reviewed-functions 31,069→31,147，+78 与 publish 回执严丝合缝），同一条链继续在后面两道门禁连环 FAIL。两处都是 transfer/新流派首航才暴露的可复用模式：

**FAIL 1（contract-validation ERROR=8，全 undefined-id）：分析师著述字段携带短前缀 id，validator 只认全长主定义。**

- 根因：3 个 transfer 批的分析师字段用短前缀简写（`TBL-6629` 代 `TBL-6629b29fa25ef1a1e7b8…`，`ENTRY-f07c` 同理；批次级定位 churukufs 5 / pishiguanl 3 / pharmacy 22 处），生成器渲染面板 md 时原样落盘——validator 按去重 id 计 8 条 ERROR、渲染产物中实测 28 处短 token。
- 诊断要点：① 验证器错误表里是**截断显示**的短 id——先读 json 侧车拿全长 id 并确认全长**有**主定义（有定义仍报 undefined ⇒ 病在引用侧写法，不在定义侧缺档）；② 短前缀唯一性要在**各自命名空间定义域**内核对（TBL 前缀只对 `database-objects.jsonl` 匹配、ENTRY 对 `function-entry-denominator.jsonl`；6629/7e50 的表面"歧义"是跨命名空间误并，逐域匹配后 8/8 唯一）。
- 正确修法：**渲染期规范化**——在 md 发射点（两块面板 + functional-inventory 共三处）加短前缀→唯一全长解析 helper（先例 `_canon`），**不动 bundle 字节、不动 catalog jsonl**（分析师背书 sha 绑定字节；verify_rendered 比的是 proposal↔jsonl，md 面板单独生成——动字节=作废双签）。上线前先干跑：全部短 token 在定义域内唯一解析通过（28/28）再起链。
- 连带预期：改了 phase 脚本即变该 phase codeHash，run.mjs 使其 checkpoint 失效必重跑（正确行为非故障）——链重跑时该相位回到队首属预期，别当异常排查。

**FAIL 2（regression python failures 1 + errors 2）：SWU 快照内嵌归属过期；对抗测试以真实 reviews/ 目录为夹具。**

- #2/#3 同根：`reviews/semantic-work-units/` 快照内嵌 partition 时点的 existingOwnership 与输入指纹；transfer 落账后 canonical 前进（101 入口改指）+ 上游漂移（9 项输入中 `reviewed-entry-ownership.jsonl`、`links.sqlite` 两项）→ oracle 比对快照内嵌归属 vs **当前** canonical，78 个 unit（恰=transfer 新函数数）报"原归属污染"。`PublicationBoundaryTests` 更直接以真实 `reviews/semantic-work-units/` 为夹具基座，`prb.verify_original_catalog` 用真实 summary 指纹对**活体**上游文件——`links.sqlite` 单独漂移就够首次 invoke 即炸。
- 正确修法（§5"衍生工件内嵌快照会过期"的选择性再生版）：**只再生 `reviews/semantic-work-units/`**（分母未变 → 分区同构，仅内嵌归属+指纹刷新，实测 ~1 分钟）；**不动 `reviews/parallel-batches/`**（在飞批次登记在那里、测试也不读它）。再生范围按"哪个目录内嵌了过期态"逐个判定，不整包重生成。
- #1（合成夹具缺档即崩）：对抗/合成测试对定义域文件必须加**存在性守卫**（缺档报缺、不抛崩）——`_defined_ids` 加守卫后 26 tests OK。附带：unittest **discover** 模式才会把 tests/ 加进 sys.path（直接跑单测文件时 import 布局不同）。
- 收口纪律：组件级全绿（对抗套件 14/14 + 指纹漂移 NONE + 守卫测试 26 OK）之后才起整链重跑，以链上 contract-validation 真实 PASS 为准——干跑通过 ≠ 门禁通过。

### 20.6 首链第三道门禁：structural-audit 台账 provenance 校验缺 toJobId 分支（2026-09-16 首链收官实测）

20.4/20.5 修完后同一条链在 structural-audit 仍 FAIL，唯一错误 `business-proposal-canonical-drift: Transfer ledger provenance does not match this job`——transfer 首航暴露的第三类、也是最后一类门禁缺陷。

- **根因**：`audit_published`/`verify_rendered` 的台账 provenance 校验只有 from-record 等值分支（按 fromJobId 强判归属）；transfer 作业在台账上的 provenance 是 **`toJobId` 指向**——fromJobId 强判必然误伤 transfer 的 to 侧作业。又是 §20.4 同款形态：**新流派的每个既有校验点都要枚举"它按什么键认身份"**，publish 侧绿不代表审计侧的台账分支认识 transfer。
- **修法**：台账记录带 `toJobId` 时二分——原属作业走 from-record 等值分支（现行为不动），transfer 作业走 toJobId 指向分支。
- **两个可复用机制事实（修门禁代码前必查）**：
  - **FAIL 检查点不会被复用**：`canReuse` 要求 `status==='finished' && exitCode===0`——FAIL 相位的 checkpoint 天然失效，改代码后重跑该相位必然执行，不需要 --force，也不用担心沿用旧 FAIL 结果。
  - **`pipeline_contracts.mjs` 的 extraCode 已含 `business_proposals.py`**——改它即使对应相位 codeHash 失效。动手前先确认目标脚本在 codeHash 覆盖范围内，否则改完相位不重跑、白修。
- **修复验证节奏（比起整链省一轮）**：先**独立复跑 `audit_published`**（152 作业 + 4 修订 + 4 transfer 全部 canonical-facts-match，~811s）拿到修复证据，再起整链收尾——其余相位全复用 checkpoint，仅 structural-audit 因 FAIL 检查点强制重跑、status-report 因输出变化跟随。整链三门禁全绿后 4 批 merged（119→123，78 FUNC / 101 入口移交）。
- 至此 transfer 流派首链三类门禁 FAIL 全部闭合：effective() 过滤式（20.4）→ 短前缀渲染规范化 + SWU 快照选择性再生（20.5）→ 台账 provenance toJobId 分支（本条）。**共同教训：新流派首航后，渲染链三道门禁每一道都可能各藏一个"不认识新 record 类型"的校验点，逐道修复是预期路径，不是异常。**

## 21. broken FUNC 断链断点清单：判据用状态列 open 段，不用调用表 unresolvedCalls（2026-09-16 重预分析实测）

场景：从 `docs/meta-model/data/` 评审数据湖为 broken FUNC（`reviewed-functions.jsonl` 的 `closure=broken`，实测 31,147 条中 partial 28,586 / broken 2,561）推导断链断点清单，供 business-queue 派发补证（产物落 `reviews/business-queue/working/gap-preanalysis-<date>/`）。

- **错误做法（0915 轮已返工）**：用调用表 `unresolvedCalls` 当断链判据。实测该列 Java 侧恒空、非 Java 侧 20,381 条 70%+ 是库噪声，而 broken 以 Java 链为主 → 判据整体落空，旧产物仅 468/2,561 FUNC 有断点行，整体作废重做。
- **正确做法**：判据 = 各数据源状态列（`status`/`scope`）的 **open 段**。状态列都是 `;`-分段串（首段=已确立，后段=缺口），各文件列语义全景：
  - `reviewed-functions.jsonl` → `closure`（partial/broken，总体分母）
  - `reviewed-entry-ownership.jsonl` → `status`，主体 `reviewed-source-intent;partial-business-owner;other-callers-and-runtime-open`
  - `unassigned-entry-queue.jsonl` → `status`，主体 `unreviewed-business-ownership`
  - `function-candidates.jsonl` → `status`，统一 `candidate;business-result-boundary-unreviewed`
  - `api-contracts.jsonl` → `status`，统一 `static-contract;runtime-registration-unverified`
  - `frontend-api-matches.jsonl` → `status`，`path-match-single;transport-unverified` / `unresolved-path-or-external-api`
  - `reviewed-function-evidence.jsonl` → `scope`，统一 `source-read;not-runtime-validation`
- **open 段判定规则**：段 `endswith('-open')` / `startswith('partial-' 或 'not-')` / 含 `unreviewed|unverified|unresolved|ambiguous` / `== missing-server`。必须对状态列全量段值做白名单核对再投产（entry status 35 个段值 = open 18 / closed 17，核对后才零误命中）。
- **join 路径**：FUNC ← `reviewed-entry-ownership.jsonl` 的 `functionIds`（broken FUNC 无命中本身即一类断点）；ENTRY(api) 的 `assetId` → `api-contracts`；FUNC 的 `evidenceIds` → EV(repo,file) → `frontend-api-matches`。
- **反证排除（防重复派发）**：`rpc-links.jsonl` 命中 broken 面的链接（实测 1,026 条）全部 `static-single-candidate + serviceMatchProven=true`——已闭环调用方边，只能作断点的调用方明细，**不构成断点类别**（首版脚本曾把 rpc 计为独立断点类别，反证后剔除重跑）；`queue.sqlite` 是任务生命周期 state 非断点判据；`unassigned-entry-queue`（8,774）与 rpc clientApi（7,485）无法按 FUNC 归属，不进清单。
- **验证纪律**：FUNC 全覆盖 + 零空断点 FUNC + 每类别抽样（含离群最大）用独立代码路径重算 + 口径不明写 BLOCKERS.md 不猜（如 closure 的 partial/broken 边界不可从状态列反推）。frontend 断点计数按 FUNC 曝光计（同一文件跨 FUNC 共享），不是全局行数。

## 22. broken-repair shard worker：合并前先校验 subagent 结构化输出（2026-09-16 shard-08 实测：215 FUNC/822 断点全片，通用自检全 OK 一次签回执）

场景：断链修复 shard worker（DISPATCH-broken-repair）按仓库 lane 派多 agent 并行产出结构化判定 JSON（`entries→kind/owner/extra` 多段嵌套，每段带 resolution+evidence+note），本体合并成 shard-summary 后跑 DISPATCH「通用自检」。**通用自检只验合并后产物**——subagent 原始输出的质量缺陷必须由合并前独立校验环节拦截，否则报错定位不到具体 agent，混进合并器返工成本更高。shard-08 实测三类（全部合并前拦截，未污染合并产物）：

- **evidence/callers 数组混入字符串元素**：校验必须逐元素断言形状 `isinstance(e,dict) and isinstance(e.get('line'),int) and line>0`（外加 file 非空），字符串元素规范化/剔除后再进合并；只 `json.loads` 整文件是不够的。
- **analytic-closed 段 evidence 为空**（lc-zy/jj-zy 实测 89 处 owner 段）：先查同段 `callers`——callers 带完整 file+line 时**整体批量提升为 evidence**（提升前逐条过形状断言），不要直接降级判定，也不用重派 agent。
- **`extra.category` 被写成 `+` 连接的复合类别**（jj-mz-sqd 实测 `other-branches-unreviewed+partial-multi-result-ownership`，同 ENTRY 两类判定合一）：合并器按 category 精确集合匹配会漏接，产生假 gap；匹配侧一律 `category.split('+')` 拆分归一后再比对。根因是派发 brief 未约定输出契约——**brief 显式写明"一个断点一个 category，多类判定拆多条输出，禁止自创复合类别"**，合并器拆分归一只作防御。

配套纪律：合并前校验脚本一次覆盖全部 lane 文件（`resolution` 枚举合法性、closed 段 evidence 非空、元素形状），输出按文件×缺陷计数，清零才跑合并器；429/403 阵亡鉴别与补位沿用 §2（本片实测 weekly 额度窗口耗尽同 5-hour 窗口口径：停派、恢复后重派，产物零落盘即重判）。

### 22.1 回执结清三分法：summary 漂移 ≠ 产物漂移，验收以实盘重算为准（2026-09-16 12/12 回执验收实测）

场景：broken-repair 12 片回执验收，4 片 approvals 登记的 sha 与磁盘不一致——同一表象（sha mismatch）下藏着**两种性质不同**的成因，一刀切"sha 不匹配即拒"会误杀完工片，一刀切"接受漂移"会漏掉真坏数据。

- **自洽漂移 → 接受并重登记**（shard-10/12）：funcs 实盘=期望、totals 重算=summary，sha 漂移只是 worker 完工后自跑自检**重写了 summary**（聚合统计属可再生视图——与 transfer proposal 那类必须字节冻结的证据性质不同）。处置：以磁盘终态 sha 重写 approvals 行，三板复核过即结清。
- **不自洽漂移 → 拒绝自动结清**（shard-04）：summary `analyticClosed=63` vs FUNC-*.json 实盘重算 281、内部 `sum=795 ≠ funcs=212` 自相矛盾——此时**产物 FUNC-*.json 本身全部存在且 category set 与期望一致**（坏的是 summary 不是产物），但按"不替 worker 闭环"纪律协调器不得擅自改写已登记产物，报用户裁断（worker 重写 summary，或明确授权"协调器就地按 FUNC-*.json 实盘重写 totals"）后才修。
- **验收三板顺序**：taskId 对照 → sha 比对（不一致先分自洽/不自洽两种性质）→ funcs/totals 对实盘逐文件重算自洽。判据永远是实盘产物重算，summary 只作交叉核对。
- 用户口头报的总量同样要实测核对（用户报"FUNC 总产出 2,923"，逐片求和实测 2,561——2,923 是 analytic-closed 2,919 的串号；同 §3"数字必须来自命令输出"）。
