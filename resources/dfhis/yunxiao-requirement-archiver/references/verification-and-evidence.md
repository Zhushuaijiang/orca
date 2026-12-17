# Verification And Evidence

Use this reference for DFHIS runtime, UI, micro-frontend, authentication, and deployed-package verification. Keep `SKILL.md` as the workflow index and load this file only when the requirement needs these gates.

## Evidence record

Every material claim should carry:

- `type`: `runtime`, `build`, `test`, `e2e`, `database`, `deployment`, `smoke`, or `screenshot`.
- `status`: `passed`, `failed`, `blocked`, or `superseded`.
- `capturedAt`, `environment`, and `executionSurface` (shell, child app, browser, service, or database).
- `source`, `targetCommit` or package/hash, observation, and limitations.

Do not treat a command transcript, old screenshot, or git history as proof of a revised behavior. When a contract or material implementation changes, mark earlier evidence `superseded` and recapture the affected evidence from the final diff.

## UI and micro-frontend gate

1. Read the requirement contract and turn each UI claim into an observable check: position, width/right edge, row/column alignment, input-area geometry, visible text, route, or workflow state.
2. Prove the actual runtime owner. Trace shell route/menu/tab state, micro-frontend registration, mounted child path, entry HTML, hashed assets, and the concrete page route. A shell page or default `entry` alone is insufficient.
3. Capture network and DOM evidence for the child entry, `config.json` when present, JS/CSS assets, and a route/page chunk. Assert the qiankun container is visible and populated with the expected child root.
4. Use semantic selectors and assert the exact page or workflow state. Directly opening `/apps/<id>/...` is valid only after proving that the shell prepared the matching menu/tab/mount state, or when the child is explicitly the target surface.
5. Capture a screenshot of the business page, not only login, shell home, or a menu. Inspect it visually and record numeric geometry measurements where layout is part of acceptance. Reject blank mounts, stale assets, `Unexpected token '<'`, bootstrap/mount/CORS failures, and console errors from the changed child app.

### Console-error-first for blank/white-screen

When the defect symptom is a blank page, white screen, or component that fails to render, the console error output is the primary diagnostic evidence — more important than any static code analysis. Capture it before proposing root cause:

1. Ask the user for browser DevTools Console output (all red errors). This is mandatory for blank-screen defects.
2. Or scaffold a Playwright capture: `page.on('console', msg => console.log(msg.type(), msg.text()))` and `page.on('pageerror', err => console.log(err.message))`.
3. Record the console errors as `type: runtime, status: passed` evidence with the specific error messages.
4. Only after console errors are captured, correlate with static code to form a root-cause hypothesis.

Do not reverse this order. In DFHIS-31796, 4 review agents diagnosed root cause from static analysis (`canShuList` naming conflict), all agreed, and all were wrong. The actual root cause (circular import) was visible only in the runtime console error. The session spent 8 days on 6 failed fix rounds before console errors were captured.

The required loop is:

```text
implement
  -> focused self-test
  -> build/runtime refresh
  -> screenshot + DOM measurement
  -> visual inspection against the contract
  -> if mismatch: record defect, edit, and repeat
```

Build success with a wrong screenshot is a UI failure. A final verification must use the same final diff that will be reviewed, committed, pushed, or released.

## Local screenshot capture recipe

For DFHIS qiankun frontends, do not conclude "the sub-app cannot render locally". Stand up the local stack against the 152 environment:

- Run three dev servers together: the main portal `df-web-main` (default `:9000`, proxying the 152 gateway `192.168.1.151:9000`), the target sub-app (for example `df-web-zhushujugl` on `:8033`; in dev mode the portal's `src/config/apps/apps.dev.js` loads the child from localhost), and the shared module `df-web-bui` (`:8034`). Without `df-web-bui` the portal bootstrap fails and pages stay blank.
- Legacy webpack frontends need Node 18 with `export NODE_OPTIONS=--openssl-legacy-provider`.
- Capture with `playwright-core` installed under `{需求目录}/e2e/` (never in the product repo): `chromium.launch({ channel: 'chrome', headless: true })` reuses the installed Chrome, so no browser download is needed. Orca computer-use is an alternative only when `orca computer permissions --json` shows Accessibility and Screen Recording granted; otherwise do not loop on `permission_denied`.
- Login with the 152 万能密码 obtained through the approved read-only parameter lookup (see `dfhis-company-environment`), kept in an ignored local credential file and never echoed. The login account must be the employee 工号 (for example `DBA`, resolved from `gy_zhigongxx`); Chinese display names fail.
- Playwright pitfalls seen in practice: remove blocking overlays (`.df-utils-message-wrapper`, `.el-message`, `.v-modal`) via injected JS before clicking; add explicit waits for slow system-list drawers and qiankun mounts; pass strings instead of closures into `page.evaluate`; if row click/dblclick does not open an edit drawer, open the same dialog component through the `新增` button.

## Screenshot upload and Yunxiao comment

Self-test screenshots are delivery evidence and must reach the work item:

1. Copy final images to `{需求目录}/evidence/screenshots/` with DFHIS-id-prefixed descriptive names.
2. Compress each image; the Yunxiao MCP rejects large request bodies with `HTTP 413 Payload Too Large`. Use `sips -Z 1100 -s format jpeg -s formatOptions 45 in.png --out out.jpg` (`-s pixelsWide` combined with `-s format` silently writes nothing). When cropping an evidence region, do it in two passes: `sips -c H W --cropOffset Y X in.png --out /tmp/crop.png`, then the resize/format pass; combining crop with resize/format in one command produced wrong geometry and oversized output (2026-11-15).
3. Upload with `scripts/upload_yunxiao_attachment.py --requirement-dir {需求目录} --file {image}`; it returns `attachmentId` and an `embedMarkdown` image link.
4. Post a comment whose body embeds those `embedMarkdown` links via `scripts/comment_yunxiao.py`, so the images render inline on the work item, and record the attachment/comment ids in the handoff document.
5. Full-resolution images and screen recordings: skip the JPEG downscale and post the original file to `POST https://openapi-rdc.aliyuncs.com/oapi/v1/projex/organizations/{orgId}/workitems/{workItemId}/attachments` with header `x-yunxiao-token` and multipart `file` (measured 2026-11-01: 7.37 MB mp4 accepted, id/size read back unchanged; ≤10 MB limit still applies). The 100 KB cap is an MCP-gateway body limit only.


## Authentication and environment evidence

- Prove the login contract: account, system/tenant/site, required fields, login response, active application, and menu permission. Do not replace integrated login with a token-only stub.
- Use approved environment references and read-only parameter/account checks to obtain credentials. Never guess, brute-force, scrape browser tokens, or write secrets into the repository.
- If a tool is missing, use the repository-selected runtime, an installed browser, a temporary isolated database driver, or a test-only shim. Auxiliary shims cannot replace the real child mount or business workflow.
- If three materially different safe approaches fail, stop with the exact blocker, evidence, and responsible owner/action. Do not repeat an unchanged deterministic command.

## Defect not reproducible on the latest build

When a reported defect cannot be reproduced on the build currently deployed in the feedback environment, do not invent a code fix. Close as `blocked` (owner `qa`) with a retest request:

- Prove deployment identity before concluding: frontend package `Last-Modified` / `config.json` build stamp, CDN kernel bundle `Last-Modified` plus size/md5, and the reporter's session time (attachment timestamps, visit completion time). If the reporter's session predates the deployment — or the old bundle is no longer served — state that the two versions cannot be compared byte-for-byte.
- Static proof alone is not enough: run the real UI path with instrumentation (wrap `scrollIntoView` / `focus` / `setSelection` / the suspect library entry in `addInitScript`, sample `scrollTop`, record call stacks) and report zero-call counts, stable scroll position and unchanged `activeElement` as evidence.
- Add one discriminating control run (for example, fill the reportedly required-empty field, then repeat the action) so QA can separate "precondition missing" from "already fixed".
- Closeout: keep the original work-item status, do not move to 开发测试, do not hand off to a developer, do not write structured completion fields. Post exactly one comment asking QA to retest on the latest build with the control run, record comment/attachment ids in the archive, and keep the contract `blocked`, owner `qa`.

## Closeout

Before push or Yunxiao completion, review the final diff, rerun focused tests/builds, recapture the final screenshot/DOM evidence, stop temporary servers, release browser resources, and record residual environment limitations separately from product failures.
