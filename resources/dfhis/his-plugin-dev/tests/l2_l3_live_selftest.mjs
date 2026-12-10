#!/usr/bin/env node
/**
 * L2 (152) / L3 (199) Live Environment Full-Lifecycle Self-Test Runner.
 *
 * - Reads all URLs and credentials strictly from process environment variables (ZERO hardcoded secrets/IPs).
 * - Operates EXCLUSIVELY on `/_mcp_selftest/*` (MagicAPI) and `MCP自测验证插件_勿启用` (HIS qiYongBz=2).
 * - Always cleans up in `finally` and performs post-cleanup readback to prove zero residual dirty data.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { SecurityTokenStore } from '../scripts/lib/confirm_tokens.mjs';
import { redactSecrets, resolveEnvConfig, sha256Hex } from '../scripts/lib/env_config.mjs';
import { HisClient } from '../scripts/lib/his_client.mjs';
import { joinApiPath, MagicApiClient } from '../scripts/lib/magic_client.mjs';
import { dispatchToolCall } from '../scripts/lib/tools.mjs';
import { parseZipBuffer } from '../scripts/lib/zip_builder.mjs';

const SELFTEST_PLUGIN_NAME = 'MCP自测验证插件_勿启用';
const SELFTEST_GROUP_PATH = '/_mcp_selftest';
const SELFTEST_API_LEAF = '/plugin_verify_echo';
const SELFTEST_FULL_PATH = joinApiPath(SELFTEST_GROUP_PATH, SELFTEST_API_LEAF);

async function runLiveSuite({ envAlias, evidencePath }) {
  const envCfg = resolveEnvConfig(envAlias);
  const hisClient = new HisClient(envCfg);
  const magicClient = new MagicApiClient(envCfg);
  const tokenStore = new SecurityTokenStore();
  const deps = { envCfg, hisClient, magicClient, tokenStore };

  const tmpBackupDir = fs.mkdtempSync(path.join(os.tmpdir(), `his-plugin-live-${envAlias}-`));
  const report = {
    env: envAlias,
    startedAt: new Date().toISOString(),
    ok: false,
    steps: {},
    cleanup: { attempted: false, zeroResidualVerified: false },
  };

  let createdChaJianId = null;
  let createdMagicApiId = null;
  let createdMagicGroupId = null;
  const uploadedOssIds = new Set();

  try {
    // 1. Pre-check & Full Environment Diagnosis (read-only)
    const diag = await dispatchToolCall('his_plugin_diagnose_env', { env: envAlias }, deps);
    report.steps.diagnoseEnv = diag;
    if (!diag.checks?.his_gateway?.ok) {
      throw new Error(`HIS 网关诊断失败: ${diag.checks?.his_gateway?.reason || 'unknown'}`);
    }

    // 2. List anchors & existing plugins (read-only)
    const anchorsRes = await dispatchToolCall('his_plugin_list_anchors', { env: envAlias, onlyEnabled: true }, deps);
    const pluginsRes = await dispatchToolCall('his_plugin_list', { env: envAlias }, deps);
    report.steps.listAnchors = {
      ok: anchorsRes.ok,
      totalInHospital: anchorsRes.totalInHospital,
      enabledReturned: anchorsRes.totalReturned,
      conflictAnchorsCount: anchorsRes.conflictAnchorsCount,
      sampleAnchors: anchorsRes.anchors.slice(0, 5),
    };
    report.steps.listPlugins = {
      ok: pluginsRes.ok,
      total: pluginsRes.total,
      statusBreakdown: {
        enabled: pluginsRes.plugins.filter((p) => Number(p.qiYongBz) === 1).length,
        testing: pluginsRes.plugins.filter((p) => Number(p.qiYongBz) === 2).length,
        disabled: pluginsRes.plugins.filter((p) => Number(p.qiYongBz) === 0).length,
      },
    };

    // Clean any stale previous selftest plugin if leftover from an interrupted run
    const stalePlugin = pluginsRes.plugins.find((p) => p.chaJianMc === SELFTEST_PLUGIN_NAME);
    if (stalePlugin) {
      createdChaJianId = stalePlugin.chaJianId;
    }

    // Pick a real enabled anchor (prefer non-conflict code '2' or first enabled anchor)
    const chosenAnchor =
      anchorsRes.anchors.find((a) => a.maoDianDm === '2' && !a.isKnownConflictCode) ||
      anchorsRes.anchors.find((a) => !a.isKnownConflictCode) ||
      anchorsRes.anchors[0];
    if (!chosenAnchor) {
      throw new Error('目标医院未查到任何启用锚点，无法继续实测');
    }
    report.steps.chosenAnchor = {
      maoDianId: chosenAnchor.maoDianId,
      maoDianDm: chosenAnchor.maoDianDm,
      maoDianMc: chosenAnchor.maoDianMc,
      xiTongId: chosenAnchor.xiTongId,
    };

    // 3. Inspect MagicAPI :9059 (login + Magic-Token capability + resource tree)
    let magicAvailable = false;
    if (envCfg.magicBaseUrl && envCfg.magicAuth.hasCredentials) {
      const magicInspect = await dispatchToolCall('his_magic_inspect_env', { env: envAlias }, deps);
      report.steps.magicInspect = {
        ok: magicInspect.ok,
        login: magicInspect.login,
        summary: magicInspect.summary,
        datasources: magicInspect.datasources,
      };
      magicAvailable = true;

      // Remove stale selftest API if left behind
      const staleApi = magicInspect.apis.find((a) => joinApiPath(a.fullPath) === SELFTEST_FULL_PATH);
      if (staleApi) {
        await magicClient.deleteResource(staleApi.id).catch(() => {});
      }
    } else {
      report.steps.magicInspect = { skipped: true, reason: '未配置 MAGIC_BASE_URL 或 MAGIC 凭据' };
    }

    // 4. Scaffold + Static Lint + Mock Sandbox (issues HMAC verification_hash)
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
    const lint = await dispatchToolCall(
      'his_plugin_static_lint',
      {
        code: sc.frontend.mainJs,
        chaJianPzJson: sc.frontend.chaJianPzJson,
        magicScript: sc.magicApi.magicScript,
        magicResourceMeta: sc.magicApi.magicResourceMeta,
      },
      deps
    );
    report.steps.staticLint = lint;
    if (!lint.ok) throw new Error(`静态门禁未通过: ${JSON.stringify(lint.errors)}`);

    const simMock = await dispatchToolCall(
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
    report.steps.simulateMock = {
      ok: simMock.ok,
      dfAppPluginMemberCount: simMock.dfAppPluginMemberCount,
      scenarios: simMock.scenarios.map((s) => ({
        scenario: s.scenario,
        ok: s.ok,
        hostAction: s.hostAction,
        timedOut: s.timedOut,
        latencyMs: s.latencyMs,
      })),
      hasVerificationHash: Boolean(simMock.verification_hash),
    };
    if (!simMock.ok || !simMock.verification_hash) {
      throw new Error('Mock 沙箱未通过或未签发 verification_hash');
    }

    // 5. MagicAPI Incremental Create + Update + Native Export ZIP Probe + Smoke Test
    if (magicAvailable) {
      const createPayload = {
        name: 'plugin_verify_echo',
        path: SELFTEST_API_LEAF,
        method: 'POST',
        description: 'MCP 自测只读回显接口（测试后自动清理）',
        parameters: sc.magicApi.magicResourceMeta.parameters,
        script: sc.magicApi.magicScript,
        options: [],
      };
      const mCreatePlan = await dispatchToolCall(
        'his_magic_deploy_incremental',
        {
          env: envAlias,
          operation: 'create',
          groupPath: SELFTEST_GROUP_PATH,
          resourcePayload: createPayload,
          offlineOutputDir: tmpBackupDir,
        },
        deps
      );
      try {
        const mCreateApplied = await dispatchToolCall(
          'his_magic_deploy_incremental',
          {
            env: envAlias,
            operation: 'create',
            groupPath: SELFTEST_GROUP_PATH,
            resourcePayload: createPayload,
            offlineOutputDir: tmpBackupDir,
            confirmToken: mCreatePlan.confirmToken,
          },
          deps
        );
        createdMagicApiId = mCreateApplied.id;
        createdMagicGroupId = mCreateApplied.groupId;
        report.steps.magicCreate = mCreateApplied;

        // Probe native export ZIP format on the real MagicAPI server (read-only!)
        try {
          const expRes = await magicClient.probeNativeExportZip([
            { type: 'api', id: createdMagicApiId },
          ]);
          let expEntries = [];
          if (expRes.ok && expRes.buffer) {
            expEntries = parseZipBuffer(expRes.buffer).map((e) => ({ name: e.name, size: e.size }));
          }
          report.steps.magicNativeExportProbe = {
            ok: expRes.ok,
            httpStatus: expRes.httpStatus,
            contentType: expRes.contentType,
            sizeBytes: expRes.sizeBytes,
            entries: expEntries,
          };
        } catch (expErr) {
          report.steps.magicNativeExportProbe = { ok: false, error: expErr.message };
        }

        // Incremental Update + Readback verification
        const updatedScript = sc.magicApi.magicScript.replace('msg: "ok"', 'msg: "ok_v2_verified"');
        const updatePayload = {
          id: createdMagicApiId,
          name: 'plugin_verify_echo',
          path: SELFTEST_API_LEAF,
          method: 'POST',
          description: 'MCP 自测只读回显接口 v2',
          parameters: sc.magicApi.magicResourceMeta.parameters,
          script: updatedScript,
          options: [],
        };
        const mUpdatePlan = await dispatchToolCall(
          'his_magic_deploy_incremental',
          {
            env: envAlias,
            operation: 'update',
            groupPath: SELFTEST_GROUP_PATH,
            expectedBaselineSha256: mCreateApplied.afterResourceSha256,
            resourcePayload: updatePayload,
            offlineOutputDir: tmpBackupDir,
          },
          deps
        );
        const mUpdateApplied = await dispatchToolCall(
          'his_magic_deploy_incremental',
          {
            env: envAlias,
            operation: 'update',
            groupPath: SELFTEST_GROUP_PATH,
            expectedBaselineSha256: mCreateApplied.afterResourceSha256,
            resourcePayload: updatePayload,
            offlineOutputDir: tmpBackupDir,
            confirmToken: mUpdatePlan.confirmToken,
          },
          deps
        );
        report.steps.magicUpdate = mUpdateApplied;

        // Safe smoke test
        const smokeRes = await dispatchToolCall(
          'his_magic_smoke_test',
          {
            env: envAlias,
            path: SELFTEST_FULL_PATH,
            method: 'POST',
            sampleInputs: [{ maoDianDm: chosenAnchor.maoDianDm, visitId: 'SIM_L2_001', patientId: 'SIM_PAT_001' }],
          },
          deps
        );
        report.steps.magicSmokeTest = smokeRes;
      } catch (magicErr) {
        if (magicErr?.code === 'MAGIC_SAVE_NO_EFFECT_FAKE_SUCCESS') {
          report.steps.magicFakeSuccessDetected = {
            detected: true,
            code: magicErr.code,
            message: magicErr.message,
            hasMagicToken: report.steps.magicInspect?.login?.hasMagicToken ?? null,
          };
        } else {
          throw magicErr;
        }
      }
    }

    // 6. Deploy isolated frontend draft plugin (qiYongBz=2) v1 -> 4-step zero-dirty-row + readback
    const deployV1Args = {
      env: envAlias,
      ...(createdChaJianId ? { chaJianId: createdChaJianId } : {}),
      pluginName: SELFTEST_PLUGIN_NAME,
      banBen: '1.0',
      chaJianMs: 'MCP L2/L3 自动化隔离验证插件（严禁启用，测后自动清理）',
      code: sc.frontend.mainJs,
      chaJianPzJson: sc.frontend.chaJianPzJson,
      anchors: [{ maoDianId: chosenAnchor.maoDianId, shunXuHao: 99, qiYongBz: 1 }],
      scopes: [{ fanWeiLx: 0, keShiId: '', qiYongBz: 1 }],
      qiYongBz: 2,
      verification_hash: simMock.verification_hash,
    };
    const p1Plan = await dispatchToolCall('his_plugin_deploy_draft', deployV1Args, deps);
    const p1Applied = await dispatchToolCall(
      'his_plugin_deploy_draft',
      { ...deployV1Args, confirmToken: p1Plan.confirmToken },
      deps
    );
    createdChaJianId = p1Applied.chaJianId;
    if (p1Applied.wenJianId) uploadedOssIds.add(p1Applied.wenJianId);
    if (p1Applied.wenJianId2) uploadedOssIds.add(p1Applied.wenJianId2);
    report.steps.pluginDeployV1Plan = {
      phase: p1Plan.phase,
      qiYongBz: p1Plan.qiYongBz,
      visibilityNotice: p1Plan.visibilityNotice,
      scopeCount: p1Plan.scopeCount,
    };
    report.steps.pluginDeployV1 = p1Applied;

    // 7. Pure read-only detail check (/gy-jichufw) & consistency verification
    const detailV1 = await dispatchToolCall(
      'his_plugin_get_detail',
      { env: envAlias, chaJianId: createdChaJianId, includeSource: false },
      deps
    );
    report.steps.pluginDetailV1 = {
      ok: detailV1.ok,
      readOnlyEndpoint: detailV1.readOnlyEndpoint,
      qiYongBz: detailV1.plugin.qiYongBz,
      faBuBb: detailV1.plugin.faBuBb,
      consistency: detailV1.consistency,
      historyCount: detailV1.historyCount,
      backupCount: detailV1.backupCount,
    };

    // 8. Sandbox live_magic_readonly penetration call against live :9059 selftest API
    if (createdMagicApiId) {
      const simLive = await dispatchToolCall(
        'his_plugin_simulate',
        {
          code: sc.frontend.mainJs,
          chaJianPzJson: sc.frontend.chaJianPzJson,
          maoDianDm: chosenAnchor.maoDianDm,
          scenarios: ['ok'],
          mode: 'live_magic_readonly',
          env: envAlias,
        },
        deps
      );
      report.steps.simulateLiveMagic = {
        ok: simLive.ok && !simLive.scenarios[0]?.result?.result?.degraded,
        liveCalls: simLive.scenarios[0]?.trace?.liveCalls || [],
        result: simLive.scenarios[0]?.result || null,
      };
      if (!report.steps.simulateLiveMagic.ok) {
        throw new Error(`live_magic_readonly 穿透调用失败或降级: ${JSON.stringify(simLive.scenarios[0])}`);
      }
    }

    // 9. Update plugin to v2 so HIS creates gy_chajian_backup of v1, then test disable + rollback!
    const v2Code = sc.frontend.mainJs + '\n// MCP_SELFTEST_REVISION_V2\n';
    const simV2 = await dispatchToolCall(
      'his_plugin_simulate',
      {
        code: v2Code,
        chaJianPzJson: sc.frontend.chaJianPzJson,
        maoDianDm: chosenAnchor.maoDianDm,
        scenarios: ['ok', 'block', 'down', 'timeout'],
        mode: 'mock',
      },
      deps
    );
    const deployV2Args = {
      ...deployV1Args,
      chaJianId: createdChaJianId,
      code: v2Code,
      verification_hash: simV2.verification_hash,
    };
    const p2Plan = await dispatchToolCall('his_plugin_deploy_draft', deployV2Args, deps);
    const p2Applied = await dispatchToolCall(
      'his_plugin_deploy_draft',
      { ...deployV2Args, confirmToken: p2Plan.confirmToken },
      deps
    );
    if (p2Applied.wenJianId) uploadedOssIds.add(p2Applied.wenJianId);
    if (p2Applied.wenJianId2) uploadedOssIds.add(p2Applied.wenJianId2);
    report.steps.pluginDeployV2Plan = {
      phase: p2Plan.phase,
      qiYongBz: p2Plan.qiYongBz,
      visibilityNotice: p2Plan.visibilityNotice,
      scopeCount: p2Plan.scopeCount,
    };
    report.steps.pluginDeployV2 = p2Applied;

    // 10. Atomic Disable & verify gy_chajianjl refreshed
    const disPlan = await dispatchToolCall(
      'his_plugin_disable_or_rollback',
      { env: envAlias, target: 'frontend_plugin', action: 'disable', id: createdChaJianId },
      deps
    );
    const disApplied = await dispatchToolCall(
      'his_plugin_disable_or_rollback',
      { env: envAlias, target: 'frontend_plugin', action: 'disable', id: createdChaJianId, confirmToken: disPlan.confirmToken },
      deps
    );
    report.steps.pluginDisable = disApplied;
    if (!disApplied.ok) throw new Error('停用校验未通过');

    // 11. Atomic 3-Way Rollback to v1 backup & verify DB + OSS wenJianId/wenJianId2 hashes restored
    const detailBeforeRb = await dispatchToolCall(
      'his_plugin_get_detail',
      { env: envAlias, chaJianId: createdChaJianId, includeSource: false },
      deps
    );
    const v2ScopesReadback = detailBeforeRb.plugin?.chaJianSyFwList || [];
    report.steps.pluginV2ScopeReadback = {
      count: v2ScopesReadback.length,
      scopes: v2ScopesReadback.map((s) => ({
        chaJianFwId: s.chaJianFwId,
        fanWeiLx: s.fanWeiLx,
        yuanQuId: s.yuanQuId || '',
        keShiId: s.keShiId || '',
        qiYongBz: s.qiYongBz,
      })),
    };
    if (v2ScopesReadback.length !== 1) {
      throw new Error(`v2 更新后 chaJianSyFwList 预期 1 行无重复，实际 ${v2ScopesReadback.length} 行`);
    }
    const v1Sha = sha256Hex(sc.frontend.mainJs);
    const matchingBackup = (detailBeforeRb.backups || []).find((b) => b.sourceSha256 === v1Sha) || detailBeforeRb.backups?.[0];
    if (!matchingBackup) {
      throw new Error('更新 v2 后未查到 v1 备份记录，无法验证回滚');
    }
    const rbPlan = await dispatchToolCall(
      'his_plugin_disable_or_rollback',
      { env: envAlias, target: 'frontend_plugin', action: 'rollback', id: createdChaJianId, backupRef: matchingBackup.beiFenId },
      deps
    );
    const rbApplied = await dispatchToolCall(
      'his_plugin_disable_or_rollback',
      {
        env: envAlias,
        target: 'frontend_plugin',
        action: 'rollback',
        id: createdChaJianId,
        backupRef: matchingBackup.beiFenId,
        confirmToken: rbPlan.confirmToken,
      },
      deps
    );
    if (rbApplied.wenJianId) uploadedOssIds.add(rbApplied.wenJianId);
    if (rbApplied.wenJianId2) uploadedOssIds.add(rbApplied.wenJianId2);
    report.steps.pluginRollback = rbApplied;
    if (!rbApplied.ok) throw new Error('三端回滚校验未通过');

    report.ok = true;
  } catch (err) {
    report.error = redactSecrets(err?.message || String(err), envCfg._secrets);
    report.errorCode = err?.code || 'LIVE_TEST_FAILED';
  } finally {
    report.cleanup.attempted = true;
    const cleanupErrors = [];

    // 1) Delete test plugin from HIS (with dtoState=2 on main + mappings + scopes) & OSS objects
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

    // 2) Delete selftest MagicAPI resource & empty selftest group
    if (createdMagicApiId) {
      try {
        await magicClient.deleteResource(createdMagicApiId);
      } catch (e) {
        cleanupErrors.push(`deleteMagicApi: ${e.message}`);
      }
    }
    if (createdMagicGroupId) {
      try {
        const postTree = await magicClient.getResourceTree();
        const remainingInGroup = postTree.apis.filter((a) => String(a.groupId) === String(createdMagicGroupId));
        if (remainingInGroup.length === 0) {
          await magicClient.deleteResource(createdMagicGroupId).catch(() => {});
        }
      } catch {
        // ignore if group already deleted
      }
    }

    // 3) Mandatory post-cleanup readback to prove ZERO dirty residual data
    let residualPlugins = [];
    let residualApis = [];
    try {
      const checkPlugins = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 50, queryString: SELFTEST_PLUGIN_NAME });
      residualPlugins = (checkPlugins?.list || []).filter((p) => p.chaJianMc === SELFTEST_PLUGIN_NAME);
    } catch (e) {
      cleanupErrors.push(`verifyPluginCleanup: ${e.message}`);
    }
    if (envCfg.magicBaseUrl && envCfg.magicAuth.hasCredentials) {
      try {
        const checkTree = await magicClient.getResourceTree();
        residualApis = checkTree.apis.filter((a) => joinApiPath(a.fullPath) === SELFTEST_FULL_PATH);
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
    if (evidencePath) {
      fs.mkdirSync(path.dirname(path.resolve(evidencePath)), { recursive: true });
      fs.writeFileSync(path.resolve(evidencePath), JSON.stringify(safeReport, null, 2) + '\n', 'utf8');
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
    evidence: { type: 'string', default: '' },
  },
});

runLiveSuite({ envAlias: values.env, evidencePath: values.evidence }).catch((err) => {
  process.stderr.write(`${err?.message || String(err)}\n`);
  process.exitCode = 1;
});
