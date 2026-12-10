import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultTokenStore } from './confirm_tokens.mjs';
import { redactSecrets } from './env_config.mjs';
import {
  detectDangerousMagicWrite,
  isIsolatedSelfTestPath,
  joinApiPath,
  MagicApiClient,
  parseAndValidateSafeMagicPath,
} from './magic_client.mjs';
import { DFAPP_PLUGIN_44_MEMBERS, loadAnchorFixtures } from './scaffold.mjs';
import { runStaticLint, validateChaJianPzJson } from './static_lint.mjs';
import {
  jsonToXml,
  parseXMLExamAndLab,
  safeStringify,
  xmlToJson,
} from './sandbox_worker.mjs';

export { jsonToXml, parseXMLExamAndLab, safeStringify, xmlToJson };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKER_SCRIPT_PATH = path.join(__dirname, 'sandbox_worker.mjs');

const DEFAULT_VM_SYNC_TIMEOUT_MS = 2000;
const DEFAULT_PLUGIN_TIMEOUT_MS = 60000;

/**
 * Parent-side Fail-Closed live MagicAPI proxy (P1-1 + P1-2 + P2):
 * - Validates and normalizes every incoming URL through the single authoritative `parseAndValidateSafeMagicPath`
 *   (blocks traversal, encoded slashes, multi-encoding, protocol-relative URLs, strips `#hash` & `?query` while
 *   forwarding merged query params).
 * - Isolates script/meta caches by `${upperMethod}:${cleanPath}` so GET read-only cache NEVER leaks into POST writes.
 * - Lazily inspects resource tree + MagicScript source for the ACTUAL resolved runtime `${upperMethod}:${cleanPath}`.
 * - Blocks any path/name/script matching `detectDangerousMagicWrite`.
 * - For any non-isolated path (`!isIsolatedSelfTestPath(cleanPath)`), if management login fails,
 *   the path is absent from the resource tree, or its MagicScript source cannot be read to verify
 *   read-only safety, HARD REJECT (Fail-Closed).
 */
function createParentLiveMagicProxy({ activeMagicClient, envCfg, initialScriptsByPath = {} }) {
  const scriptCache = new Map(); // key: `${METHOD}:${cleanPath}`
  const metaCache = new Map();   // key: `${METHOD}:${cleanPath}`
  const fallbackScriptsByPath = new Map(); // legacy method-less keys, ONLY consulted when resource tree has no match

  for (const [k, v] of Object.entries(initialScriptsByPath || {})) {
    const methodMatch = String(k).match(/^(GET|POST|PUT|DELETE|PATCH|HEAD):(.*)$/i);
    if (methodMatch) {
      const m = methodMatch[1].toUpperCase();
      const { cleanPath } = parseAndValidateSafeMagicPath(methodMatch[2], { stripApiPrefix: true });
      scriptCache.set(`${m}:${cleanPath}`, String(v || ''));
    } else {
      const { cleanPath } = parseAndValidateSafeMagicPath(k, { stripApiPrefix: true });
      fallbackScriptsByPath.set(cleanPath, String(v || ''));
    }
  }

  let treeLoaded = false;
  let treeCache = null;
  let treeLoadError = null;

  async function ensureTree() {
    if (treeLoaded) return { tree: treeCache, error: treeLoadError };
    treeLoaded = true;
    if (!activeMagicClient) {
      treeLoadError = new Error('live_magic_readonly 模式需要目标环境配置（env + MAGIC_BASE_URL）。');
      return { tree: null, error: treeLoadError };
    }
    try {
      treeCache = await activeMagicClient.getResourceTree();
      return { tree: treeCache, error: null };
    } catch (err) {
      treeLoadError = err;
      return { tree: null, error: err };
    }
  }

  async function resolveScriptForPath(cleanPath, upperMethod) {
    const cacheKey = `${upperMethod}:${cleanPath}`;
    if (scriptCache.has(cacheKey)) {
      return {
        script: scriptCache.get(cacheKey),
        meta: metaCache.get(cacheKey) || null,
        inspectError: null,
      };
    }

    const { tree, error } = await ensureTree();
    if (error || !tree) {
      if (fallbackScriptsByPath.has(cleanPath)) {
        return {
          script: fallbackScriptsByPath.get(cleanPath),
          meta: null,
          inspectError: null,
        };
      }
      return {
        script: '',
        meta: null,
        inspectError: error || new Error('MagicAPI 管理资源树不可用'),
      };
    }

    const apis = tree.apis || [];
    const exactMatch = apis.find(
      (a) => joinApiPath(a.fullPath) === cleanPath && String(a.method || '').toUpperCase() === upperMethod
    );
    const found = exactMatch || apis.find((a) => joinApiPath(a.fullPath) === cleanPath && !a.method);
    if (!found || !found.id) {
      if (fallbackScriptsByPath.has(cleanPath)) {
        return {
          script: fallbackScriptsByPath.get(cleanPath),
          meta: null,
          inspectError: null,
        };
      }
      return {
        script: '',
        meta: null,
        inspectError: new Error(`MagicAPI 资源树未命中路径 ${upperMethod} ${cleanPath}`),
      };
    }

    try {
      const det = await activeMagicClient.getResourceFile(found.id);
      const src = String(det?.resource?.script || '');
      scriptCache.set(cacheKey, src);
      metaCache.set(cacheKey, det?.resource || null);
      return { script: src, meta: det?.resource || null, inspectError: null };
    } catch (err) {
      return { script: '', meta: null, inspectError: err };
    }
  }

  return async function handleLiveHttpRequest({ rawUrl, normPath, method, query, body, headers, timeoutMs }) {
    const upperMethod = String(method || 'POST').toUpperCase();

    let cleanPath;
    let embeddedQuery;
    try {
      const parsed = parseAndValidateSafeMagicPath(rawUrl ?? normPath ?? '', {
        stripApiPrefix: true,
        errorCode: 'LIVE_MAGIC_PATH_TRAVERSAL_BLOCKED',
      });
      cleanPath = parsed.cleanPath;
      embeddedQuery = parsed.embeddedQuery;
    } catch (err) {
      return {
        ok: false,
        securityBlocked: true,
        code: err?.code || 'LIVE_MAGIC_PATH_TRAVERSAL_BLOCKED',
        error: redactSecrets(err?.message || String(err), envCfg?._secrets),
      };
    }

    if (!activeMagicClient) {
      return {
        ok: false,
        securityBlocked: true,
        code: 'LIVE_MAGIC_CLIENT_MISSING',
        error: 'live_magic_readonly 模式需要目标环境配置（env + MAGIC_BASE_URL）。',
      };
    }

    // 1. Immediate path-level blacklist check
    const pathDanger = detectDangerousMagicWrite({ apiPath: cleanPath });
    if (pathDanger.blocked) {
      return {
        ok: false,
        securityBlocked: true,
        code: 'LIVE_MAGIC_DANGEROUS_WRITE_BLOCKED',
        error: `live_magic_readonly 安全拦截: ${pathDanger.hits.map((h) => h.message).join('; ')}`,
      };
    }

    // 2. Lazy runtime MagicScript source inspection for the ACTUAL resolved `${upperMethod}:${cleanPath}`
    const { script, meta, inspectError } = await resolveScriptForPath(cleanPath, upperMethod);
    const danger = detectDangerousMagicWrite({
      script,
      apiPath: cleanPath,
      name: meta?.name || '',
    });
    if (danger.blocked) {
      return {
        ok: false,
        securityBlocked: true,
        code: 'LIVE_MAGIC_DANGEROUS_WRITE_BLOCKED',
        error: `live_magic_readonly 源码写库拦截 (${upperMethod} ${cleanPath}): ${danger.hits.map((h) => h.message).join('; ')}`,
      };
    }

    // 3. Fail-Closed for any non-isolated path when management inspect fails, path is absent, or source is unreadable
    const isolated = isIsolatedSelfTestPath(cleanPath);
    if (!isolated && (!script.trim() || inspectError)) {
      const reason = inspectError ? redactSecrets(inspectError.message || String(inspectError), envCfg?._secrets) : '源码为空';
      return {
        ok: false,
        securityBlocked: true,
        code: 'LIVE_MAGIC_UNVERIFIED_NON_ISOLATED',
        error: `live_magic_readonly Fail-Closed 拒绝：目标路径 ${upperMethod} ${cleanPath} 不在隔离命名空间（/_mcp_selftest/* 或 /_mcp_sandbox/*）且无法读取 MagicScript 源码核实只读性（${reason}）。`,
      };
    }

    // 4. Execute runtime call inside parent using validated `cleanPath` and merged query params
    const mergedQuery = {
      ...embeddedQuery,
      ...(query && typeof query === 'object' ? query : {}),
    };
    try {
      const res = await activeMagicClient.invokeRuntimeEndpoint({
        apiPath: cleanPath,
        method: upperMethod,
        query: Object.keys(mergedQuery).length > 0 ? mergedQuery : null,
        body: body ?? null,
        headers: headers || {},
        timeoutMs: Number(timeoutMs) || 15000,
      });
      return { ok: true, cleanPath, res };
    } catch (err) {
      return {
        ok: false,
        securityBlocked: false,
        code: err?.code || 'LIVE_MAGIC_HTTP_ERROR',
        error: redactSecrets(err?.message || String(err), envCfg?._secrets),
      };
    }
  };
}

/**
 * Execute one scenario in an isolated child Node process:
 * - `--disallow-code-generation-from-strings`: blocks host-realm constructor escapes (`EvalError`)
 * - `env: {}`: zero inherited host secrets/env vars
 * - Hard parent `SIGKILL` watchdog timer
 * - Controlled IPC proxy for `live_magic_readonly`
 */
function executeScenarioInSubprocess({
  code,
  chaJianPzJson,
  parsedPz,
  maoDianDm,
  inputParams,
  scenario,
  mode,
  mockResponses,
  fuJiaScripts,
  vmSyncTimeoutMs,
  envCfg,
  liveProxyHandler,
}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const configuredTimeoutMs = Number(parsedPz?.timeout) > 0 ? Number(parsedPz.timeout) : DEFAULT_PLUGIN_TIMEOUT_MS;
    const effectiveRaceMs = scenario === 'timeout' ? Math.min(configuredTimeoutMs, 100) : Math.min(configuredTimeoutMs, 15000);
    const hardKillMs = Math.max(vmSyncTimeoutMs + effectiveRaceMs + 2500, 5000);

    const child = spawn(
      process.execPath,
      ['--disallow-code-generation-from-strings', WORKER_SCRIPT_PATH],
      {
        env: {},
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      }
    );

    let settled = false;
    let stderrBuf = '';
    child.stderr?.on('data', (chunk) => {
      if (stderrBuf.length < 4000) stderrBuf += String(chunk);
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      try {
        if (!child.killed && child.exitCode === null) child.kill('SIGKILL');
      } catch {}
      resolve(redactSecrets(result, envCfg?._secrets));
    };

    const killTimer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {}
      finish({
        scenario,
        ok: false,
        timedOut: true,
        hostAction: 'continue',
        configuredTimeoutMs,
        latencyMs: Date.now() - t0,
        failures: [`子进程沙箱执行超时（超过硬上限 ${hardKillMs}ms），已 SIGKILL 终止。`],
        trace: { requests: [], liveCalls: [], securityBlocks: [] },
      });
    }, hardKillMs);

    child.on('message', async (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'live_http_request') {
        let resp;
        try {
          resp = liveProxyHandler
            ? await liveProxyHandler(msg)
            : { ok: false, securityBlocked: true, code: 'LIVE_PROXY_UNAVAILABLE', error: 'live_magic_readonly 代理未初始化' };
        } catch (err) {
          resp = {
            ok: false,
            securityBlocked: true,
            code: err?.code || 'LIVE_PROXY_ERROR',
            error: redactSecrets(err?.message || String(err), envCfg?._secrets),
          };
        }
        if (!settled && child.connected) {
          child.send({ type: 'live_http_response', reqId: msg.reqId, ...resp });
        }
        return;
      }
      if (msg.type === 'scenario_result') {
        if (msg.ok && msg.result) {
          finish(msg.result);
        } else {
          finish({
            scenario,
            ok: false,
            latencyMs: Date.now() - t0,
            failures: [msg.error || '沙箱子进程执行失败'],
            trace: { requests: [], liveCalls: [], securityBlocks: [] },
          });
        }
      }
    });

    child.on('error', (err) => {
      finish({
        scenario,
        ok: false,
        latencyMs: Date.now() - t0,
        failures: [`拉起隔离沙箱子进程失败: ${err.message}`],
        trace: { requests: [], liveCalls: [], securityBlocks: [] },
      });
    });

    child.on('exit', (exitCode, signal) => {
      if (!settled) {
        finish({
          scenario,
          ok: false,
          latencyMs: Date.now() - t0,
          failures: [
            `隔离沙箱子进程异常退出 (code=${exitCode}, signal=${signal})${stderrBuf ? `: ${stderrBuf.trim().slice(0, 300)}` : ''}`,
          ],
          trace: { requests: [], liveCalls: [], securityBlocks: [] },
        });
      }
    });

    child.send({
      type: 'run_scenario',
      payload: {
        code,
        chaJianPzJson,
        parsedPz,
        maoDianDm,
        inputParams,
        scenario,
        mode,
        mockResponses,
        fuJiaScripts,
        vmSyncTimeoutMs,
      },
    });
  });
}

/**
 * High-fidelity subprocess-isolated headless simulation tool (`his_plugin_simulate`).
 * Issues HMAC-SHA256 verification_hash ONLY when static_lint + all scenarios pass.
 */
export async function runPluginSimulation(
  {
    code,
    chaJianPzJson,
    maoDianDm = '2',
    scenarios = ['ok', 'block', 'down', 'timeout'],
    mode = 'mock',
    mockInput = null,
    mockResponses = {},
    fuJiaScripts = [],
    envCfg = null,
    magicClient = null,
    knownMagicScriptsByPath = {},
    vmSyncTimeoutMs = DEFAULT_VM_SYNC_TIMEOUT_MS,
  },
  tokenStore = defaultTokenStore
) {
  const lintRes = runStaticLint({ code, chaJianPzJson });
  const pzCheck = validateChaJianPzJson(chaJianPzJson);
  if (!lintRes.ok || !pzCheck.ok) {
    return {
      ok: false,
      mode,
      staticLint: lintRes,
      verification_hash: null,
      scenarios: [],
      error: '静态门禁未通过，拒绝进入沙箱签发 verification_hash。',
    };
  }

  if (!['mock', 'live_magic_readonly'].includes(mode)) {
    throw new Error(`不支持的 mode=${mode}，仅允许 mock 或 live_magic_readonly`);
  }

  let activeMagicClient = magicClient;
  let liveProxyHandler = null;
  if (mode === 'live_magic_readonly') {
    if (!activeMagicClient && envCfg) {
      activeMagicClient = new MagicApiClient(envCfg);
    }
    liveProxyHandler = createParentLiveMagicProxy({
      activeMagicClient,
      envCfg,
      initialScriptsByPath: knownMagicScriptsByPath,
    });
  }

  const fixtures = loadAnchorFixtures();
  const inputParams =
    mockInput ||
    (fixtures.byAnchorCode && fixtures.byAnchorCode[String(maoDianDm)]) ||
    fixtures.menzhen ||
    fixtures.default;

  const scenarioList = Array.isArray(scenarios) && scenarios.length > 0 ? scenarios : ['ok', 'block', 'down', 'timeout'];
  const scenarioResults = [];
  for (const sc of scenarioList) {
    const res = await executeScenarioInSubprocess({
      code,
      chaJianPzJson,
      parsedPz: pzCheck.parsed,
      maoDianDm,
      inputParams,
      scenario: sc,
      mode,
      mockResponses,
      fuJiaScripts,
      vmSyncTimeoutMs,
      envCfg,
      liveProxyHandler,
    });
    scenarioResults.push(res);
  }

  const allPassed = scenarioResults.every((r) => r.ok);
  let issued = null;
  if (allPassed) {
    issued = tokenStore.issueVerificationHash({
      code,
      chaJianPzJson,
      passedScenarios: scenarioResults.map((r) => r.scenario),
      mode,
    });
  }

  return {
    ok: allPassed,
    mode,
    isolationMode: 'subprocess_empty_env_disallow_codegen',
    dfAppPluginMemberCount: DFAPP_PLUGIN_44_MEMBERS.length,
    staticLint: lintRes,
    scenarios: scenarioResults,
    verification_hash: issued ? issued.verification_hash : null,
    verificationMeta: issued,
  };
}
