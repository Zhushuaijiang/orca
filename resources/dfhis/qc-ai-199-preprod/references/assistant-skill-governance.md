# 院内个人技能范围与删除（2026-10-29）

来源：用户指出新增个人胶囊进入全院共享市场，并要求后台可关联科室/病区、个人/科室/全院三模式及删除。实现与验收见 qc-ai `artifacts/skill-governance-20261029/`。主实现 305af305，PostgreSQL 删除修正 9571fa98；.9 常用弹窗与本人范围选择 a77f6217。

- `assistant_personal_skill` 是内容/版本注册，不能用“上传到院内节点”推导“已同意全院共享”。没有显式策略的旧记录与新增记录一律默认个人；共享市场必须在正文下发前按医院、创建人及当前范围过滤。
- 范围策略按 `(hospital_id, operator_id, skill_id)` 稳定身份保存，独立于版本/设备/内容 hash。当前复用 `system_runtime_config` 的 `skill-share:<identity digest>` 键，JSON 保存 visibility/departments/wards/revision/deleted；不把后台治理参数塞入技能正文或胶囊元数据，不需要数据库表迁移。代码见 `assistant_skill_governance.py` / `assistant_skill_sharing.py`。
- 个人仅创建者可浏览；科室模式至少关联一个科室或病区，可多选（分别≤16，与客户端目录范围上限一致），匹配任一项可浏览；全院仅限本部署医院。JWT 用户用服务端科室授权，不能用查询参数冒充科室。集成客户端范围须来自 HIS 当前登录职工的权限接口，由主进程受保护通道确认；不能以患者科室、全院字典或渲染层查询参数代替。操作者/医院/院区不匹配或权限缺失时不开放科室技能。
- 后台管理范围/删除限管理员，读取治理列表可允许质控员。用户于 .9 明确要求在客户端新增/编辑时选择个人、科室或病区、全院：本人可经同步接口显式提交 sharing + base_revision，只能操作认证归属自己的技能；后台仍能统一管理。未提交 sharing 的后台补传保留旧策略，不能重置管理员/创建者的设置。新版本同步不重置范围，旧客户端不带 base_revision 也不能复活管理员删除的逻辑技能。
- 删除应软删同一创建者同 skill_id 的所有版本/设备记录，保存持久 tombstone，增加该创建者的个人库 revision。bootstrap 增加 `deleted_personal_skill_ids`，客户端先移除这些个人缓存再对齐/补传。旧版仅清 `origin=hospital_node` 缓存：未同步本地草稿没有 origin，会被补传流程重新上传，不能只用“服务端返回空列表”当删除已完成。
- revision 首次插入竞态使用 savepoint；不能为捕获版本行唯一键冲突回滚整个事务，否则刚保存的策略/删除标记丢失却返回成功。回归须验证同事务其他策略写入仍保留。
- PostgreSQL 的 `deleted_at` 是 `TIMESTAMP WITHOUT TIME ZONE`，绑定值使用明确 UTC 后去 tzinfo 的 naive datetime。`datetime.now(timezone.utc)` 直接写入会让 asyncpg 报“can't subtract offset-naive and offset-aware datetimes”。SQLite 会接受此值，单靠 SQLite 测试不足。应在 before_flush 验证绑定值类型，并用真实 PG 完成删除→bootstrap tombstone→旧端重新上传410 的闭环。
- 线上验收创建独立合成 owner/技能，验证默认个人、科室/病区正负范围、全院可见和删除全部历史版本；确认原有用户技能正文/范围不变。浏览器删除必须真正确认后看到列表移除，不能以存在按钮或单元测试通过替代。
- 199 当前 Web 可包含其他发布的增量 chunk 重定向。先证明干净构建与实时主入口仅有已知资产文件名重定向差异，再将这些重定向应用到新主入口；保留其他所有静态文件、runtime-config 和手工 demo 页。

镜像层数耗尽时，先按 SKILL 的预编译单 COPY 流程处理；仍无层余量，本次使用**从未启动的原镜像副本** export/import，保持原镜像配置（不复制运行时 Env），并对 18,302 项根文件系统内容及 mode/uid/gid/type/link 做一致性校验，绝不导出运行过临床业务的容器。整理完成后再从等价基础层仅叠加白名单 .pyc，逐字节确认非目标模块未变。


## .9 常用弹窗与创建时范围选择（2026-10-29）

用户指出：点“常用”和编辑表单不能留在聊天欢迎区，否则滚动会带动聊天；新增时也须直接选择范围。实现 a77f6217：

- 常用列表、创建/编辑表单均用 AppDialog 原生 modal dialog，body 内部滚动，header/保存 footer 不滚动。表单移出 `!messages.length` 的欢迎区，footer 按钮通过 form id 关联提交；工作习惯的 form 不能嵌套在胶囊 form 内。保存期间 body inert、禁止关闭；服务端失败保留弹窗和输入。
- SkillSharingFields 提供个人（默认）、科室或病区、全院；科室/病区可搜索及多选16项。GET `/assistant/skill-sharing/options` 只下发认证操作者的 owned_sharing 和本人权限科室/病区，不返回技能正文（2026-10-30 用户纠正，全院字典仅保留给后台管理员治理）。IPC 主进程派生身份，不接受渲染层冒充他人。
- `/personal-skills/sync` 可选 sharing 使用 SkillPolicyUpdate 契约，正文和范围同一事务提交。policy revision 冲突409时正文也不能覆盖。bootstrap 及本机 manifest/list 保留 sharing；此字段是共享策略，独立于模型执行的 `.scope`。
- catalog upsert 的 beforeWrite 在替换本地缓存前等待节点确认；显式共享/隐私修改、已有技能编辑不能离线宣称成功。只保留旧有自动起草新个人技能的本机离线回退。编辑保留已有技能版本。包含共享元数据后 manifest 上限64KiB、IPC64KiB，正文仍限12KiB。
- 380×640、字号 zoom1.12 的真实组件布局验证：只滚动弹窗 body，聊天 scrollTop 不变，保存 footer 始终处于视口内。实际 PG 验证三模式往返、bootstrap 回显、冲突不改正文与清理合成技能。安装包要求节点具备新 GET 路由，未配套节点不得自动安装 .9。
- Mac ad-hoc 本机更新后可能在 safeStorage 的系统钥匙串读取等待 SecurityAgent。启动阶段已到 bridge_listening 但 /health 无响应时先取进程采样；若主线程在 SecKeychain 解密，交由用户处理系统解锁/授权，不能关闭加密、跳过权限或清空用户数据当修复；此状态不能宣称本机窗口验收完成。


## 职工权限科室/病区（2026-10-30 用户纠正）

用户指出客户端下拉应取“这个职工有权限的科室”，不是全院字典。qc-ai 3eff2dd7、HIS 主壳特性分支 codex/staff-scope-options-r15（fdfc32a3，MR151）：

- HIS 登录页面复用原认证请求包装器，POST `/gy-jichufw/zhiGongGl/getZhiGongQuanXianKs`，参数 zhiGongId=当前 userInfo.yongHuId、yuanQuId=当前应用院区；真实科室标识 keShiId/keShiMc。病区来自 `/getZhiGongKsByZhiGongId` 中 keShiBqBz=2，使用 keShiBqId/keShiBqMc。不得拿科室字典、患者科室或院内管理员角色推导职工权限。
- 只传非临床的本人权限元数据；HIS 登录令牌留在 HIS 页面，不拷贝给 qc-ai。私有 bridge 使用会话随机 token、Origin 白名单、主进程已登记 HIS 通道、当前医院/职工/院区绑定和请求 nonce。权限读取由主进程触发，不按长轮询频率请求 HIS 权限 API。
- 主进程用原医院集成程序身份向 `/assistant/skill-sharing/permissions` 提交快照，节点返回不暴露给 renderer 的短期 grant。复用 system_runtime_config 的 staff-scope: 哈希键，不做表迁移；grant 保存散列、绑定医院/职工/设备，120秒到期。相同名单可保留少量并发 grant；权限名单变化立即废弃旧 grant。
- 本人 options 和共享市场从受保护权限快照取名单；department 模式保存时须重新取权限并提交 staff_scope_token，服务端按真实 code 校验，名称采用权威名单，拒绝伪造对象。body 与 sharing 仍同事务，403/409不得改正文。QC Web 用户使用 QCUserDepartment，后台治理接口仍允许管理员操作全院范围，两类权限不要混用。
- 打开表单先清掉旧 options；换职工关闭并清理旧表单，失效关联对象可移除；读取失败禁用科室模式，个人/全院仍可用，不能回退全院字典。
- 已完成真实 PG HTTP 合成权限验收：无 grant/其他职工/无权 code/撤权旧 grant 均被挡，名称归一，正文保留，测试技能清理且原技能未变。合成集成程序快照不等于真实 HIS 职工界面验收；Mac 锁屏时须如实保留最后一项待验收，不能以单测或接口测试冒充已看到下拉名单。本轮解锁后已在真实.2窗口完成权限读取、科室/病区保存回显及临时项删除；HIS原生门诊选择是按应用筛选的职工权限子集，不能仅以数量不同判为越权或声称两者相等。原病历有未保存内容时，可用浏览器复制标签页加载新模块，保留原页，不通过导出令牌复用登录。
- HIS 正式构建纳入需走特性分支/MR，不改共享 Jenkins 任务或直接推 release/RC。独立 CI 编译附加模块用于联调，运维发布时先与实时主壳 index 对账，保留原页面资源和 config，发布后核对 addon/门诊/住院/config 哈希。
