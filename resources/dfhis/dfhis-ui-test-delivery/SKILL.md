---
name: dfhis-ui-test-delivery
description: Execute safe, evidence-backed browser verification for one DFHIS/HIS work item in an isolated Docker sandbox. Use after requirement evidence and code impact are available to create concise UI cases, run a focused Playwright script, and produce screenshots, video, JUnit, logs, and a report. Do not use for requirement archiving, source delivery, builds, releases, API/mobile/load testing, or YGT work.
---

# DFHIS UI Test Delivery

Own only the browser-verification slice of a DFHIS requirement. Let `yunxiao-requirement-archiver` own requirement evidence and worktrees, `his-workflow-harness` own build/release gates, `ui-spec-review` own static UI rules, and `ygt` own YGT verification.

## Prepare

Store generated files outside the skill. Pass an explicit artifact root when a requirement directory exists; otherwise the scripts use `<current-directory>/test-output`.

```bash
python scripts/prepare_artifacts.py DFHIS-31774 --root <artifact-root>
```

Search [references/ui-flow-knowledge.md](references/ui-flow-knowledge.md) before rediscovering navigation. Reuse an existing portal login or click from `dfhis-e2e-reuse` before writing a new one, and update that skill's keeper row when this run leaves a stable script. Revalidate the first critical transition against the selected environment.

## Create the verification contract

Use current requirement acceptance wording, developer comments, matching source, and read-only environment observations in that order. Record source strength as `source-confirmed`, `comment-derived`, `environment-observed`, or `inferred`; never present comments as source inspection.

Write focused cases sufficient to cover the acceptance points; 4–10 is a starting size, not a cap. Keep original case IDs across import and reporting. Write the cases to `testcases/testcases.md`. Group by the actual business module, use exact status/parameter values, and give every case one final status: passed, failed, skipped, or blocked with its concrete prerequisite. For blocking rules, assert both the warning and absence of the forbidden downstream page/action.

Copy [assets/ui-test-template.cjs](assets/ui-test-template.cjs) into `automation/` and implement only safe navigation and assertions. Prefer roles, labels, placeholders, exact visible text, and stable application attributes. Do not click Save, Submit, Charge, Dispense, Refund, or another mutation action unless the user explicitly authorizes it and a named test subject plus cleanup are confirmed.

## Run in the sandbox

The Mac only starts the job and receives artifacts. The Node test script, Playwright, and headless Chromium run inside Docker.

Before starting a remote test, verify the selected local Python supports `tarfile.TarFile.extractall(..., filter="data")` (`inspect.signature` exposes a `filter` parameter). macOS system Python 3.9.6 failed only while retrieving an already executed test's report on 2026-10-16; the `finally` cleanup then removed the remote result. Select an existing compatible interpreter (Python 3.12+ is sufficient) before running, preserve extraction filtering, and do not mistake this artifact-transfer failure for a browser/business failure.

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

For qiankun flows, also prove the target micro-app container is visible and mounted, record successful entry/config/asset requests, and show the target business page in the final screenshot. Shell reachability alone is not E2E proof. When the online shell runs another branch and the final build is not deployed, self-host the built dist inside the sandbox and gray-mount it instead of skipping page evidence; see [references/ui-execution.md](references/ui-execution.md).

## Completion gate

Follow the [shared quality contract](../requirement-delivery-flow/references/quality-contract.md). Creating a report is not a test pass: check actual executed cases, failures, skips, final version, and uncovered acceptance IDs. Imported remarks never establish execution or make boundary cases manual-only. `build_report.py` exit 0 means report generation succeeded; read its conclusion. A local browser-only task ends with local evidence; publish comments/attachments below only when delivery is within the authorized scope.


- Every generated case has an explicit execution status.
- When the main path is blocked by the environment, run a baseline control before classifying it: re-run the same route in the same environment/account with the unmodified current or baseline package. Only if the baseline fails identically may it be recorded as an environment/account-data blockage, with the comparison screenshot and the exact re-run conditions for a usable environment. A passing baseline means treat it as a change regression. Never substitute a unit test, build, or an "environment problem" conclusion for page evidence.
- The final diff, selected environment, container backend, and limitations are named.
- Screenshot/video/JUnit/log/network paths exist and contain no credentials or tokens.
- No unauthorized business mutation occurred.
- Reusable navigation was added to or corrected in the UI-flow knowledge base.
- The HIS workflow report links this run as `e2e` evidence; build or HTTP smoke is not substituted for it.
- **Local artifacts are not delivery.** Publish the case table and the self-test result as Yunxiao comments (`df-testcase-template`) and attach the key screenshots to the work item, then verify them with `list_workitem_attachments`. Follow the attachment size rules in `yunxiao-requirement-archiver/references/delivery-workflow.md`: the gateway body cap (~100 KB) requires cropped screenshots, videos over 10 MB cannot be attached and must be reported as a stated limitation.
- When a detailed 6-column case table already exists under `ui-test/<work-item>/testcases/`, derive the 4-column delivery view for Yunxiao instead of re-authoring; keep both views consistent and say they are the same cases.
