---
name: his-ai-release
description: Compile, test, package, publish, and verify the HIS AI assistant and its QC backend. Use when asked to rebuild/repackage/release HIS AI小助手, upload macOS or Windows installers to the download center, or perform the complete one-stop release flow. Server-only requests route to qc-ai-199-preprod for 3199/192.168.5.178, or qc-deploy for the production QC stack; they do not require rebuilding desktop installers.
---

# HIS AI Assistant release

Execute this workflow for the repository containing `qc-server` and the selected desktop client. Select the client by required runtime contracts, never by directory name or the numerically newest package version.

For isolated Windows builds, private lockfile authentication, production-only dependency installs, ARM/Wine failure, or verified Electron/7zz transport, also read [isolated Windows build notes](references/isolated-windows-build.md).

## Server release routing

For 192.168.1.54:3199 or 192.168.5.178, follow the [qc-ai-199-preprod image release workflow](../qc-ai-199-preprod/references/image-release-workflow.md). For Kuerle on-site switches, source-scope repairs, acceptance and ARM64 offline packages, use [qc-ai-kuerle-release](../qc-ai-kuerle-release/SKILL.md). The qc-deploy production defaults target 8001/3002 and must not be reused for these two sites. Rebuild desktop installers only when included in the user's requested release scope.

## Safety gates

- **qc-server 新建 `tests/test_*.py` 会被 `qc-server/.gitignore:186` 的 `test_*.py` 静默忽略**（2026-11-12 DFHIS-32963 W72/W73 实证：6 个新测试文件 pytest 全绿但 `git status` 不显示，另有 4 个历史测试从未入 HEAD）。工位交付前用 `git check-ignore -v <file>` 自查并在回执注明；总控提交用 `git add -f qc-server/tests/...`，提交后用干净克隆跑一遍确认可复现。不改 `.gitignore` 全局规则。
- Preserve unrelated dirty files. Do not reset or overwrite package metadata merely to make a build command available.
- Do not print passwords, API keys, database credentials, or private-key content.
- Never use `/opt/build.sh`, DFAI processes, ports 80/443, or the legacy MySQL port 3306.
- Do not run database migrations unless the user explicitly requests them.
- Treat a same-version installer replacement as destructive: require `--replace-existing`, create a remote backup, verify SHA-256, then publish atomically.
- macOS packages without a Developer ID signature must be reported as unsigned.
- A renamed/repacked Electron app must never be shipped with Electron's now-invalid original signature. The client build must run `scripts/after-sign-macos.js`, verify the final `.app` with `codesign --verify --deep --strict`, and apply an ad-hoc signature only for local verification when no Developer ID identity exists. Ad-hoc signing is not a substitute for Developer ID signing and notarization in a downloadable release.

## Release order

1. Inspect `git status --short` from the repository root. Record unrelated changes and leave them untouched.
2. Test the backend:

   ```bash
   cd qc-server
   .venv/bin/pytest -q tests/inference_routes_auth_test.py
   python -m compileall -q app/api/v1/endpoints/llm.py app/core/llm_config.py
   ```

3. Test and build both desktop packages. For the HIS patient/EMR bridge release, use `qc-ai/code-qc-client-vue3` unless another client has independently implemented and passed the same bridge contract suite:

   ```bash
   scripts/build_client_packages.sh /absolute/path/to/qc-ai/code-qc-client-vue3
   ```

   The script uses project `dist:*` commands when present; otherwise it uses the bundled Electron Builder configuration without modifying `package.json`.

4. Read and follow the `qc-deploy` skill before backend publication. Run its dry-run first, then execute it only with fixed known-hosts and an explicit SSH identity:

   ```bash
   <skills-root>/qc-deploy/scripts/deploy_qc_server.sh /absolute/path/to/qc-server

   QC_DEPLOY_CONFIRM=DEPLOY_QC_SERVER_HARDENED \
   QC_DEPLOY_KNOWN_HOSTS=/secure/qc-known-hosts \
   QC_DEPLOY_IDENTITY_FILE=/secure/qc-deploy-key \
   <skills-root>/qc-deploy/scripts/deploy_qc_server.sh \
     --execute /absolute/path/to/qc-server
   ```

5. Publish both installers and refresh the public manifest:

   ```bash
   scripts/publish_download_center.sh \
     --client-dir /absolute/path/to/qc-ai/code-qc-client-vue3 \
     --version 0.1.YYMMDD \
     --replace-existing
   ```

   Defaults target the HIS download center at `192.168.1.10:18800`; pass `--host`, `--base`, or `--public-base` for another authorized environment. The script requires key-based SSH from the local SSH configuration.

6. Verify after publication:

   ```bash
   curl -fsS http://192.168.1.54:8001/health
   curl -fsS -o /dev/null -w '%{http_code}\n' http://192.168.1.54:8001/ready
   curl -fsS http://192.168.1.10:18800/downloads/manifest.json
   ```

   Confirm the public manifest version, both file sizes and SHA-256 values, and both download endpoints. Inspect the packaged `app.asar` to ensure deprecated forced model names are absent when this release includes model-routing changes.
7. Notify the team on DingTalk: immediately after live backend health/ready and download-center manifest verification pass, automatically send a DingTalk release notification (version, key changes, verified endpoints/download links) per the `dingtalk-group-notify` skill without waiting for user prompting (skip for dry-run or local-only builds).

## Deliverable report

Report the backend image tag, health/ready result, client version, macOS and Windows SHA-256 values, public download-center verification, backup location, and whether macOS was signed. State any non-blocking warning separately.

## ARM64 all-in-one offline image gate

Incident source: the 2026-09-20 ARM64 all-in-one build compiled successfully but failed or degraded across three successive fresh-volume starts. The platform migration ran before newly required runtime settings were exported; unprivileged services inherited `/root` and asyncpg probed `/root/.postgresql/postgresql.key`; and the qc-server MCP catalog/audit tables were absent even though MCP code was present.

When building a single-container ARM64 server image containing PostgreSQL, Redis, qc-server, ETL, platform-server and qc-web:

- Export every required `PLATFORM_*` setting from the common pre-migration environment, including listen host/port and service version; do not rely on the later platform process wrapper.
- Generate and persist `PLATFORM_MCP_SECRET_KEY` as a Fernet-compatible URL-safe base64 encoding of exactly 32 random bytes. Never use the generic hexadecimal secret generator and never bake the resulting key into the image.
- For an embedded loopback-only PostgreSQL, explicitly set `PGSSLMODE=disable` for unprivileged services so ambient client-certificate discovery cannot touch `/root/.postgresql`.
- Package and execute both qc-server MCP migrations (`add_mcp_node_catalog.postgres.sql` and `add_mcp_tool_invocation.postgres.sql`) before starting qc-server. A green `/health` alone is insufficient because qc-server intentionally degrades when these tables are missing.
- Validate from a brand-new data volume, then restart the same volume. Require all supervisor programs to remain RUNNING, `/health` and `/ready` to return 200, both MCP tables to exist, the hosted MCP `initialize` and `tools/list` calls to pass, and logs to contain no missing-table, `PermissionError`, startup-failure or traceback signal.
- The server image artifact must not contain desktop installers. Export it with `docker save`, compress it, generate SHA-256, verify the compressed stream and checksum, and perform a `docker load` readback before delivery.

## Desktop client target release check

Incident source: on 2026-08-13 the higher-version `code-qc-client-codex` package was built and opened as the “latest” app, but it did not implement `/api/v1/his/mz-context/open`, `/api/v1/his/mz-emr/session`, or `/api/v1/his/window/activate`. The deployed HIS already used those contracts, so the visible assistant started successfully but never activated the current patient.

- Do not select a desktop client by version number, recency, UI appearance, or directory name. Resolve the required product contracts first.
- Before packaging a HIS-integrated assistant, assert that the selected source and packaged `app.asar` contain the patient-open, window-activate, EMR-session, pull, and ACK routes.
- Run the selected client's full tests and require the HIS bridge, CORS/origin, patient epoch, operator-context, dynamic-template, and restart-recovery tests to pass.
- Probe the packaged app over its configured loopback address: `/health` must pass and an `OPTIONS` request from the actual HIS origin to `/api/v1/his/mz-context/open` must return that exact origin, not a wildcard.
- Keep the non-selected client untouched. If product direction later makes it canonical, port and verify the complete bridge contract before switching the release target.

## Model-routing release check

Incident source: HIS AI assistant release `0.1.260810` sent `qwen3_5` from the desktop client while the backend AI service had been switched to a configured cloud model, causing upstream HTTP 400. Before every release, ensure `/llm/qa` selects the active server-side `DEFAULT_MODEL` for text, images, and attachments; do not permit `VISION_MODEL`, `request.model`, or `use_env_default_model=false` to bypass that configuration. Verify the packaged `main.js` and `renderer.js` contain no forced `qwen3_5` value.

## macOS signature release check

Incident source: local HIS AI assistant package `0.1.260810` was renamed and repacked from Electron without a final application signature. macOS reported it as malicious software, `codesign --verify --deep --strict` failed, and the process stalled at `_dyld_start`.

- A successful `electron-builder` exit is not proof that the macOS app is runnable.
- Verify the final `.app` signature before creating the ZIP and verify the app again after extracting the ZIP.
- Local builds without a Developer ID may use an ad-hoc signature only for developer verification and must be reported as not distributable.
- Download-center releases require a valid Developer ID signature and notarization. Do not publish an ad-hoc or unsigned macOS ZIP as a trusted installer.
- The signing hook must fail closed for `zip`, `dmg`, or other distributable targets when no Developer ID signature is available. `QC_MAC_ALLOW_ADHOC_PACKAGE=1` is only an explicit developer diagnostic override and never authorizes download-center publication.

## HIS operator-context release check

Incident source: DFHIS-31942 outpatient integration first received a valid login operator through `mz-patient-init`, then a legacy `mz-context/open` request without operator fields opened a newer patient epoch and erased that identity. The clinical agent consequently rejected the request because `X-Operator-Id` was absent.

- Never fix this by hardcoding `admin`, treating the attending doctor as the logged-in operator, or weakening qc-server operator checks.
- Test the real event order: patient init with operator, then editor context open, then assistant chat. Confirm the outgoing request still carries `X-Operator-Id` and `X-Operator-Role-Code`.
- If a compatibility merge is required, inherit a previously validated operator only when hospital, patient, and visit identifiers all match exactly. Do not inherit across patient changes or an explicitly different operator.
- Electron patient context and EMR channel tokens are process-local and must never be reused after an app restart. The visible/current HIS patient page must detect the first stale-channel HTTP 409, clear its cached context and channel, reopen the exact hospital/patient/visit context, and register the current dynamic template again. Hidden patient tabs must not抢占 the singleton Electron context.
- Incident source: on 2026-08-13 two outpatient patient tabs retained by Vue `keep-alive` both passed `getClientRects()` visibility checks and alternated `/mz-context/open` plus `/mz-emr/session`, making the singleton assistant refresh and flicker continuously. Geometric DOM visibility (`getClientRects`, `offsetParent`) is not an ownership signal for cached HIS pages. Gate context open, delayed retries, and asynchronous completions with the current patient route plus `activated`/`deactivated` lifecycle ownership; deactivation must abort polling and close that tab's context. Release verification must open two patient tabs, switch between them, and prove logs contain only the active visit after each switch—no interleaved context/session requests from both visits.
- Generation should wait for this exact matching template session for a short bounded interval instead of failing immediately. Release verification must keep a HIS patient/editor open, restart the Electron app, and confirm the log sequence becomes `旧 pull -> 409 -> mz-context/open -> mz-emr/session -> 新 pull`; reopening the patient is not an acceptable recovery requirement.
