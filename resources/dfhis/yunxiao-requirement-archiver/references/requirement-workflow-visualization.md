# 云效需求交付全流程可视化（流程调整单一入口）

调整流程时只改本文档与 SKILL.md 的对应小节；各阶段的执行细节在技能脚本与 references 中。
图按**执行层**分三条泳道：`工具脚本`（零 LLM）/ `exec`（低端模型）/ `k3`（关键判断与视觉）。
省 token 的第一原则：k3 泳道里的节点越少越好，能把判断写成脚本断言的就下沉到工具层。

## 全景流程图（分层泳道）

```mermaid
flowchart TD
    subgraph T[工具脚本层 · 零 LLM 成本]
        B[run_direct_archive.py 归档<br/>目录已存在且新鲜则跳过]
        H[prepare_local_worktree.py<br/>+ guard_code_edit.py 守门]
        K[lint / build / test<br/>工具链按仓库声明]
        TC[生成开发自测用例 df-testcase-template<br/>落盘 testcases/testcases.md<br/>post_testcases_yunxiao.py 发云效评论]
        R[comment / upload /<br/>update_yunxiao_completion_fields]
    end

    subgraph E[exec 层 · deepseek-v4-flash]
        D[代码定位 rg 跨仓搜索<br/>+ 页面归属追踪]
        J[最小实现 + 单元测试<br/>测试硬性规则不可豁免]
        M[e2e 场景执行<br/>his_e2e_harness.js + 场景 JSON<br/>沙箱 UI:import_self_testcases.py 复用同用例]
        V[发布后部署包核查<br/>config.json/commit/关键字]
    end

    subgraph K3[k3 层 · 关键判断与视觉]
        C[证据通读 + 复现上下文三锁定<br/>分支 / 子应用 / URL]
        G{风险分级与合同裁决}
        RP[计划评审<br/>仅 focused/mandatory 场景]
        RC[实现后独立评审<br/>reviewChecks 按证据裁决]
        VS[截图视觉验收]
    end

    A[接收 DFHIS id<br/>首条消息打 workflow gate 标记] --> B
    B --> C
    C -->|可见症状| C1{已复现?}
    C1 -- 否 --> C2[先复现<br/>渲染类先取 console 错误<br/>忌静态猜根因] --> D
    C1 -- 是 --> D
    C -->|规格增量| D
    D --> K0[PRD + 六维对照 + Contract]:::k3doc
    K0 --> G
    G -- 阻断性产品决策 --> G1[1-3 个选择题<br/>needs_clarification 停止]:::k3doc
    G -- focused/mandatory --> RP --> H
    G -- 低风险 --> H
    H --> J
    J --> K
    K -->|前端| M --> VS
    K -->|后端/数据| N[database 只读检查]:::tool --> RC
    K --> TC
    TC --> R
    VS --> RC
    RC -->|阻断| J
    RC -->|通过/非阻断限制| Q[commit + push<br/>message = 云效 URL]:::exec2
    Q --> R
    R --> S[状态 开发测试<br/>先读旧值,增量用 --append-*]:::tool
    S --> T[交付摘要 + yunxiaoRequirementOutcomes]:::k3doc
    T -.发布后.-> V
    V -.包内无改动.-> X[deployed_package_missing<br/>_requirement_changes 告警]:::k3doc

    classDef tool fill:#e8f5e9,stroke:#43a047
    classDef exec2 fill:#e3f2fd,stroke:#1e88e5
    classDef k3doc fill:#fff3e0,stroke:#fb8c00
    class B,H,K,R,S,TC tool
    class D,J,M,V,Q exec2
    class C,C1,C2,G,G1,RP,RC,VS,X k3doc
```

## 质量门禁清单（每个门禁对应一个真实事故/教训）

| 门禁 | 位置 | 防什么 | 教训出处 |
| --- | --- | --- | --- |
| 恢复在途需求先重拉最新评论 | 归档 | 按过期评论返工 | dfhis-reopen-lessons |
| 复现上下文三锁定（分支/子应用/URL） | 证据通读 | 修错分支、修错子应用 | DFHIS-31796（SP15 vs RC 白修一轮） |
| 缺陷先复现再动手 | 定位前 | 根因靠猜、评审集体通过仍是错根因 | DFHIS-31796（8 天 6 轮返工） |
| 渲染类先取 console 错误 | 复现 | 循环依赖等只有运行时可见的根因 | DFHIS-31796 |
| 差分验收（旧包复现 vs 修复包验证） | e2e | "修复"未被证明对照有效 | DFHIS-32040（字典置空拦截差分） |
| 页面归属追踪（路由/微前端/iframe） | 定位 | 在 shell 仓改别仓页面 | 技能 UI/module ownership 规则 |
| HIS MCP 业务门禁 | 定位/实现前 | 规则引擎/诊断/字典/跨站复用口径靠猜 | 技能 HIS MCP Business Gate |
| guard_code_edit + build/API 约束 | 实现前 | 改构建文件/项目内废弃 api 模块 | 技能 DFHIS build/API guardrail |
| 单元测试硬性规则 | 实现 | 零测试交付被 AI 扫描判不合格 | dfhis-yizhu-kaili / his-workflow-harness |
| 费用改动场景矩阵 | 实现后 | 两层各自正确的逻辑叠加出重复计费 | 洛宁 8.11 事故（dtoState 复活） |
| 字段回写先读旧值 + --append | 云效回写 | 增量推送覆盖既有字段 | DFHIS-31901 |
| 发布后部署包核查 | 发布后 | 包未含改动却宣称已交付 | 技能 Delivery State 状态机 |
| 六维对照 + 交付关门 | PRD/交付 | 漏兄弟入口、认错对象、需求和缺陷换骨架 | his-evidence-prompt-guide |

## token 节省点（按收益排序）

| 措施 | 机制 | 出处 |
| --- | --- | --- |
| 模型分层（本图泳道） | exec 层全部 deepseek-v4-flash；k3 只留判断与视觉 | DFHIS-32040 反例：十几轮 e2e 试错跑在 k3 |
| 先复现再修 | 一次复现 ≪ 多轮"猜-修-错"返工 | DFHIS-31796（返工是最大 token 黑洞） |
| 计划评审前置 | focused/mandatory 场景实现前先评审方向，避免写完后推翻 | 通用 |
| e2e 脚手架场景驱动 | exec 模型只填场景 JSON，不调试选择器 | scripts/e2e/ |
| 归档跳过 | 需求目录已存在且证据新鲜时不重跑归档 | 通用 |
| verify-then-fan-out | 多分支先验证一支再 cherry-pick + verify_branch_matrix.sh | 技能 Token Economy |
| 依赖安装一次到位 | 锁定工具链 + frozen/offline 首次即对，失败只记录不重试变体 | 技能 Token Economy |
| 评审输入最小化 | 只给 diff + 直接相关文件，不给全库 | 通用 |
| 构建与评审并行 | 构建在后台跑时同步派发评审 agent | DFHIS-32040 正例 |
| 会话续用 | 同需求 resume 旧会话，不新开（新开=全量上下文重建） | 技能 Token Economy |
| 文档批量更新 | PRD/合同多处变更合并一次编辑 | DFHIS-31796（22 次小编辑反例） |

## 阶段 × 角色 × 模型 × 门禁对照表

| 阶段 | 泳道 | 模型 | 关键产物 | 放行门禁 |
| --- | --- | --- | --- | --- |
| 归档 | 工具 | 无 | 需求目录 + 附件 | 核心证据文件齐全 |
| 证据通读 + 上下文锁定 | k3 | k3 | 复现分支/子应用/URL | 三锁定齐全 |
| 缺陷复现 | k3+exec | k3 主导 | 复现证据（截图/console） | 缺陷现象亲眼所见 |
| 代码定位 | exec | deepseek-v4-flash | 文件/行号清单 | 归属有代码证据 |
| PRD + 六维对照 + 合同 | k3 | k3 | PRD 六维对照表 + Contract | 差有落点；无阻断或已停止提问 |
| 计划评审 | k3 | k3 | 评审结论 | 仅 focused/mandatory |
| 实现 + 单测 | exec | deepseek-v4-flash | worktree diff + tests/ | guard 通过；单测全绿 |
| 构建/lint | 工具 | 无（exec 跑腿） | build 日志 | 仓库声明的工具链 |
| 开发自测用例 | 工具 | 无（exec 生成） | testcases/testcases.md + 云效评论 | 落盘 + 评论发布 |
| e2e 执行 | exec | deepseek-v4-flash | RESULT json + shots/ | 场景跑通无 failed；沙箱复用同一份用例 |
| 截图视觉验收 | k3 | k3（必须图像能力） | 验收结论 | 逐张判读 |
| 实现后独立评审 | k3 | k3 | reviewChecks | 按证据不按票数 |
| 推送 + 云效回写 | 工具 | 无（exec 跑腿） | 分支 + 评论 + 字段 | 字段读回验证 |
| 发布后核查 | exec | deepseek-v4-flash | 部署包证据 | 含改动或记 pending 状态 |

## 决策点速查

| 决策点 | 触发条件 | 动作 |
| --- | --- | --- |
| needs_clarification | 产品决策影响实现/验收/发布 | 1-3 个选择题后停止 |
| 计划评审前置 | focused/mandatory 场景 | 实现前先评审方案 |
| focused 评审 | 需求不清/UI流程/API/DB/证据冲突/验证薄弱/用户要求 | 至少 1 个独立评审 agent |
| mandatory 多角色评审 | 仅复合高风险：UI 流程不清+证据冲突、API/DB/发布影响+验证薄弱；多仓库单独不构成 | prd_gate+architecture+implementation+verifier 四角色 |
| 构建/API 约束 | diff 含 build.gradle/pom/lock/*-api/DTO/Feign | 未同步 df-his-api 与发布计划不得标完成 |
| 完成阻断 | 必需评审角色缺失/阻断问题未决/计划缺失/无新鲜验证证据 | 完成状态必须阻断 |
| 交付 vs 验收 | 代码已推未发布 | 记 code_pushed_pending_release_validation，不谎称环境失败 |

## e2e 验收（exec 模型填充点）

- 脚手架：`scripts/e2e/his_e2e_harness.js`；示例：`scripts/e2e/scenario.example.json`；用法：`scripts/e2e/README.md`。
- exec 模型只需：复制示例场景 → 改 baseUrl/科室/病人/业务步骤 → 跑两次（旧包+修复包）→ 交回 RESULT 与截图路径。
- k3（visual）只做截图判读与最终验收结论。
