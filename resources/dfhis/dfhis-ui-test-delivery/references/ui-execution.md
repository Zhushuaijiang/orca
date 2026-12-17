# Safe UI execution

- Confirm URL, account, system, department/ward, and safe subject before execution.
- Prefer existing records and read-only queries; never change production-like data to fit a case.
- Prefer role, label, placeholder, exact scoped text, then stable application attributes.
- Capture the decisive assertion and a failure screenshot; close the context to finalize video.
- In a pure browser container, initialize `window.chrome.isDfHisLauncherStart = false` before navigation; this selects the web fallback without faking launcher commands, login, or tokens.
- Redact passwords, tokens, cookies, and authorization headers from logs and network evidence.
- Stop before Save, Submit, Charge, Dispense, Refund, or another mutation without explicit authority, a named test subject, and cleanup.

## Verify an undeployed final build from inside the sandbox (DFHIS-32776, 2026-10-21)

When the online shell runs another requirement's branch and publishing the final branch is not authorized, do not skip page evidence and do not point the gray entry at the Mac.

- The browser runs inside the sandbox container: `localhost` / `127.0.0.1` there is the container itself. The remote sandbox host (`192.168.1.10`) cannot reach the Mac's LAN address (`192.168.200.x`; verified with a direct curl on 2026-10-21). Binding a public port on that shared host is also not acceptable.
- Build the production dist of the final commit and copy it under the artifact root (already mounted read-only at `/artifacts/<work-item>`). Start a minimal static server from inside the test script, bound to `127.0.0.1:8100`:
  - correct MIME for html/js/css/json/svg/png/woff/woff2/ttf/map; extension-less paths fall back to `index.html`;
  - `Access-Control-Allow-Origin: *` and `Cache-Control: no-store` — the shell's `import-html-entry` fetches the sub-app HTML/JS cross-origin via XHR;
  - never bind `0.0.0.0` or expose a host port; keep the server in the container's own network namespace and close it in `finally`.
- On the shell origin before navigation, inject `sessionStorage.devDebug='test'` and `sessionStorage['<sub-app-name>']='//127.0.0.1:8100'`. `/api` still resolves against the shell origin and reaches the environment gateway, so backend changes still require a real deployment.
- Assert the gray hit **after** navigating to the target route/tab, filtering captured requests for `127.0.0.1:8100` and the actual `app.<hash>.js`. Asserting on the login/home page produces a false "gray not hit" even when the final build did load (DFHIS-32776 first run showed the new columns while the pre-navigation assertion failed).
- When a field is null in the API response, compare the read-only database value before calling it a data problem: it may be an unpublished backend branch. Mark that case `blocked` with the exact rerun condition; a passing backend unit test is not a UI pass.

## Confirm which build the environment actually serves

Before attributing any screenshot or failure to your branch, verify deployment freshness by fetching `/apps/<sub-app-id>/config.json` from the shell origin and checking it carries the expected commit/branch marker (pattern in `dfhis-e2e-reuse/scripts/DFHIS-32397/ui-test/DFHIS-32397/automation/test_dfhis_32397.cjs`). On 2026-10-21 both the 151 and 152 portals were serving another requirement's branch (`feature-DFHIS-32253`, not the final `cb81f98`), so a plain page walk would have produced evidence about the wrong build — use the in-container gray-load path above, or state the deployment blocker explicitly.
