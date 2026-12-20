---
name: qc-deploy
description: Safely deploy the 病案质控 qc-server or qc-web project to 192.168.1.54 using versioned Docker releases with health checks and automatic backend rollback. Use when the user asks to publish, deploy, release, or update the QC service, qc-server, qc-web, port 8001, or port 3002. Never use the DFAI deployment workflow for these requests.
---

# QC Deploy

Deploy only the 病案质控 services under `/opt/yiai`. Never run `/opt/build.sh` and never modify DFAI, ports 80/443, or its PM2 processes.

## 3199 与 DF-5178 发布路由

用户指定 `192.168.1.54:3199` 或 `192.168.5.178` 时，使用 [qc-ai-199-preprod 的统一镜像发布流程](../qc-ai-199-preprod/references/image-release-workflow.md)。库尔勒现场（172.21.43.0/24）线上切换、来源修复、验收和 ARM64 离线包交付优先走 [qc-ai-kuerle-release](../qc-ai-kuerle-release/SKILL.md)；连接历史仍可参考 `qc-ai-199-preprod`。不要套用本技能的生产8001/3002固定目标脚本。仅涉及桌面安装包时仍按客户端流程处理。

新医院/新环境的服务器容量与配置清单（CPU/内存/磁盘、uvicorn worker 与 PG 连接数换算）走 [qc-ai-deployment-sizing](../qc-ai-deployment-sizing/SKILL.md)。

## Backend workflow

1. Confirm the intended server changes are committed and pushed when the user requests a commit.
2. Run relevant local syntax/tests. Do not include unrelated working-tree files in commits.
3. Run the default non-mutating dry-run first:

```bash
~/.codex/skills/qc-deploy/scripts/deploy_qc_server.sh /absolute/path/to/qc-server
```

The dry-run performs no archive, SSH, Docker, or server operation. Before an
approved execution, stage two immutable external environment profiles and the
dedicated backend network, then run with SSH key authentication, fixed
known_hosts, an explicit confirmation, and `--execute`:

```bash
QC_DEPLOY_CONFIRM=DEPLOY_QC_SERVER_HARDENED \
QC_DEPLOY_KNOWN_HOSTS=/secure/qc-known-hosts \
QC_DEPLOY_IDENTITY_FILE=/secure/qc-deploy-key \
~/.codex/skills/qc-deploy/scripts/deploy_qc_server.sh \
  --execute /absolute/path/to/qc-server
```

The script does a non-destructive remote preflight before packaging or upload.
It starts one hardened `--rm` probe container from the recorded old image to
verify the rollback profile, dedicated network, database, Redis, and runtime
dependencies without starting the application server or mounting production
write directories. It builds a versioned image before stopping the old
container, uses immutable candidate/rollback profiles outside releases, and
rolls back automatically on any post-stop failure. A candidate always requires
`/health=200` and `/ready=200`; only the recorded current/rollback legacy image
may use `/ready=404`, and then only when health, database, Redis, and dependency
probes all pass.

4. Smoke-test the changed endpoint through `http://192.168.1.54:8001`.
5. Automatically send a DingTalk release notification (deployed service/image tag, key changes, verified target environment) per the `dingtalk-group-notify` skill immediately after online health, contract-identity, and smoke verification pass — do not wait for user prompting (skip for dry-run or preflight-only probes).
6. Report commit, image tag, container state, health result, smoke-test result, and DingTalk receipt.

### Proxy-safe host smoke test

The `root@192.168.1.54` login environment may set `HTTP_PROXY`/`HTTPS_PROXY`.
Without an explicit bypass, even `curl http://127.0.0.1:8001/health` can be
sent to that proxy and return a misleading `502 Bad Gateway`, while the
published Docker port and in-container health check are both healthy. For the
post-deployment host and LAN smoke tests, force a direct connection:

```bash
env -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY \
  curl --noproxy '*' -fsS http://127.0.0.1:8001/health
```

Apply the same environment to `/ready` and to a local-client check of
`http://192.168.1.54:8001`. Record the container image, current symlink and
contract checksum after these direct probes; do not diagnose this proxy-only
502 as an application rollback condition.

### Intended-release identity gate

`/health=200` proves that *a* qc-server is running; it does not prove that the
intended source tree is still active.  DFHIS-31942 exposed this when a correct
release was replaced minutes later by another healthy image built from an older
worktree, causing `/api/v1/assistant/chat` to reject the new outpatient request
contract with HTTP 422.

For every backend publication:

1. Before deployment, record the source commit and SHA-256 of each changed API
   contract/schema file, not only the service implementation files.
2. After health and readiness pass, verify all of the following against the
   running container: `docker ps` image tag, `/opt/yiai/qc-server/current`
   symlink, and the recorded contract/schema checksums. When the runtime image
   has compiled the app and deleted `.py` files, compare the host source with
   the loaded code object. A missing `.py` inside that image is expected.
3. Smoke-test the changed contract itself.  For a request-schema change, inspect
   the running OpenAPI schema or perform an authenticated request with the new
   fields; a generic health probe is insufficient.
4. Re-read the image tag and current symlink after the smoke test.  If either
   changed, treat the release as overwritten, investigate the concurrent
   publisher, and do not report success for the displaced release.

Source: 2026-10-28 unified-catalog overlay follow-up. A late source edit was
tested locally but the staging copy remained old, so repeated no-cache rebuilds
still deployed the old behavior. For overlay releases, re-copy every late edit
into staging and compare source, staging, archive-member and running-container
SHA-256 before accepting the release. Rebuilding an unchanged stale staging
copy is not a new fix. A catalog read API can still pass while recommendation
assembly is broken; smoke the changed business chain with the real catalog
provider, including same-ID/different-display-name acceptance for every affected
category.

A fresh `docker exec` Python process inherits the container configuration, not
necessarily custom environment variables that an entrypoint added only to PID 1.
Before diagnosing a probe-only database address such as `127.0.0.1:3308` as a
production misconfiguration, compare non-secret database settings with PID 1.
Run the probe with the reviewed production profile or import `/proc/1/environ`
without printing secret values; do not change business code to compensate for a
probe-environment mismatch.

### PostgreSQL artifact preflight

Before a MySQL-to-PostgreSQL cutover, validate the content-addressed, prebuilt
`linux/amd64` Docker archive without replacing production:

```bash
QC_DEPLOY_CONFIRM=PREFLIGHT_QC_SERVER_PG_ARTIFACT \
QC_DEPLOY_CANDIDATE_ID=<12-hex-content-id> \
QC_DEPLOY_ARTIFACT_SHA256=<docker-archive-sha256> \
QC_DEPLOY_IMAGE=qc-server:candidate-<content-id>-linux-amd64 \
QC_DEPLOY_IMAGE_ID=sha256:<image-config-id> \
QC_DEPLOY_PG_PREFLIGHT_ENV=/opt/yiai/qc-server/secrets/profiles/qc-server-pg-preflight-<content-id>-<stamp>.env \
QC_DEPLOY_PG_PREFLIGHT_ENV_SHA256=<profile-sha256> \
QC_DEPLOY_PG_NETWORK=qc-db-network \
QC_DEPLOY_KNOWN_HOSTS=/secure/qc-known-hosts \
QC_DEPLOY_IDENTITY_FILE=/secure/qc-deploy-key \
~/.codex/skills/qc-deploy/scripts/preflight_qc_server_pg_artifact.sh \
  --execute /absolute/path/to/candidate.docker.tar
```

This command refuses to run during ETL, verifies the local and remote artifact
SHA-256, loads only the reviewed image, validates the immutable root-owned
profile, and runs a constrained PostgreSQL/Redis candidate with no published
port. It requires `/health=200`, `/ready=200`, PostgreSQL transaction read-only,
Redis `PING`, dependency imports, and `pip check`, then removes only its exact
preflight container. It never replaces `qc-server` and cannot perform cutover.

### PostgreSQL cutover executor

`scripts/cutover_qc_server_pg_artifact.sh` is the only reviewed PostgreSQL
production switch path. Its dry-run performs no remote action. Execution is
fail-closed unless all SHA-bound profiles and artifacts still match, the latest
formal preflight is bound to the unchanged production container, ETL is stopped,
the current MySQL application has `MIGRATION_WRITE_FREEZE=true`, MySQL global
read-only and super-read-only remain enabled, the event scheduler is off, and a
root-owned terminal gate issued within ten minutes reports `GO` for the exact
cutover ID. Candidate `/ready` must be 200 and PostgreSQL must be writable after
the switch. Any post-stop failure recreates the recorded MySQL image using the
separately pinned rollback profile and network.

The required preceding phase uses
`scripts/activate_qc_server_mysql_freeze.sh`. It replaces the application with
the reviewed candidate still connected to MySQL, but with
`MIGRATION_WRITE_FREEZE=true` and a read-only MySQL session. It refuses active
ETL and automatically restores the recorded MySQL image/profile on failure.
It does not set MySQL global read-only flags, stop schedulers, copy final data,
or switch to PostgreSQL; those remain separately approved cutover operations.

### PostgreSQL post-cutover releases

After `qc-server` has switched to PostgreSQL, do not use
`scripts/deploy_qc_server.sh`: its profile validation and default network are
intentionally MySQL-specific. Use the repository's
`qc-server/scripts/postgres/deploy_qc_server_pg_release.sh` path. Run its
default dry-run first and execute only with its PostgreSQL confirmation,
SHA-bound read-only/preflight and writable/production profiles, fixed
`known_hosts`, and deployment key.

The production container must remain attached to both the PostgreSQL/Redis
network and the network shared with `qc-web`. A PostgreSQL cutover that recreates
`qc-server` on only the database network leaves `/health` and `/ready` healthy
on port 8001 but makes Web `/api` requests fail with Nginx 502. Before and after
replacement, inspect both containers' actual network membership, resolve
`qc-server:8000` from `qc-web`, reload Nginx after the new attachment, and prove
Web-proxied authentication routes. Preserve the old container as the automatic
rollback target until the observation window ends.

Source: 2026-08-27 PostgreSQL production cutover follow-up. The new backend was
healthy on `qc-db-network`, but `qc-web` remained on its existing shared network
and kept the old upstream address. Direct backend login passed while browser
login returned 502. Restoring the shared attachment fixed the incident; the PG
post-cutover updater now gates both networks, License, JWT handoff, and ETL
timers.

### Runtime image contract check

Source: 2026-09-29 PostgreSQL release `7ff1eb0`. `deploy_qc_server_pg_release.sh`
builds an image that runs `compileall -b` and deletes every `.py`. Four gates
failed closed before `docker stop`, so production was left on the previous
image until the script itself was fixed:

- macOS `tar` embeds AppleDouble `._*` members unless `COPYFILE_DISABLE=1`.
  Those files contain NUL bytes and `compileall` aborts. The release script
  now exports that variable before creating the archive. Provenance xattr
  warnings from GNU tar are not AppleDouble members.
- The probe tmpfs must be uid/gid 10001. A root-owned tmpfs over `/app/logs`
  is mode 0750, and the image user cannot create `medical_qc.log` at import.
- The runtime image uninstalls pip. `pip check` exits 126. Dependency presence
  stays on the Python import probe.
- `release-contract-manifest.json` is not copied into the image. Feed the host
  manifest and sources on stdin. Compare each loaded `.pyc` with
  `SourceFileLoader.source_to_code(..., _optimize=0)` using code-object
  equality. Do not require `/app/<path>.py` to exist, and do not use
  `marshal.dumps` equality: a frozenset constant's wire order follows
  `PYTHONHASHSEED` even when the code objects are equal.

A failure before `docker stop` leaves the current `qc-server` running. Do not
retag that container onto a probe image by hand.

## Environment invariants

- Host: `192.168.1.54`, SSH user `root`.
- Backend: container `qc-server`, host `8001` to container `8000`.
- Backend releases: `/opt/yiai/qc-server/releases`; current symlink: `/opt/yiai/qc-server/current`.
- Preserve `/opt/yiai/qc-server/uploads:/app/uploads` and `/opt/yiai/qc-server/logs:/app/logs`.
- Database: inspect the running backend before selecting a workflow. On the
  verified post-cutover instance, PostgreSQL 17 is production; MySQL 8 on host
  port `3308` is read-only rollback only.
- Frontend: container `qc-web`, host port `3002`.
- Do not touch the legacy MySQL on `3306`.
- Do not touch DFAI or ports `80/443`.

## Frontend upstream verification

- Never infer an internal upstream port from a host-published port, service name, or stale deployment note. Before publishing `qc-web`, inspect the running target container's command/exposed configuration and prove connectivity from the currently running `qc-web` container to the exact `container-name:port/health` pair.
- Keep the candidate gate strict for both `qc-server` and `platform-server`. If either upstream fails, let the versioned frontend deployment roll back; diagnose the actual container network/port and rerun the full gate instead of forcing the candidate online.

Source: 2026-08-12 HIS agent platform permission release. The first `qc-web` candidate used `platform-server:8010` while the container listened on `8000`; `/login` was healthy but the dual-upstream gate correctly rejected and restored the old frontend. Runtime inspection and an in-container `wget` established the correct port before the successful retry.

### QC login → platform handoff invariant

When `qc-web` redirects an authenticated user to `/platform`, the same
qc-server access JWT is verified by `platform-server`. Before and after every
qc-server deployment, compare (without printing values) the fingerprints of
`JWT_SECRET_KEY`, `JWT_ISSUER`, `JWT_AUDIENCE`, and `JWT_ALGORITHM` on
`qc-server` with `PLATFORM_JWT_SECRET_KEY`, `PLATFORM_JWT_ISSUER`,
`PLATFORM_JWT_AUDIENCE`, and `PLATFORM_JWT_ALGORITHM` on `platform-server`.
They must match. Also mint a short-lived synthetic administrator token inside a
throwaway/probe container and prove `GET /api/platform/v1/overview` returns
200 through the platform network; never use or log a real user's token.

If ordinary `POST /api/v1/auth/login` is 200 but the immediate platform
overview request is 401, do not debug credentials or the web proxy first: this
is the expected symptom of the cross-service JWT configuration mismatch. Fix
both immutable candidate and rollback profiles together (same keyset), keep
recoverable timestamped copies, redeploy qc-server, and tell users to log in
again because old tokens will be invalidated.

Source: 2026-08-22 DFHIS-31942 release. The hardened qc-server profile had a
different secret and omitted issuer/audience while platform-server required
all three, so login succeeded but `/platform` failed with 401.

## Safety

- Build the new image before stopping the current container.
- Never copy `.env` or `.env.prod` into a release. Candidate and rollback use
  separately pinned `root:root` 0400/0600 profiles under
  `/opt/yiai/qc-server/secrets/profiles`.
- Bind each profile's content SHA-256 and normalized keyset SHA-256 during
  preflight, and recheck both bindings immediately before candidate or rollback
  container creation.
- Never use a built-in password, `sshpass -p`, disabled host-key checking, or
  a default Docker bridge. SSH keys and fixed known_hosts are mandatory.
- Do not run database migrations unless explicitly requested.
- **MySQL DDL authority (2026-08-23, assistant skill library):** the production
  `qc_app` account intentionally has no `CREATE` privilege. After the user has
  explicitly approved a reviewed migration, execute the exact migration only
  through the `medqc-mysql8` container's internally held administrator
  credential, never by widening `qc_app` permissions or exposing credentials.
  Verify the target table and its indexes, then exercise the affected API with
  a short-lived synthetic role token; health checks alone do not catch a
  missing-table HTTP 500.
- Treat a failed health check or missing required Python dependency as a failed deployment and verify rollback health.
- Do not delete the previous release or image during the deployment.
