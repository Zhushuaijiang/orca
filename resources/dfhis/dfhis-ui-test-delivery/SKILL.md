---
name: dfhis-ui-test-delivery
description: Execute safe, evidence-backed browser verification for one DFHIS/HIS work item in an isolated Docker sandbox. Use after requirement evidence and code impact are available to create concise UI cases, run a focused Playwright script, and produce screenshots, video, JUnit, logs, and a report. Covers 护理表单/新版护理记录单目录导航、同源 dist 灰度挂载、同一患者多条住院记录或待入科时的测试身份核验、患者级验收的只读数据前提门禁（入科可见性 rukerq/占床、卫材库存源 ejk_kucun/ejk_cailiaomrks），以及命名测试记录授权后真实保存脚本与原值恢复核对。 Do not use for requirement archiving, source delivery, builds, releases, API/mobile/load testing, or YGT work.
---

# DFHIS UI Test Delivery

Own only the browser-verification slice of a DFHIS requirement. Let `yunxiao-requirement-archiver` own requirement evidence and worktrees, `his-workflow-harness` own build/release gates, `ui-spec-review` own static UI rules, and `ygt` own YGT verification.

## Prepare

Store generated files outside the skill. Pass an explicit artifact root when a requirement directory exists; otherwise the scripts use `<current-directory>/test-output`.

```bash
python scripts/prepare_artifacts.py DFHIS-31774 --root <artifact-root>
```

Search [references/ui-flow-knowledge.md](references/ui-flow-knowledge.md) before rediscovering navigation. Revalidate the first critical transition against the selected environment.

## Create the verification contract

Use current requirement acceptance wording, developer comments, matching source, and read-only environment observations in that order. Record source strength as `source-confirmed`, `comment-derived`, `environment-observed`, or `inferred`; never present comments as source inspection.

Write 4–10 focused cases to `testcases/testcases.md`. Group by the actual business module, use exact status/parameter values, and give every case one final status: passed, failed, skipped, or blocked with its concrete prerequisite. For blocking rules, assert both the warning and absence of the forbidden downstream page/action.

Copy [assets/ui-test-template.cjs](assets/ui-test-template.cjs) into `automation/` and implement only safe navigation and assertions. Prefer roles, labels, placeholders, exact visible text, and stable application attributes. Do not click Save, Submit, Charge, Dispense, Refund, or another mutation action unless the user explicitly authorizes it and a named test subject plus cleanup are confirmed.

- **命名测试患者的页面身份核验（2026-11-02，DFHIS-32995）**：场景：病区卡片任意位置出现“测试病人”不代表姓名匹配；同一 `bingRenId` 还可能有不同的 `bingRenZyId`，获准测试的住院记录只在待入科/安床入口，而床位卡展示另一条住院记录。**错误做法**：凭卡片模糊文本、同名或只匹配患者 ID 就进入医嘱页；拿 152 数据库的零医嘱基线代替 151 门户上当前住院记录的身份核验。**正确做法**：在目标环境逐卡读取姓名字段（该病区页面为 `p.name span[title]`）并精确匹配，再从卡片数据或只读接口核对授权的 `bingRenId` **和** `bingRenZyId`，确认唯一匹配后才打开并准备保存；基线、保存和清理都限定同一住院 ID。若目标仅在待入科/安床入口，患者级用例标为 blocked，不把同一患者的另一条住院记录当成授权对象，也不通过入科/安床等额外业务变更制造测试前置。可保留登录、选科及资源加载的独立证据。**证据边界**：当次 Docker 沙箱和只读查询确认目标不在床位卡，F1、保存和删除均未执行；不据此宣称库存主链已在线通过。
- **患者级验收先过只读数据前提门禁（2026-11-03，DFHIS-32995 复验轮）**：场景：授权的合成患者身份"新鲜、在库"不等于病区列表可见；库存类用例的库存源可能整表为空。**错误做法**：只核患者身份和零基线就启动浏览器轮次，跑到页面才发现目标结构性不可见或库存无数据，浪费整轮并把"验收失败"误报给协调者。**正确做法**：浏览器工作前在目标环境用只读 SQL 先证明两类数据前提，缺一即停止、归档证据并报告精确所需数据授权。①入科可见性：病区病人列表只显示已入科记录（`rukerq` 非空且已占床），仅入院登记的住院记录（zt=0、rukerq 空、占床 0）结构性不可见；本轮授权的 159343 即如此，门户唯一可见卡片是同患者另一条住院 157756（非零基线），上游双 ID 守卫正确拒绝进入。②库存类用例先核库存源：卫材/耗材在 `ejk_kucun`（二级库库存）并要求 `ejk_cailiaomrks.erjikuids` 默认库配置完整；`yf_kucun` 是药房库存且只含西药（yaopinlx=1），替代不了卫材（yaopinlx=4）；后端库存校验按 `kuFangYyId` 分组（SPD+本地）。本轮 151 环境 `ejk_kucun` 全表 0 行，F1/库存一致性/保存删除回读缺数据前提，用例标 blocked 并注明所需授权（为授权住院入科占床或改授权等价零基线在科患者；为指定 jiageid 播种二级库库存并补默认库配置）。

### 授权对象与执行脚本必须一致（2026-11-02 护理记录单测试）

- **场景**：真实保存仅获准操作一条命名测试记录及指定字段，并承诺改值、清空、恢复。**错误做法**：方案写死记录和原始快照，脚本却从页面动态选择第一条可编辑记录；入口虽然校验患者，直到请求守卫才检查记录 ID，执行范围与授权并不一致。**正确做法**：启用真实保存前逐项对照授权/方案与脚本的环境、患者、主记录 ID、明细字段、修改顺序及恢复快照；脚本应在首次打开编辑器前锁定并校验指定 ID/字段，发现不符立即停止。请求拦截守卫仍保留为最后防线。
- **场景**：授权要求最终还原原始历史值。**错误做法**：脚本强制原值必须存在于当前下拉选项，并用选项重新选择或普通输入作为恢复保证；原始值不在选项中时，测试会在写入前中止，写入后也可能无法通过该控件还原。**正确做法**：只读取证时保存真实原值与数值位快照，提前证明 UI 可输入并保存该历史值，恢复逻辑与 finally 的同主键回读、重开核验都覆盖该值；无法证明可恢复时不启用真实写入。
- **证据与边界**：DFHIS-DFHIS-32996 的 `evidence/ui-mutation-proposal.md` 限定固定记录且原值不属于当前选项；`ui-test/DFHIS-32996/automation/nursing-save-flow.cjs` 的 fixture 却选 `displayRows.find(...)` 第一条并拒绝非选项原值。两处不一致由主 agent 回读脚本确认；当次自动审批另行拒绝真实保存，未发生业务写入，也未验证修订后的脚本。审批拒绝原因不归因于上述脚本差异，仍以原审批结果为准。

## Run in the sandbox

The Mac only starts the job and receives artifacts. The Node test script, Playwright, and headless Chromium run inside Docker.

Before starting, verify the host Python supports `tarfile.TarFile.extractall(..., filter="data")` (use an installed Python 3.12+ when the macOS `python3` is 3.9). Otherwise the browser may finish but artifact extraction fails and cleanup removes its results; a zero browser exit must not be inferred. This occurred in DFHIS-31939 on 2026-11-01. Keep the safe extraction filter; select the supported interpreter instead of removing the filter or reinstalling a browser.

```bash
# Default: isolated Docker on 192.168.1.10
ORCA_RELEASE_SSH_PASSWORD='...' \
python scripts/run_container_ui_test.py setup --backend remote --base-url http://192.168.1.151:8015/

ORCA_RELEASE_SSH_PASSWORD='...' \
python scripts/run_container_ui_test.py run DFHIS-31774 \
  <artifact-root>/DFHIS-31774/automation/test_dfhis_31774.cjs \
  --root <artifact-root> --backend remote --base-url http://192.168.1.151:8015/

# Fast fallback: Docker Desktop; never the macOS desktop browser
python scripts/run_container_ui_test.py run DFHIS-31774 \
  <artifact-root>/DFHIS-31774/automation/test_dfhis_31774.cjs \
  --root <artifact-root> --backend local --base-url http://192.168.1.151:8015/
```

Set credentials only in `DFHIS_USERNAME` and `DFHIS_PASSWORD`; the runner transfers them through a mode-0600 environment file, never command arguments or reports. Override the remote target with `DFHIS_UI_SANDBOX_REMOTE`, image with `DFHIS_UI_SANDBOX_IMAGE`, and backend with `DFHIS_UI_SANDBOX_BACKEND`.

The runner uses an ephemeral, resource-limited, capability-dropped, read-only-root container and always removes its remote workspace. Browser execution is bounded to 300 seconds by default; override it with `--timeout-seconds` or `DFHIS_UI_SANDBOX_TIMEOUT_SECONDS`. It writes `reports/results.xml`, `reports/sandbox-run.json`, `logs/browser-test.log`, screenshots, videos, and network evidence back under the work-item directory.

Generate the summary after execution:

```bash
python scripts/build_report.py DFHIS-31774 --root <artifact-root>
```

For qiankun flows, also prove the target micro-app container is visible and mounted, record successful entry/config/asset requests, and show the target business page in the final screenshot. Shell reachability alone is not E2E proof.

## Completion gate

- Every generated case has an explicit execution status.
- The final diff, selected environment, container backend, and limitations are named.
- Screenshot/video/JUnit/log/network paths exist and contain no credentials or tokens.
- No unauthorized business mutation occurred.
- Reusable navigation was added to or corrected in the UI-flow knowledge base.
- The HIS workflow report links this run as `e2e` evidence; build or HTTP smoke is not substituted for it.
