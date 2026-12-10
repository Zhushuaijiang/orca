#!/usr/bin/env node
/**
 * L4 Playwright Real Browser Verification Runner (152 & 199).
 *
 * - Dynamically uses host Playwright via HIS_PLUGIN_DEV_PLAYWRIGHT_PATH (zero bundled browser binaries).
 * - Creates isolated `/_mcp_selftest/l4_browser_echo` (MagicAPI) + `MCP自测验证插件_勿启用` (HIS qiYongBz=2).
 * - Context A (devDebug='test'): verifies real browser session loads test plugin, calls `:9059` via /api/df-oapi,
 *   captures screenshot, and asserts 0 console errors.
 * - Context B (brand-new isolated BrowserContext + non-DBA normal account, NO devDebug):
 *   strictly refuses DBA (Gate 1 Constraint 5), proves test plugin has zero visibility/leakage, captures screenshot.
 * - `finally`: cleans up test plugin + OSS + MagicAPI and verifies zero residual dirty data via readback.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { SecurityTokenStore } from '../scripts/lib/confirm_tokens.mjs';
import { redactSecrets, resolveEnvConfig } from '../scripts/lib/env_config.mjs';
import { HisClient } from '../scripts/lib/his_client.mjs';
import { joinApiPath, MagicApiClient } from '../scripts/lib/magic_client.mjs';
import { dispatchToolCall } from '../scripts/lib/tools.mjs';

const SELFTEST_PLUGIN_NAME = 'MCP自测验证插件_勿启用';
const SELFTEST_GROUP_PATH = '/_mcp_selftest';
const SELFTEST_API_LEAF = '/l4_browser_echo';
const SELFTEST_FULL_PATH = joinApiPath(SELFTEST_GROUP_PATH, SELFTEST_API_LEAF);

async function runL4({ envAlias, evidenceDir, testPageRoute = '', systemName = '', verifyNoLeakForNormalUser = true }) {
  const envCfg = resolveEnvConfig(envAlias);
  const hisClient = new HisClient(envCfg);
  const magicClient = new MagicApiClient(envCfg);
  const tokenStore = new SecurityTokenStore();
  const deps = { envCfg, hisClient, magicClient, tokenStore };

  const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), `his-plugin-l4-${envAlias}-`));
  const report = {
    env: envAlias,
    startedAt: new Date().toISOString(),
    ok: false,
    setup: {},
    browserVerify: null,
    cleanup: { attempted: false, zeroResidualVerified: false },
  };

  let createdChaJianId = null;
  let createdMagicApiId = null;
  let createdMagicGroupId = null;
  const uploadedOssIds = new Set();

  try {
    const anchorsRes = await dispatchToolCall('his_plugin_list_anchors', { env: envAlias, onlyEnabled: true }, deps);
    const chosenAnchor =
      anchorsRes.anchors.find((a) => a.maoDianDm === '2' && !a.isKnownConflictCode) ||
      anchorsRes.anchors.find((a) => !a.isKnownConflictCode) ||
      anchorsRes.anchors[0];
    if (!chosenAnchor) throw new Error('目标环境无启用锚点');

    const sc = await dispatchToolCall(
      'his_plugin_scaffold',
      {
        archetype: 'validate',
        name: SELFTEST_PLUGIN_NAME,
        maoDianDm: chosenAnchor.maoDianDm,
        withMagicApi: true,
        magicPath: SELFTEST_FULL_PATH,
      },
      deps
    );
    const sim = await dispatchToolCall(
      'his_plugin_simulate',
      {
        code: sc.frontend.mainJs,
        chaJianPzJson: sc.frontend.chaJianPzJson,
        maoDianDm: chosenAnchor.maoDianDm,
        scenarios: ['ok', 'block', 'down', 'timeout'],
        mode: 'mock',
      },
      deps
    );
    if (!sim.ok || !sim.verification_hash) throw new Error('沙箱未签发 verification_hash');

    // Create selftest MagicAPI if configured
    let magicPathForBrowser = '';
    if (envCfg.magicBaseUrl && envCfg.magicAuth.hasCredentials) {
      const mInspect = await dispatchToolCall('his_magic_inspect_env', { env: envAlias }, deps);
      const staleApi = mInspect.apis.find((a) => joinApiPath(a.fullPath) === SELFTEST_FULL_PATH);
      if (staleApi) await magicClient.deleteResource(staleApi.id).catch(() => {});

      const mPayload = {
        name: 'l4_browser_echo',
        path: SELFTEST_API_LEAF,
        method: 'POST',
        description: 'MCP L4 浏览器自测只读回显接口',
        parameters: sc.magicApi.magicResourceMeta.parameters,
        script: sc.magicApi.magicScript,
        options: [],
      };
      const mPlan = await dispatchToolCall(
        'his_magic_deploy_incremental',
        { env: envAlias, operation: 'create', groupPath: SELFTEST_GROUP_PATH, resourcePayload: mPayload, offlineOutputDir: tmpBackupDir },
        deps
      );
      try {
        const mApplied = await dispatchToolCall(
          'his_magic_deploy_incremental',
          {
            env: envAlias,
            operation: 'create',
            groupPath: SELFTEST_GROUP_PATH,
            resourcePayload: mPayload,
            offlineOutputDir: tmpBackupDir,
            confirmToken: mPlan.confirmToken,
          },
          deps
        );
        createdMagicApiId = mApplied.id;
        createdMagicGroupId = mApplied.groupId;
        magicPathForBrowser = SELFTEST_FULL_PATH;
        report.setup.magicApi = { id: createdMagicApiId, path: SELFTEST_FULL_PATH };
      } catch (e) {
        report.setup.magicApi = { skipped: true, reason: e.message };
      }
    }

    // Deploy qiYongBz=2 test plugin
    const deployArgs = {
      env: envAlias,
      pluginName: SELFTEST_PLUGIN_NAME,
      banBen: '1.0',
      chaJianMs: 'MCP L4 真浏览器隔离自测插件（测后自动清理）',
      code: sc.frontend.mainJs,
      chaJianPzJson: sc.frontend.chaJianPzJson,
      anchors: [{ maoDianId: chosenAnchor.maoDianId, shunXuHao: 99, qiYongBz: 1 }],
      scopes: [{ fanWeiLx: 0, keShiId: '', qiYongBz: 1 }],
      qiYongBz: 2,
      verification_hash: sim.verification_hash,
    };
    const pPlan = await dispatchToolCall('his_plugin_deploy_draft', deployArgs, deps);
    const pApplied = await dispatchToolCall('his_plugin_deploy_draft', { ...deployArgs, confirmToken: pPlan.confirmToken }, deps);
    createdChaJianId = pApplied.chaJianId;
    if (pApplied.wenJianId) uploadedOssIds.add(pApplied.wenJianId);
    if (pApplied.wenJianId2) uploadedOssIds.add(pApplied.wenJianId2);
    report.setup.plugin = { chaJianId: createdChaJianId, maoDianDm: chosenAnchor.maoDianDm, xiTongId: chosenAnchor.xiTongId };

    // Run real browser verification (Context A devDebug='test' + Context B non-DBA normal account)
    const verifyRes = await dispatchToolCall(
      'his_plugin_verify_browser',
      {
        env: envAlias,
        chaJianId: createdChaJianId,
        maoDianDm: chosenAnchor.maoDianDm,
        xiTongId: chosenAnchor.xiTongId,
        testPageRoute,
        magicPath: magicPathForBrowser,
        verifyNoLeakForNormalUser,
        evidenceDir,
        systemName,
      },
      deps
    );
    report.browserVerify = verifyRes;
    report.ok = Boolean(verifyRes.ok);
  } catch (err) {
    report.error = redactSecrets(err?.message || String(err), envCfg._secrets);
    report.errorCode = err?.code || 'L4_VERIFY_FAILED';
  } finally {
    report.cleanup.attempted = true;
    const cleanupErrors = [];
    if (createdChaJianId) {
      try {
        const curPage = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId: createdChaJianId });
        const cur = (curPage?.list || []).find((p) => String(p.chaJianId) === String(createdChaJianId));
        if (cur) {
          await hisClient.saveChaJianList([
            {
              ...cur,
              dtoState: 2,
              maoDianCjDzList: (cur.maoDianCjDzList || []).map((d) => ({ ...d, dtoState: 2 })),
              chaJianSyFwList: (cur.chaJianSyFwList || []).map((s) => ({ ...s, dtoState: 2 })),
            },
          ]);
        }
      } catch (e) {
        cleanupErrors.push(`deletePlugin: ${e.message}`);
      }
    }
    for (const oid of uploadedOssIds) {
      await hisClient.deleteOssObject(oid).catch(() => {});
    }
    if (createdMagicApiId) {
      await magicClient.deleteResource(createdMagicApiId).catch((e) => cleanupErrors.push(`deleteMagicApi: ${e.message}`));
    }
    if (createdMagicGroupId) {
      try {
        const postTree = await magicClient.getResourceTree();
        if (!postTree.apis.some((a) => String(a.groupId) === String(createdMagicGroupId))) {
          await magicClient.deleteResource(createdMagicGroupId).catch(() => {});
        }
      } catch {}
    }

    let residualPlugins = [];
    let residualApis = [];
    try {
      const pCheck = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 50, queryString: SELFTEST_PLUGIN_NAME });
      residualPlugins = (pCheck?.list || []).filter((p) => p.chaJianMc === SELFTEST_PLUGIN_NAME);
    } catch (e) {
      cleanupErrors.push(`verifyPluginCleanup: ${e.message}`);
    }
    if (envCfg.magicBaseUrl && envCfg.magicAuth.hasCredentials) {
      try {
        const tCheck = await magicClient.getResourceTree();
        residualApis = tCheck.apis.filter((a) => joinApiPath(a.fullPath) === SELFTEST_FULL_PATH);
      } catch (e) {
        cleanupErrors.push(`verifyMagicCleanup: ${e.message}`);
      }
    }
    report.cleanup.residualPluginCount = residualPlugins.length;
    report.cleanup.residualMagicApiCount = residualApis.length;
    report.cleanup.errors = cleanupErrors;
    report.cleanup.zeroResidualVerified = residualPlugins.length === 0 && residualApis.length === 0 && cleanupErrors.length === 0;

    fs.rmSync(tmpBackupDir, { recursive: true, force: true });
    report.finishedAt = new Date().toISOString();

    const safeReport = redactSecrets(report, envCfg._secrets);
    if (evidenceDir) {
      fs.mkdirSync(path.resolve(evidenceDir), { recursive: true });
      fs.writeFileSync(
        path.join(path.resolve(evidenceDir), `l4_${envAlias}_report.json`),
        JSON.stringify(safeReport, null, 2) + '\n',
        'utf8'
      );
    }
    process.stdout.write(JSON.stringify(safeReport, null, 2) + '\n');
  }

  if (!report.ok || !report.cleanup.zeroResidualVerified) {
    process.exitCode = 1;
  }
}

const { values } = parseArgs({
  options: {
    env: { type: 'string', default: '152' },
    'evidence-dir': { type: 'string', default: '' },
    route: { type: 'string', default: '' },
    system: { type: 'string', default: '' },
    'devdebug-only': { type: 'boolean', default: false },
  },
});

runL4({
  envAlias: values.env,
  evidenceDir: values['evidence-dir'],
  testPageRoute: values.route,
  systemName: values.system,
  verifyNoLeakForNormalUser: !values['devdebug-only'],
}).catch((err) => {
  process.stderr.write(`${err?.message || String(err)}\n`);
  process.exitCode = 1;
});
