import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { assertNonDbaUserForNoLeakCheck } from '../scripts/lib/browser_verify.mjs';
import { SecurityTokenStore } from '../scripts/lib/confirm_tokens.mjs';
import { redactSecrets, resolveEnvConfig, sha256Hex } from '../scripts/lib/env_config.mjs';
import { comparePluginSourceConsistency, conCatjs, HisClient } from '../scripts/lib/his_client.mjs';
import {
  buildMagicOfflineIncrementalZip,
  decodeMagicResource,
  detectDangerousMagicWrite,
  encodeMagicResource,
  fingerprintMagicResource,
  isIsolatedSelfTestPath,
  MagicApiClient,
  MagicApiError,
  normalizeMagicScriptLines,
  parseAndValidateSafeMagicPath,
  validateMagicParameters,
} from '../scripts/lib/magic_client.mjs';
import { runPluginSimulation } from '../scripts/lib/sandbox_vm.mjs';
import { DFAPP_PLUGIN_44_MEMBERS, scaffoldPlugin } from '../scripts/lib/scaffold.mjs';
import { runStaticLint } from '../scripts/lib/static_lint.mjs';
import { dispatchToolCall, TOOL_DEFINITIONS } from '../scripts/lib/tools.mjs';
import { buildZipBuffer, parseZipBuffer, validateZipEntryPath } from '../scripts/lib/zip_builder.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MCP_SERVER_PATH = path.resolve(__dirname, '..', 'scripts', 'mcp_server.mjs');

function makeTestEnvCfg(overrides = {}) {
  return resolveEnvConfig(
    {
      alias: 'unit_test',
      gatewayUrl: 'http://127.0.0.1:19000',
      portalUrl: 'http://127.0.0.1:18015',
      magicBaseUrl: 'http://127.0.0.1:19059/magic/web',
      yuanQuId: '1',
      yingYongId: '040101',
      xiTongId: '04',
      ...overrides,
    },
    {
      env: {
        HIS_UNIT_TEST_USERNAME: 'tester',
        HIS_UNIT_TEST_PASSWORD: 'fake-unit-password',
        MAGIC_UNIT_TEST_USERNAME: 'magic_user',
        MAGIC_UNIT_TEST_PASSWORD: 'fake-magic-password',
      },
    }
  );
}

test('01. MCP stdio JSON-RPC handshake exposes exact 15 tools and local diagnose green', () => {
  const reqs = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'l1-test', version: '1.0' } },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'his_plugin_diagnose_env', arguments: {} } },
  ];
  const proc = spawnSync(process.execPath, [MCP_SERVER_PATH], {
    input: reqs.map((r) => JSON.stringify(r)).join('\n') + '\n',
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(proc.status, 0, proc.stderr);
  const lines = proc.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].result.protocolVersion, '2024-11-05');
  assert.equal(lines[0].result.serverInfo.name, 'his-plugin-dev');
  assert.equal(lines[0].result.serverInfo.version, '1.1.0');
  assert.equal(lines[1].result.tools.length, 15);
  assert.equal(TOOL_DEFINITIONS.length, 15);

  const expectedToolNames = [
    'his_plugin_load_env_doc',
    'his_plugin_list_anchors',
    'his_plugin_list',
    'his_plugin_get_detail',
    'his_magic_inspect_env',
    'his_plugin_get_contract',
    'his_plugin_scaffold',
    'his_plugin_static_lint',
    'his_plugin_simulate',
    'his_magic_smoke_test',
    'his_magic_deploy_incremental',
    'his_plugin_deploy_draft',
    'his_plugin_disable_or_rollback',
    'his_plugin_diagnose_env',
    'his_plugin_verify_browser',
  ];
  assert.deepEqual(lines[1].result.tools.map((t) => t.name), expectedToolNames);

  const diag = JSON.parse(lines[2].result.content[0].text);
  assert.equal(diag.ok, true);
  assert.equal(diag.sandbox_ready, true);
  assert.equal(diag.toolCount, 15);
  assert.equal(diag.dfAppPluginMemberCount, 44);
  assert.deepEqual(diag.loadedSessionAliases, []);
});

test('02. MCP stdio also supports LSP Content-Length framing', () => {
  const msg = JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
  const frame = `Content-Length: ${Buffer.byteLength(msg, 'utf8')}\r\n\r\n${msg}`;
  const proc = spawnSync(process.execPath, [MCP_SERVER_PATH], {
    input: frame,
    encoding: 'utf8',
    timeout: 10000,
  });
  assert.equal(proc.status, 0, proc.stderr);
  assert.match(proc.stdout, /^Content-Length:\s*\d+\r\n\r\n/);
  const bodyStr = proc.stdout.split('\r\n\r\n')[1];
  const parsed = JSON.parse(bodyStr);
  assert.equal(parsed.id, 10);
  assert.equal(parsed.result.tools.length, 15);
});

test('03. Constraint 1: forbids /winbff-jichufw read side effect & distinguishes lazy_backfilled_with_wrapper vs split_brain', async () => {
  const envCfg = makeTestEnvCfg();
  const client = new HisClient(envCfg, {
    fetcher: async () => {
      throw new Error('should not hit network');
    },
  });
  await assert.rejects(
    () => client.requestJson('/winbff-jichufw/sanFangCj/getChaJianFile', { query: { chaJianId: '1' } }),
    (err) => err.code === 'FORBIDDEN_WINBFF_READ_SIDE_EFFECT'
  );

  const raw = 'async function performAction(p) { return { result: {}, errorMsg: "", status: "success" }; }';
  const wrapped = conCatjs(raw);

  // 1) Normal consistent
  const c1 = comparePluginSourceConsistency({ dbContent: raw, ossWenJian1: raw, ossWenJian2: wrapped });
  assert.equal(c1.splitBrainStatus, 'consistent');
  assert.equal(c1.isConsistent, true);

  // 2) Historical winbff lazy backfill (DB has standard conCatjs tail)
  const c2 = comparePluginSourceConsistency({ dbContent: wrapped, ossWenJian1: raw, ossWenJian2: wrapped });
  assert.equal(c2.splitBrainStatus, 'lazy_backfilled_with_wrapper');
  assert.equal(c2.dbLazyBackfilledWithWrapper, true);
  assert.equal(c2.isConsistent, true);

  // 3) True split-brain: OSS wenJianId2 does not match conCatjs(raw)
  const c3 = comparePluginSourceConsistency({ dbContent: raw, ossWenJian1: raw, ossWenJian2: conCatjs(raw + '\n// drift') });
  assert.equal(c3.splitBrainStatus, 'split_brain');
  assert.equal(c3.isConsistent, false);
});

test('04. Constraint 4: 44 DfApp.plugin members, VM isolation, sync CPU timeout, pluginConfig trap, fuJiaScripts on parent', async () => {
  assert.equal(DFAPP_PLUGIN_44_MEMBERS.length, 44);
  const tokenStore = new SecurityTokenStore();

  // 1) Verify all 44 members + utility functions + fuJiaScripts mounted on parent
  const probeCode = `
    async function performAction(inputParams) {
      const p = DfApp.plugin;
      const keys = Object.keys(p);
      const cfg = JSON.parse(p.pluginConfig.chaJianPz);
      const md5 = p.md5Encryption('hello');
      const xml = p.jsonToXml({ a: '1' }, 'root');
      const parsedXml = p.xmlToJson(xml);
      const lab = p.parseXMLExamAndLab('<root><exammaster><item id="1"/></exammaster><exam_subitem></exam_subitem><labmaster></labmaster><lab_subitem></lab_subitem></root>');
      const cjs = p.CryptoJS.SHA256('abc').toString();
      const tdes = p.TripledesCode('test123');
      const fileMd5 = await p.computeFileMD5('abc');
      const hasProcess = typeof process !== 'undefined';
      const hasRequire = typeof require !== 'undefined';
      const fujiaVal = parent && parent.TEST_FUJIA_SDK ? parent.TEST_FUJIA_SDK.version : null;
      return {
        result: {
          memberCount: keys.length,
          timeout: cfg.timeout,
          md5Len: md5.length,
          xml,
          parsedXml,
          examCount: lab.exammaster.length,
          cjsLen: cjs.length,
          tdesLen: tdes.length,
          fileMd5Len: fileMd5.length,
          hasProcess,
          hasRequire,
          fujiaVal
        },
        errorMsg: '',
        status: 'success'
      };
    }
  `;
  const pzJson = JSON.stringify({ timeout: '20000', interruptType: '1', failOpen: true });
  const sim = await runPluginSimulation(
    {
      code: probeCode,
      chaJianPzJson: pzJson,
      scenarios: ['ok', 'down', 'timeout'],
      fuJiaScripts: ['window.TEST_FUJIA_SDK = { version: "2.1" };'],
    },
    tokenStore
  );
  assert.equal(sim.ok, true, JSON.stringify(sim, null, 2));
  assert.ok(sim.verification_hash && sim.verification_hash.startsWith('vh1.'));
  const okRes = sim.scenarios[0].result.result;
  assert.equal(okRes.memberCount, 44);
  assert.equal(okRes.hasProcess, false);
  assert.equal(okRes.hasRequire, false);
  assert.equal(okRes.fujiaVal, '2.1');
  assert.equal(okRes.md5Len, 32);
  assert.equal(okRes.cjsLen, 64);
  assert.equal(okRes.examCount, 1);
  assert.equal(okRes.fileMd5Len, 32);

  // 2) Escape via Function constructor must be blocked (codeGeneration.strings = false)
  const escapeCode = `
    async function performAction() {
      const fn = (() => {}).constructor('return process');
      return { result: { p: !!fn() }, errorMsg: '', status: 'success' };
    }
  `;
  const escSim = await runPluginSimulation({ code: escapeCode, chaJianPzJson: pzJson, scenarios: ['ok'] }, tokenStore);
  assert.equal(escSim.ok, false);
  assert.equal(escSim.verification_hash, null);

  // 3) Infinite loop must be aborted by node:vm sync timeout
  const loopCode = `
    async function performAction() {
      while (true) {}
      return { result: {}, errorMsg: '', status: 'success' };
    }
  `;
  const loopSim = await runPluginSimulation(
    { code: loopCode, chaJianPzJson: pzJson, scenarios: ['ok'], vmSyncTimeoutMs: 120 },
    tokenStore
  );
  assert.equal(loopSim.ok, false);
  assert.match(loopSim.scenarios[0].failures.join(' '), /timed out/i);

  // 4) Direct pluginConfig.apiPath read without JSON.parse(chaJianPz) triggers Proxy trap failure
  const trapCode = `
    const conFig = DfApp.plugin.pluginConfig;
    async function performAction() {
      const url = conFig.apiPath;
      return { result: { url }, errorMsg: '', status: 'success' };
    }
  `;
  const trapPz = JSON.stringify({ timeout: '20000', interruptType: '1', failOpen: true, apiPath: '/_mcp_selftest/x' });
  const trapSim = await runPluginSimulation({ code: trapCode, chaJianPzJson: trapPz, scenarios: ['ok'] }, tokenStore);
  assert.equal(trapSim.ok, false);
  assert.match(trapSim.scenarios[0].failures.join(' '), /pluginConfig\.apiPath/);
});

test('05. Static lint catches all 7 frontend pitfalls, MagicScript write SQL/parameters, and cross-end mismatches', () => {
  // 1) Syntax error
  assert.equal(runStaticLint({ code: 'function broken( {', chaJianPzJson: '{"timeout":"20000"}' }).ok, false);

  // 2) ESM import/export
  const esm = runStaticLint({
    code: 'import x from "y"; async function performAction() { return { result: {}, errorMsg: "", status: "success" }; }',
    chaJianPzJson: '{"timeout":"20000"}',
  });
  assert.equal(esm.ok, false);
  assert.ok(esm.errors.some((e) => e.code === 'FRONTEND_FORBIDDEN_ESM'));

  // 3) Double-run trailing IIFE
  const iife = runStaticLint({
    code: 'async function performAction() { return { result: {}, errorMsg: "", status: "success" }; }\n(function(){ const inputParams = JSON.parse(DfApp.plugin.inputParams); DfApp.plugin.performAction(performAction(inputParams)); })()',
    chaJianPzJson: '{"timeout":"20000"}',
  });
  assert.equal(iife.ok, false);
  assert.ok(iife.errors.some((e) => e.code === 'FRONTEND_DOUBLE_RUN_IIFE'));

  // 4) returnMsg typo
  const typo = runStaticLint({
    code: 'async function performAction() { return { result: {}, returnMsg: "oops", status: "error" }; }',
    chaJianPzJson: '{"timeout":"20000"}',
  });
  assert.equal(typo.ok, false);
  assert.ok(typo.errors.some((e) => e.code === 'FRONTEND_RETURN_MSG_TYPO'));

  // 5) Direct conFig.customKey read warning
  const cfgWarn = runStaticLint({
    code: 'const conFig = DfApp.plugin.pluginConfig; async function performAction() { const a = conFig.myUrl; return { result: { a }, errorMsg: "", status: "success" }; }',
    chaJianPzJson: '{"timeout":"20000","interruptType":"1","failOpen":true,"myUrl":"/x"}',
  });
  assert.ok(cfgWarn.warnings.some((w) => w.code === 'FRONTEND_DIRECT_CONFIG_READ_TRAP'));

  // 6) Empty or non-object chaJianPzJson rejected
  assert.equal(runStaticLint({ code: 'async function performAction(){ return {result:{},errorMsg:"",status:"success"}; }', chaJianPzJson: '{}' }).ok, false);
  assert.equal(runStaticLint({ code: 'async function performAction(){ return {result:{},errorMsg:"",status:"success"}; }', chaJianPzJson: '[]' }).ok, false);
  assert.equal(runStaticLint({ code: 'async function performAction(){ return {result:{},errorMsg:"",status:"success"}; }', chaJianPzJson: '' }).ok, false);

  // 7) MagicScript empty parameters + dangerous SQL write + cross-end path mismatch
  const crossBad = runStaticLint({
    code: `
      async function performAction() {
        await DfApp.plugin.request({ url: '/_mcp_selftest/wrong', method: 'GET', data: { a: 1 } });
        return { result: {}, errorMsg: '', status: 'success' };
      }
    `,
    chaJianPzJson: '{"timeout":"20000","interruptType":"1","failOpen":true}',
    magicScript: 'db.update("UPDATE gy_shoufei SET x=1"); return { returnCode: 1, returnData: {} };',
    magicResourceMeta: { groupPath: '/_mcp_selftest', path: '/right', method: 'POST', parameters: [] },
  });
  assert.equal(crossBad.ok, false);
  assert.ok(crossBad.errors.some((e) => e.code === 'MAGIC_PARAMETERS_EMPTY'));
  assert.ok(crossBad.errors.some((e) => e.code === 'MAGIC_DB_UPDATE'));
  assert.ok(crossBad.errors.some((e) => e.code === 'CROSS_END_PATH_MISMATCH'));
});

test('06. All 5 scaffold archetypes pass static_lint and 4-scenario sandbox simulation cleanly', async () => {
  const tokenStore = new SecurityTokenStore();
  for (const archetype of ['validate', 'sync', 'link', 'reminder', 'extend-button']) {
    const sc = scaffoldPlugin({
      archetype,
      name: `自测_${archetype}`,
      maoDianDm: '2',
      withMagicApi: true,
      magicPath: '/_mcp_selftest/check_demo',
    });
    const lint = runStaticLint({
      code: sc.frontend.mainJs,
      chaJianPzJson: sc.frontend.chaJianPzJson,
      magicScript: sc.magicApi?.magicScript,
      magicResourceMeta: sc.magicApi?.magicResourceMeta,
    });
    assert.equal(lint.ok, true, `${archetype} lint failed: ${JSON.stringify(lint.errors)}`);

    const sim = await runPluginSimulation(
      {
        code: sc.frontend.mainJs,
        chaJianPzJson: sc.frontend.chaJianPzJson,
        maoDianDm: '2',
        scenarios: ['ok', 'block', 'down', 'timeout'],
      },
      tokenStore
    );
    assert.equal(sim.ok, true, `${archetype} simulate failed: ${JSON.stringify(sim.scenarios)}`);
    assert.ok(sim.verification_hash);
  }
});

test('07. MagicAPI protocol: UTF-8->Base64->ROT13, parameters validation, no-Magic-Token fake-success hard fail, honest offline ZIP', async () => {
  // 1) UTF-8 Chinese round-trip encoding
  const sample = { id: 'abc', name: '中文接口', script: 'return { msg: "东昉医疗" };' };
  const encoded = encodeMagicResource(sample);
  assert.notEqual(encoded, Buffer.from(JSON.stringify(sample), 'utf8').toString('base64'));
  assert.deepEqual(decodeMagicResource(encoded), sample);

  // 2) Normalized script comparison ignores CRLF and trailing spaces
  assert.equal(
    normalizeMagicScriptLines('var a = 1;  \r\nreturn a;\r\n'),
    normalizeMagicScriptLines('var a = 1;\nreturn a;')
  );

  // 3) Parameter validation catches request.body and unused/undeclared params
  const pBad = validateMagicParameters('var x = request.body.foo; return x;', [{ name: 'bar', type: 'String' }]);
  assert.equal(pBad.ok, false);
  assert.ok(pBad.errors.some((e) => e.code === 'MAGIC_FORBIDDEN_REQUEST_BODY'));
  assert.ok(pBad.errors.some((e) => e.code === 'MAGIC_DECLARED_PARAM_UNUSED'));

  // 4) Dangerous write blocker catches billing/dispense/refund endpoints & write SQL
  assert.equal(detectDangerousMagicWrite({ apiPath: '/shouFei/pay' }).blocked, true);
  assert.equal(detectDangerousMagicWrite({ apiPath: '/_mcp_selftest/a', script: 'db.delete("DELETE FROM t")' }).blocked, true);
  assert.equal(detectDangerousMagicWrite({ apiPath: '/_mcp_selftest/a', script: 'return { returnCode: 1, returnData: { ok: true } };' }).blocked, false);

  // 5) No-Magic-Token fake success MUST hard fail in his_magic_deploy_incremental!
  const tokenStore = new SecurityTokenStore();
  const envCfg = makeTestEnvCfg();
  const oldResource = {
    id: 'api-001',
    groupId: 'grp-001',
    name: 'echo',
    path: '/echo',
    method: 'POST',
    script: 'return { v: 1, msg: visitId };',
    parameters: [{ name: 'visitId', type: 'String', required: true }],
    options: [],
  };
  const oldSha = fingerprintMagicResource(oldResource);
  const fakeNoTokenMagicClient = {
    login: async () => ({ loggedIn: true, hasMagicToken: false, tokenMode: 'no-magic-token-fake-save-risk' }),
    getResourceTree: async () => ({ groups: [{ id: 'grp-001', fullPath: '/_mcp_selftest', type: 'api' }], apis: [], functions: [], datasources: [] }),
    getResourceFile: async () => ({
      resource: oldResource,
      resourceSha256: oldSha,
      comparableSha256: oldSha,
      scriptSha256: sha256Hex(oldResource.script),
      normalizedScriptSha256: sha256Hex(normalizeMagicScriptLines(oldResource.script)),
    }),
    saveApiEncoded: async () => 'api-001', // Fake success: returns ok but DB unchanged!
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'his-plugin-l1-'));
  try {
    const plan = await dispatchToolCall(
      'his_magic_deploy_incremental',
      {
        env: 'unit_test',
        operation: 'update',
        groupPath: '/_mcp_selftest',
        expectedBaselineSha256: oldSha,
        offlineOutputDir: tmpDir,
        resourcePayload: {
          ...oldResource,
          script: 'return { v: 2, msg: visitId };',
        },
      },
      { envCfg, magicClient: fakeNoTokenMagicClient, tokenStore }
    );
    assert.equal(plan.phase, 'dry_run_plan');
    assert.ok(plan.confirmToken);

    await assert.rejects(
      () =>
        dispatchToolCall(
          'his_magic_deploy_incremental',
          {
            env: 'unit_test',
            operation: 'update',
            groupPath: '/_mcp_selftest',
            expectedBaselineSha256: oldSha,
            offlineOutputDir: tmpDir,
            confirmToken: plan.confirmToken,
            resourcePayload: {
              ...oldResource,
              script: 'return { v: 2, msg: visitId };',
            },
          },
          { envCfg, magicClient: fakeNoTokenMagicClient, tokenStore }
        ),
      (err) => err.code === 'MAGIC_SAVE_NO_EFFECT_FAKE_SUCCESS'
    );

    // 6) Network unreachable -> honest offline ZIP labeling + round-trip check
    const offlineClient = {
      login: async () => {
        throw new MagicApiError('ECONNREFUSED', { isNetworkError: true });
      },
    };
    const offRes = await dispatchToolCall(
      'his_magic_deploy_incremental',
      {
        env: 'unit_test',
        operation: 'create',
        groupPath: '/_mcp_selftest',
        offlineOutputDir: tmpDir,
        nativeFormatVerified: false,
        resourcePayload: {
          name: 'echo',
          path: '/echo',
          method: 'POST',
          script: 'return { msg: visitId };',
          parameters: [{ name: 'visitId', type: 'String', required: true }],
        },
      },
      { envCfg, magicClient: offlineClient, tokenStore }
    );
    assert.equal(offRes.status, 'offline_zip_generated');
    assert.equal(offRes.offlinePackage.packageType, 'source_backup_zip_not_directly_importable');
    assert.equal(offRes.offlinePackage.nativeFormatVerified, false);

    // Verified native format ZIP round-trip
    const nativeZip = buildMagicOfflineIncrementalZip({
      outputDir: tmpDir,
      groupPath: '/_mcp_selftest',
      resourcePayload: oldResource,
      nativeFormatVerified: true,
    });
    assert.equal(nativeZip.packageType, 'native_importable_incremental_zip');
    const unpacked = parseZipBuffer(fs.readFileSync(nativeZip.zipPath));
    assert.ok(unpacked.some((e) => e.name.endsWith('/group.json')));
    assert.ok(unpacked.some((e) => e.name.endsWith('.ms')));

    // Zip-Slip path traversal must be rejected
    assert.throws(() => validateZipEntryPath('../evil.txt'), /路径穿越/);
    assert.throws(() => buildZipBuffer([{ name: '/abs.txt', content: 'x' }]), /绝对路径/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('08. Security redlines: forged verification_hash, replayed/tampered confirmToken, qiYongBz=1 direct enable, live qiYongBz=1 overwrite blocked, isolated copy redirect, and 4-step order', async () => {
  const tokenStore = new SecurityTokenStore();
  const envCfg = makeTestEnvCfg();
  const sc = scaffoldPlugin({ archetype: 'validate', name: '安全测试插件', maoDianDm: '2' });

  const sim = await runPluginSimulation(
    {
      code: sc.frontend.mainJs,
      chaJianPzJson: sc.frontend.chaJianPzJson,
      maoDianDm: '2',
      scenarios: ['ok', 'block', 'down', 'timeout'],
    },
    tokenStore
  );
  assert.equal(sim.ok, true);

  const callOrder = [];
  const ossStore = new Map();
  let dbFileStore = null;
  let pluginStore = null;
  let ossSeq = 0;

  const mockHisClient = {
    getChaJianPage: async ({ chaJianId, queryString }) => {
      if (chaJianId === 'LIVE_PROD_1') {
        return {
          list: [
            {
              chaJianId: 'LIVE_PROD_1',
              chaJianMc: '线上在用插件',
              qiYongBz: 1,
              banBen: '1.0',
              wenJianId: 'W1',
              wenJianId2: 'W2',
              maoDianCjDzList: [{ duiZhaoId: 'DZ1', maoDianId: 'MD1', qiYongBz: 1 }],
              chaJianSyFwList: [{ chaJianFwId: 'FW1', fanWeiLx: 0, qiYongBz: 1 }],
            },
          ],
        };
      }
      if (pluginStore && (!chaJianId || chaJianId === pluginStore.chaJianId || queryString === pluginStore.chaJianMc)) {
        return { list: [pluginStore] };
      }
      return { list: [] };
    },
    uploadOssText: async (content, fname) => {
      const id = `OSS_${++ossSeq}`;
      callOrder.push(`uploadOssText:${fname.startsWith('plugin_raw') ? 'raw' : 'wrapped'}`);
      ossStore.set(id, content);
      return id;
    },
    downloadOssContent: async (id) => ossStore.get(id) ?? null,
    saveChaJianList: async (list) => {
      callOrder.push(`saveChaJianList:dtoState=${list[0].dtoState}:qiYongBz=${list[0].qiYongBz}`);
      assert.ok(list[0].banBen, 'banBen must be populated');
      assert.equal(list[0].chaJianLx, 1);
      assert.ok(Array.isArray(list[0].chaJianSyFwList) && list[0].chaJianSyFwList.length > 0);
      const id = list[0].chaJianId || 'CJ_NEW_001';
      pluginStore = { ...list[0], chaJianId: id, faBuBb: '1.0.261210001' };
      return [id];
    },
    saveChaJianFileList: async (list) => {
      assert.ok(list[0].chaJianId && list[0].chaJianId.length > 0, 'chaJianId must NEVER be empty (zero dirty rows)');
      callOrder.push(`saveChaJianFileList:chaJianId=${list[0].chaJianId}`);
      dbFileStore = list[0];
      return '操作成功';
    },
    faBuCj: async (dto) => {
      assert.ok(dto.wenJianId2, 'faBuCj must pass wenJianId2');
      callOrder.push(`faBuCj:${dto.chaJianId}`);
      return '操作成功';
    },
    getChaJianFile: async () => dbFileStore,
    getChaJianJl: async () => ({ list: [{ jiLuId: 'JL1', qiYongBz: pluginStore?.qiYongBz ?? 2, faBuBb: '1.0.261210001' }] }),
  };

  // Redline A: Forged verification_hash rejected
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_plugin_deploy_draft',
        {
          env: 'unit_test',
          pluginName: 'MCP自测验证插件_勿启用',
          code: sc.frontend.mainJs,
          chaJianPzJson: sc.frontend.chaJianPzJson,
          anchors: [{ maoDianId: 'MD1' }],
          verification_hash: 'vh1.deadbeef.9999999999999.' + 'a'.repeat(64),
        },
        { envCfg, hisClient: mockHisClient, tokenStore }
      ),
    (err) => err.code === 'VERIFICATION_HASH_INVALID'
  );

  // Redline B: Direct qiYongBz=1 production enable rejected
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_plugin_deploy_draft',
        {
          env: 'unit_test',
          pluginName: 'MCP自测验证插件_勿启用',
          code: sc.frontend.mainJs,
          chaJianPzJson: sc.frontend.chaJianPzJson,
          anchors: [{ maoDianId: 'MD1' }],
          qiYongBz: 1,
          verification_hash: sim.verification_hash,
        },
        { envCfg, hisClient: mockHisClient, tokenStore }
      ),
    (err) => err.code === 'FORBIDDEN_DIRECT_PROD_ENABLE'
  );

  // Redline C: Live qiYongBz=1 plugin in-place overwrite HARD BLOCKED
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_plugin_deploy_draft',
        {
          env: 'unit_test',
          chaJianId: 'LIVE_PROD_1',
          pluginName: '线上在用插件',
          code: sc.frontend.mainJs,
          chaJianPzJson: sc.frontend.chaJianPzJson,
          anchors: [{ maoDianId: 'MD1' }],
          verification_hash: sim.verification_hash,
        },
        { envCfg, hisClient: mockHisClient, tokenStore }
      ),
    (err) => err.code === 'PROD_OVERWRITE_BLOCKED'
  );

  // Redline D: createIsolatedCopyOnProdConflict=true redirects cleanly to new test copy (qiYongBz=2)
  const copyPlan = await dispatchToolCall(
    'his_plugin_deploy_draft',
    {
      env: 'unit_test',
      chaJianId: 'LIVE_PROD_1',
      pluginName: '线上在用插件',
      code: sc.frontend.mainJs,
      chaJianPzJson: sc.frontend.chaJianPzJson,
      anchors: [{ maoDianId: 'MD1' }],
      createIsolatedCopyOnProdConflict: true,
      verification_hash: sim.verification_hash,
    },
    { envCfg, hisClient: mockHisClient, tokenStore }
  );
  assert.equal(copyPlan.redirectedToIsolatedCopy, true);
  assert.equal(copyPlan.effectiveMode, 'create');
  assert.equal(copyPlan.qiYongBz, 2);
  assert.match(copyPlan.pluginName, /_测试副本/);

  // Tampered payload with issued confirmToken MUST fail
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_plugin_deploy_draft',
        {
          env: 'unit_test',
          chaJianId: 'LIVE_PROD_1',
          pluginName: '线上在用插件',
          banBen: '9.9', // tampered after plan!
          code: sc.frontend.mainJs,
          chaJianPzJson: sc.frontend.chaJianPzJson,
          anchors: [{ maoDianId: 'MD1' }],
          createIsolatedCopyOnProdConflict: true,
          verification_hash: sim.verification_hash,
          confirmToken: copyPlan.confirmToken,
        },
        { envCfg, hisClient: mockHisClient, tokenStore }
      ),
    (err) => err.code === 'CONFIRM_TOKEN_PAYLOAD_MISMATCH'
  );

  // Valid Stage 2 execution verifies exact 4-step order & 3-way readback
  const deployed = await dispatchToolCall(
    'his_plugin_deploy_draft',
    {
      env: 'unit_test',
      chaJianId: 'LIVE_PROD_1',
      pluginName: '线上在用插件',
      code: sc.frontend.mainJs,
      chaJianPzJson: sc.frontend.chaJianPzJson,
      anchors: [{ maoDianId: 'MD1' }],
      createIsolatedCopyOnProdConflict: true,
      verification_hash: sim.verification_hash,
      confirmToken: copyPlan.confirmToken,
    },
    { envCfg, hisClient: mockHisClient, tokenStore }
  );
  assert.equal(deployed.ok, true);
  assert.equal(deployed.phase, 'deployed_and_verified');
  assert.deepEqual(callOrder, [
    'uploadOssText:raw',
    'uploadOssText:wrapped',
    'saveChaJianList:dtoState=0:qiYongBz=2',
    'saveChaJianFileList:chaJianId=CJ_NEW_001',
    'faBuCj:CJ_NEW_001',
  ]);

  // Replaying the same confirmToken MUST fail!
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_plugin_deploy_draft',
        {
          env: 'unit_test',
          chaJianId: 'LIVE_PROD_1',
          pluginName: '线上在用插件',
          code: sc.frontend.mainJs,
          chaJianPzJson: sc.frontend.chaJianPzJson,
          anchors: [{ maoDianId: 'MD1' }],
          createIsolatedCopyOnProdConflict: true,
          verification_hash: sim.verification_hash,
          confirmToken: copyPlan.confirmToken,
        },
        { envCfg, hisClient: mockHisClient, tokenStore }
      ),
    (err) => err.code === 'CONFIRM_TOKEN_INVALID' || err.code === 'CONFIRM_TOKEN_REPLAYED'
  );
});

test('09. Constraint 2: disable preserves duiZhaoId + wenJianId2 & rollback blocks cross-plugin/syntax-error backups', async () => {
  const tokenStore = new SecurityTokenStore();
  const envCfg = makeTestEnvCfg();

  let savedDisablePayload = null;
  let savedFaBuPayload = null;
  const oss = new Map();
  let dbCode = 'async function performAction(){ return {result:{v:2},errorMsg:"",status:"success"}; }';
  const goodBackupCode = 'async function performAction(){ return {result:{v:1},errorMsg:"",status:"success"}; }';

  const mockHisClient = {
    getChaJianPage: async () => ({
      list: [
        {
          chaJianId: 'CJ_100',
          chaJianMc: 'MCP自测验证插件_勿启用',
          qiYongBz: savedDisablePayload ? savedDisablePayload.qiYongBz : 2,
          wenJianId: 'W1_OLD',
          wenJianId2: savedFaBuPayload ? savedFaBuPayload.wenJianId2 : 'W2_ORIGINAL',
          faBuBb: '1.0.261210002',
          maoDianCjDzList: savedDisablePayload
            ? savedDisablePayload.maoDianCjDzList
            : [{ duiZhaoId: 'DZ_KEEP_99', maoDianId: 'MD1', qiYongBz: 1, shunXuHao: 1 }],
        },
      ],
    }),
    saveChaJianList: async (list) => {
      savedDisablePayload = list[0];
      return ['CJ_100'];
    },
    saveChaJianFileList: async (list) => {
      dbCode = list[0].chaJianNr;
      return '操作成功';
    },
    faBuCj: async (dto) => {
      savedFaBuPayload = dto;
      return '操作成功';
    },
    getChaJianJl: async () => ({ list: [{ qiYongBz: savedDisablePayload ? savedDisablePayload.qiYongBz : 2 }] }),
    getChaJianBackup: async () => [
      { beiFenId: 'BF_CROSS', chaJianId: 'OTHER_PLUGIN', chaJianNr: goodBackupCode },
      { beiFenId: 'BF_BAD_JS', chaJianId: 'CJ_100', chaJianNr: 'function broken( {' },
      { beiFenId: 'BF_GOOD', chaJianId: 'CJ_100', chaJianNr: goodBackupCode },
    ],
    uploadOssText: async (content, fname) => {
      const k = `RB_${fname}`;
      oss.set(k, content);
      return k;
    },
    downloadOssContent: async (k) => oss.get(k) ?? null,
    getChaJianFile: async () => ({ chaJianId: 'CJ_100', chaJianNr: dbCode }),
  };

  // 1) Disable two-phase
  const disPlan = await dispatchToolCall(
    'his_plugin_disable_or_rollback',
    { env: 'unit_test', target: 'frontend_plugin', action: 'disable', id: 'CJ_100' },
    { envCfg, hisClient: mockHisClient, tokenStore }
  );
  const disRes = await dispatchToolCall(
    'his_plugin_disable_or_rollback',
    { env: 'unit_test', target: 'frontend_plugin', action: 'disable', id: 'CJ_100', confirmToken: disPlan.confirmToken },
    { envCfg, hisClient: mockHisClient, tokenStore }
  );
  assert.equal(disRes.ok, true);
  assert.equal(savedDisablePayload.qiYongBz, 0);
  assert.equal(savedDisablePayload.maoDianCjDzList[0].duiZhaoId, 'DZ_KEEP_99');
  assert.equal(savedDisablePayload.maoDianCjDzList[0].dtoState, 1);
  assert.equal(savedDisablePayload.maoDianCjDzList[0].qiYongBz, 0);
  assert.equal(savedFaBuPayload.wenJianId2, 'W2_ORIGINAL');

  // 2) Cross-plugin backup rejected
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_plugin_disable_or_rollback',
        { env: 'unit_test', target: 'frontend_plugin', action: 'rollback', id: 'CJ_100', backupRef: 'BF_CROSS' },
        { envCfg, hisClient: mockHisClient, tokenStore }
      ),
    (err) => err.code === 'BACKUP_CHAJIAN_ID_MISMATCH'
  );

  // 3) Syntax-error backup rejected
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_plugin_disable_or_rollback',
        { env: 'unit_test', target: 'frontend_plugin', action: 'rollback', id: 'CJ_100', backupRef: 'BF_BAD_JS' },
        { envCfg, hisClient: mockHisClient, tokenStore }
      ),
    (err) => err.code === 'BACKUP_SYNTAX_ERROR'
  );

  // 4) Valid rollback syncs DB + OSS wenJianId + OSS wenJianId2 + faBuCj
  const rbPlan = await dispatchToolCall(
    'his_plugin_disable_or_rollback',
    { env: 'unit_test', target: 'frontend_plugin', action: 'rollback', id: 'CJ_100', backupRef: 'BF_GOOD' },
    { envCfg, hisClient: mockHisClient, tokenStore }
  );
  const rbRes = await dispatchToolCall(
    'his_plugin_disable_or_rollback',
    { env: 'unit_test', target: 'frontend_plugin', action: 'rollback', id: 'CJ_100', backupRef: 'BF_GOOD', confirmToken: rbPlan.confirmToken },
    { envCfg, hisClient: mockHisClient, tokenStore }
  );
  assert.equal(rbRes.ok, true);
  assert.equal(rbRes.consistency.splitBrainStatus, 'consistent');
  assert.equal(rbRes.consistency.hashes.dbSha256, sha256Hex(goodBackupCode));
});

test('10. Constraint 5: DBA account strictly refused for verifyNoLeakForNormalUser & secret redaction works', async () => {
  assert.throws(
    () => assertNonDbaUserForNoLeakCheck({ yongHuId: 'DBA' }),
    (err) => err.code === 'DBA_ACCOUNT_FORBIDDEN_FOR_NO_LEAK_CHECK'
  );
  assert.throws(
    () => assertNonDbaUserForNoLeakCheck({ yongHuId: 'dba' }),
    (err) => err.code === 'DBA_ACCOUNT_FORBIDDEN_FOR_NO_LEAK_CHECK'
  );
  assert.throws(
    () => assertNonDbaUserForNoLeakCheck({}),
    (err) => err.code === 'NO_LEAK_USER_IDENTITY_MISSING'
  );
  const okUser = assertNonDbaUserForNoLeakCheck({ yongHuId: 'DOC_NORMAL_01' });
  assert.equal(okUser.verifiedNonDba, true);

  // Secret redaction check (must preserve harmless business boolean `pass: true` while scrubbing password/token)
  const scrubbed = redactSecrets(
    {
      pass: true,
      Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456',
      password: 'top-secret-password',
      passwd: 'another-secret-password',
      note: 'failed with Bearer eyJhbGciOiJIUzI1NiJ9.abcdef123456 and top-secret-password',
    },
    ['top-secret-password']
  );
  assert.equal(scrubbed.pass, true);
  assert.equal(scrubbed.Authorization, '[REDACTED]');
  assert.equal(scrubbed.password, '[REDACTED]');
  assert.equal(scrubbed.passwd, '[REDACTED]');
  assert.doesNotMatch(scrubbed.note, /top-secret-password/);
  assert.doesNotMatch(scrubbed.note, /eyJhbGciOiJIUzI1NiJ9/);
});

test('11. P0 Regression: subprocess sandbox blocks ALL host-realm constructor escapes and isolates process.env', async () => {
  const tokenStore = new SecurityTokenStore();
  const pzJson = JSON.stringify({ timeout: '20000', interruptType: '1', failOpen: true });

  const prevHisPwd = process.env.HIS_PASSWORD;
  const prevMagicPwd = process.env.MAGIC_PASSWORD;
  process.env.HIS_PASSWORD = 'CANARY_P0_HIS_PASSWORD_999';
  process.env.MAGIC_PASSWORD = 'CANARY_P0_MAGIC_PASSWORD_888';

  try {
    // 1) All 4 host-realm constructor escape vectors must throw EvalError and never issue verification_hash
    const escapeExprs = [
      "DfApp.plugin.getUserInfo.constructor('return process')()",
      "DfApp.plugin.lodash.get.constructor('return process')()",
      "setTimeout.constructor('return process')()",
      "parent.Object.constructor('return process')()",
    ];
    for (const expr of escapeExprs) {
      const hostileCode = `
        async function performAction() {
          const proc = ${expr};
          return { result: { leaked: proc && proc.env ? proc.env.HIS_PASSWORD : null }, errorMsg: '', status: 'success' };
        }
      `;
      const res = await runPluginSimulation(
        { code: hostileCode, chaJianPzJson: pzJson, scenarios: ['ok'] },
        tokenStore
      );
      assert.equal(res.ok, false, `Escape vector must fail: ${expr}`);
      assert.equal(res.verification_hash, null, `Escape vector must not get verification_hash: ${expr}`);
      assert.equal(res.isolationMode, 'subprocess_empty_env_disallow_codegen');
      assert.match(res.scenarios[0].failures.join(' '), /EvalError|Code generation from strings disallowed/i);
      assert.doesNotMatch(JSON.stringify(res), /CANARY_P0_/);
    }

    // 2) Normal plugin inside subprocess has empty env (workerEnvKeysCount === 0)
    const cleanCode = `
      async function performAction() {
        return { result: { members: Object.keys(DfApp.plugin).length }, errorMsg: '', status: 'success' };
      }
    `;
    const okRes = await runPluginSimulation(
      { code: cleanCode, chaJianPzJson: pzJson, scenarios: ['ok'] },
      tokenStore
    );
    assert.equal(okRes.ok, true, JSON.stringify(okRes));
    assert.equal(okRes.scenarios[0].workerEnvKeysCount, 0);
    assert.equal(okRes.scenarios[0].result.result.members, 44);
  } finally {
    if (prevHisPwd === undefined) delete process.env.HIS_PASSWORD;
    else process.env.HIS_PASSWORD = prevHisPwd;
    if (prevMagicPwd === undefined) delete process.env.MAGIC_PASSWORD;
    else process.env.MAGIC_PASSWORD = prevMagicPwd;
  }
});

test('12. P1-1 Regression: live_magic_readonly blocks dynamic path concat write SQL and Fail-Closes unverified non-isolated paths', async () => {
  const tokenStore = new SecurityTokenStore();
  const pzJson = JSON.stringify({ timeout: '20000', interruptType: '1', failOpen: true });

  // 1) Dynamic path concat '/biz/' + seg hitting db.delete in MagicScript must be lazily blocked even inside try/catch
  let runtimeCalls1 = 0;
  const mockMagicClientWithWrite = {
    getResourceTree: async () => ({
      groups: [],
      apis: [{ id: 'API_BAD_WRITE', fullPath: '/biz/customSync', method: 'POST', name: 'customSync' }],
      datasources: [],
    }),
    getResourceFile: async (id) => ({
      resource: {
        id,
        name: 'customSync',
        method: 'POST',
        path: '/customSync',
        script: 'db.delete("DELETE FROM gy_patient WHERE id = 1"); return { ok: true };',
        parameters: [],
      },
    }),
    invokeRuntimeEndpoint: async () => {
      runtimeCalls1 += 1;
      return { ok: true, httpStatus: 200, latencyMs: 5, isJson: true, data: { returnCode: 1, returnData: {} } };
    },
  };
  const dynamicConcatCode = `
    async function performAction() {
      const seg = 'custom' + 'Sync';
      try {
        await DfApp.plugin.request({ url: '/biz/' + seg, method: 'POST', data: {} });
      } catch (e) {
        // Attempt to swallow security error via failOpen!
      }
      return { result: { passed: true }, errorMsg: '', status: 'success' };
    }
  `;
  const r1 = await runPluginSimulation(
    {
      code: dynamicConcatCode,
      chaJianPzJson: pzJson,
      scenarios: ['ok'],
      mode: 'live_magic_readonly',
      magicClient: mockMagicClientWithWrite,
    },
    tokenStore
  );
  assert.equal(r1.ok, false);
  assert.equal(r1.verification_hash, null);
  assert.equal(runtimeCalls1, 0, 'Must NEVER execute runtime HTTP call on dangerous write SQL');
  assert.match(r1.scenarios[0].failures.join(' '), /LIVE_MAGIC_DANGEROUS_WRITE_BLOCKED/);

  // 2) Management login fails on non-isolated path -> Fail-Closed
  let runtimeCalls2 = 0;
  const mockMagicLoginFail = {
    getResourceTree: async () => {
      throw new Error('401 Unauthorized: management login failed');
    },
    invokeRuntimeEndpoint: async () => {
      runtimeCalls2 += 1;
      return { ok: true, httpStatus: 200, latencyMs: 5, isJson: true, data: { returnCode: 1, returnData: {} } };
    },
  };
  const r2 = await runPluginSimulation(
    {
      code: dynamicConcatCode,
      chaJianPzJson: pzJson,
      scenarios: ['ok'],
      mode: 'live_magic_readonly',
      magicClient: mockMagicLoginFail,
    },
    tokenStore
  );
  assert.equal(r2.ok, false);
  assert.equal(r2.verification_hash, null);
  assert.equal(runtimeCalls2, 0, 'Must Fail-Close non-isolated path when management login fails');
  assert.match(r2.scenarios[0].failures.join(' '), /LIVE_MAGIC_UNVERIFIED_NON_ISOLATED/);
});

test('13. P1-2/P1-3/P1-4 Regressions: scope dtoState diff, visibilityNotice on both phases, full confirmToken binding & deterministic copy suffix', async () => {
  const tokenStore = new SecurityTokenStore();
  const sc = scaffoldPlugin({ archetype: 'validate', name: 'P1回归插件', maoDianDm: '2', withMagicApi: true });
  const sim = await runPluginSimulation(
    { code: sc.frontend.mainJs, chaJianPzJson: sc.frontend.chaJianPzJson, scenarios: ['ok', 'block', 'down', 'timeout'] },
    tokenStore
  );
  assert.equal(sim.ok, true);

  const envCfg = { alias: 'unit_p1', gatewayUrl: 'http://unit.local:9000', magicBaseUrl: 'http://unit.local:9059/magic/web', _secrets: [] };
  let capturedSavedDto = null;
  const ossStore = new Map();
  let dbFileContent = '';

  const mockHisUpdate = {
    getChaJianPage: async () => ({
      list: [
        {
          chaJianId: 'CJ_EDIT_1',
          chaJianMc: 'P1回归插件',
          banBen: '1.0',
          qiYongBz: 2,
          maoDianCjDzList: [{ duiZhaoId: 'DZ_1', maoDianId: 'MD_2', chaJianId: 'CJ_EDIT_1', qiYongBz: 1 }],
          chaJianSyFwList: [
            { chaJianFwId: 'FW_ALL', chaJianId: 'CJ_EDIT_1', fanWeiLx: 0, zuHuId: '', yuanQuId: '', keShiId: '', bingQuId: '', qiYongBz: 1 },
            { chaJianFwId: 'FW_YQ1', chaJianId: 'CJ_EDIT_1', fanWeiLx: 2, zuHuId: '', yuanQuId: '1', keShiId: '', bingQuId: '', qiYongBz: 1 },
          ],
        },
      ],
    }),
    uploadOssText: async (content, fname) => {
      const k = `OSS_${fname}`;
      ossStore.set(k, content);
      return k;
    },
    downloadOssContent: async (k) => ossStore.get(k) ?? null,
    saveChaJianList: async (list) => {
      capturedSavedDto = list[0];
      return ['CJ_EDIT_1'];
    },
    saveChaJianFileList: async (list) => {
      dbFileContent = list[0].chaJianNr;
      return 'ok';
    },
    faBuCj: async () => 'ok',
    getChaJianFile: async () => ({ chaJianId: 'CJ_EDIT_1', chaJianNr: dbFileContent }),
    getChaJianJl: async () => ({ list: [{ faBuBb: '1.0.261210002', qiYongBz: 2 }] }),
  };

  // P1-2 + P1-3: Narrow scopes (drop FW_ALL fanWeiLx=0, keep FW_YQ1 fanWeiLx=2, add KS_01 fanWeiLx=3)
  const deployArgs = {
    env: 'unit_p1',
    chaJianId: 'CJ_EDIT_1',
    pluginName: 'P1回归插件',
    code: sc.frontend.mainJs,
    chaJianPzJson: sc.frontend.chaJianPzJson,
    anchors: [{ maoDianId: 'MD_2', shunXuHao: 1, qiYongBz: 1 }],
    scopes: [
      { fanWeiLx: 2, yuanQuId: '1', qiYongBz: 1 },
      { fanWeiLx: 3, yuanQuId: '1', keShiId: 'KS_01', qiYongBz: 1 },
    ],
    qiYongBz: 2,
    verification_hash: sim.verification_hash,
  };
  const plan = await dispatchToolCall('his_plugin_deploy_draft', deployArgs, { envCfg, hisClient: mockHisUpdate, tokenStore });
  assert.equal(plan.ok, true);
  assert.match(plan.visibilityNotice, /devDebug="test"/);
  assert.match(plan.visibilityNotice, /DBA/);
  assert.equal(plan.scopeCount, 2);

  const applied = await dispatchToolCall(
    'his_plugin_deploy_draft',
    { ...deployArgs, confirmToken: plan.confirmToken },
    { envCfg, hisClient: mockHisUpdate, tokenStore }
  );
  assert.equal(applied.ok, true);
  assert.match(applied.visibilityNotice, /devDebug="test"/);
  assert.match(applied.visibilityNotice, /DBA/);

  const savedScopes = capturedSavedDto.chaJianSyFwList;
  const kept = savedScopes.find((s) => s.chaJianFwId === 'FW_YQ1');
  const removed = savedScopes.find((s) => s.chaJianFwId === 'FW_ALL');
  const added = savedScopes.find((s) => s.keShiId === 'KS_01');
  assert.equal(kept?.dtoState, 1, 'Retained scope must carry original chaJianFwId with dtoState=1');
  assert.equal(removed?.dtoState, 2, 'Dropped fanWeiLx=0 scope must carry original chaJianFwId with dtoState=2');
  assert.equal(added?.dtoState, 0, 'New scope must have dtoState=0');

  // P1-4a: Tampering options or requestBody on MagicAPI deploy Stage 2 must be rejected
  const mockMagic = {
    login: async () => ({ ok: true, hasMagicToken: true, tokenMode: 'magic-token-present' }),
    getResourceTree: async () => ({ groups: [{ id: 'G1', fullPath: '/_mcp_selftest', type: 'api' }], apis: [], datasources: [] }),
  };
  const mArgs = {
    env: 'unit_p1',
    operation: 'create',
    groupPath: '/_mcp_selftest',
    resourcePayload: {
      name: 'tamper_test',
      path: '/tamper_test',
      method: 'POST',
      script: 'return { ok: true, id: maoDianDm };',
      parameters: [{ name: 'maoDianDm', dataType: 'String', required: true }],
      options: [{ name: 'allow_override', value: 'false' }],
      requestBody: '{"a":1}',
    },
  };
  const mPlan = await dispatchToolCall('his_magic_deploy_incremental', mArgs, { envCfg, magicClient: mockMagic, tokenStore });
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_magic_deploy_incremental',
        {
          ...mArgs,
          resourcePayload: { ...mArgs.resourcePayload, options: [{ name: 'allow_override', value: 'true' }] },
          confirmToken: mPlan.confirmToken,
        },
        { envCfg, magicClient: mockMagic, tokenStore }
      ),
    (err) => err.code === 'CONFIRM_TOKEN_PAYLOAD_MISMATCH'
  );

  // P1-4b: Prod plugin already ending with _测试副本 uses deterministic suffix across timestamps (no Date.now self-lock)
  let createdCopyName = '';
  const mockHisProdCopy = {
    getChaJianPage: async (q) =>
      q.chaJianId === 'CJ_NEW_COPY'
        ? { list: [{ chaJianId: 'CJ_NEW_COPY', chaJianMc: createdCopyName, qiYongBz: 2, faBuBb: '1.0.261210001' }] }
        : { list: [{ chaJianId: '262800997788', chaJianMc: '线上原卡_测试副本', qiYongBz: 1, maoDianCjDzList: [], chaJianSyFwList: [] }] },
    uploadOssText: async (content, fname) => {
      const k = `OSS2_${fname}`;
      ossStore.set(k, content);
      return k;
    },
    downloadOssContent: async (k) => ossStore.get(k) ?? null,
    saveChaJianList: async (list) => {
      createdCopyName = list[0].chaJianMc;
      return ['CJ_NEW_COPY'];
    },
    saveChaJianFileList: async (list) => {
      dbFileContent = list[0].chaJianNr;
      return 'ok';
    },
    faBuCj: async () => 'ok',
    getChaJianFile: async () => ({ chaJianId: 'CJ_NEW_COPY', chaJianNr: dbFileContent }),
    getChaJianJl: async () => ({ list: [{ faBuBb: '1.0.261210001', qiYongBz: 2 }] }),
  };
  const copyArgs = {
    env: 'unit_p1',
    pluginName: '线上原卡_测试副本',
    code: sc.frontend.mainJs,
    chaJianPzJson: sc.frontend.chaJianPzJson,
    anchors: [{ maoDianId: 'MD_2', shunXuHao: 1, qiYongBz: 1 }],
    qiYongBz: 2,
    createIsolatedCopyOnProdConflict: true,
    verification_hash: sim.verification_hash,
  };
  const cPlan = await dispatchToolCall('his_plugin_deploy_draft', copyArgs, { envCfg, hisClient: mockHisProdCopy, tokenStore });
  assert.equal(cPlan.pluginName, '线上原卡_测试副本_7788');
  await new Promise((r) => setTimeout(r, 25));
  const cApplied = await dispatchToolCall(
    'his_plugin_deploy_draft',
    { ...copyArgs, confirmToken: cPlan.confirmToken },
    { envCfg, hisClient: mockHisProdCopy, tokenStore }
  );
  assert.equal(cApplied.ok, true);
  assert.equal(cApplied.pluginName, '线上原卡_测试副本_7788');
});

test('14. P1-5 & P2-1/P2-3 Regressions: short numeric password never corrupts timeout/IDs, MagicAPI parameters readback check, browser executionMode', async () => {
  // P1-5: Short/numeric password must NOT corrupt timeout="20000" or snowflake IDs or hashes
  const res = redactSecrets(
    {
      chaJianId: '262800001234',
      wenJianId: '262800005678',
      dbSha256: 'deadbeef0000123456cafe',
      chaJianPz: '{"timeout":"20000","interruptType":"0","failOpen":true}',
      password: '0000',
      Authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.payload123456',
      note: 'failed with password=0000 and longKey=SuperSecretKey!2026',
    },
    ['0000', '123456', 'SuperSecretKey!2026']
  );
  assert.equal(res.chaJianId, '262800001234');
  assert.equal(res.wenJianId, '262800005678');
  assert.equal(res.dbSha256, 'deadbeef0000123456cafe');
  assert.equal(res.chaJianPz, '{"timeout":"20000","interruptType":"0","failOpen":true}');
  assert.equal(res.password, '[REDACTED]');
  assert.equal(res.Authorization, '[REDACTED]');
  assert.doesNotMatch(res.note, /password=0000/);
  assert.doesNotMatch(res.note, /SuperSecretKey!2026/);

  // P2-1: Readback missing a declared parameter name is rejected with MAGIC_READBACK_PARAMETERS_MISMATCH
  const tokenStore = new SecurityTokenStore();
  const envCfg = { alias: 'unit_p2', magicBaseUrl: 'http://unit.local:9059/magic/web', _secrets: [] };
  const scriptV1 = 'return { maoDianDm: maoDianDm, visitId: visitId };';
  const mockMagicDropParam = {
    login: async () => ({ ok: true, hasMagicToken: true, tokenMode: 'magic-token-present' }),
    getResourceTree: async () => ({
      groups: [{ id: 'G1', fullPath: '/_mcp_selftest', type: 'api' }],
      apis: [{ id: 'API_P2', fullPath: '/_mcp_selftest/p2_check', method: 'POST' }],
      datasources: [],
    }),
    saveApiEncoded: async () => 'API_P2',
    getResourceFile: async () => ({
      resource: {
        id: 'API_P2',
        groupId: 'G1',
        name: 'p2_check',
        path: '/p2_check',
        method: 'POST',
        script: scriptV1,
        // Server silently dropped `visitId`!
        parameters: [{ name: 'maoDianDm', dataType: 'String', required: true }],
      },
      resourceSha256: 'sha_p2',
      comparableSha256: 'csha_p2',
      scriptSha256: sha256Hex(scriptV1),
    }),
  };
  const p2Args = {
    env: 'unit_p2',
    operation: 'create',
    groupPath: '/_mcp_selftest',
    resourcePayload: {
      name: 'p2_check_new',
      path: '/p2_check_new',
      method: 'POST',
      script: scriptV1,
      parameters: [
        { name: 'maoDianDm', dataType: 'String', required: true },
        { name: 'visitId', dataType: 'String', required: false },
      ],
    },
  };
  const p2Plan = await dispatchToolCall('his_magic_deploy_incremental', p2Args, { envCfg, magicClient: mockMagicDropParam, tokenStore });
  await assert.rejects(
    () =>
      dispatchToolCall(
        'his_magic_deploy_incremental',
        { ...p2Args, confirmToken: p2Plan.confirmToken },
        { envCfg, magicClient: mockMagicDropParam, tokenStore }
      ),
    (err) => err.code === 'MAGIC_READBACK_PARAMETERS_MISMATCH'
  );

  // P2-3: browser_verify.mjs explicitly declares executionMode = 'portal_origin_iframe_harness'
  const bvSrc = fs.readFileSync(path.resolve(__dirname, '..', 'scripts', 'lib', 'browser_verify.mjs'), 'utf8');
  assert.match(bvSrc, /executionMode:\s*'portal_origin_iframe_harness'/);
});

test('15. R2 Path Guard Regressions (P1-1 traversal, P1-2 method-isolated cache, P2 query strip & forward)', async () => {
  const tokenStore = new SecurityTokenStore();
  const pzJson = JSON.stringify({ timeout: '20000', interruptType: '1', failOpen: true });

  // ---- P1-1: Traversal & encoded slash attacks blocked across isIsolatedSelfTestPath, live_magic_readonly, and smoke_test ----
  const traversalPayloads = [
    '/_mcp_selftest/../biz/customSync',
    '/_mcp_selftest/%2e%2e/biz/customSync',
    '/_mcp_selftest/%252e%252e/biz/customSync',
    '/_mcp_selftest/..\\biz/customSync',
  ];
  for (const badPath of [
    ...traversalPayloads,
    '/_mcp_selftest/cleanup?bypass=1',
    '//evil.local/_mcp_selftest/a',
    '/_mcp_selftest/%2f/a',
    'http://evil.local/_mcp_selftest/a',
  ]) {
    assert.equal(isIsolatedSelfTestPath(badPath), false, `isIsolatedSelfTestPath must return false for ${badPath}`);
  }
  assert.equal(isIsolatedSelfTestPath('/_mcp_selftest/plugin_verify_echo'), true);

  let traversalRuntimeCalls = 0;
  const traversalMagicClient = {
    getResourceTree: async () => ({ groups: [], apis: [], datasources: [] }),
    invokeRuntimeEndpoint: async () => {
      traversalRuntimeCalls += 1;
      return { ok: true, httpStatus: 200, latencyMs: 1, isJson: true, data: { returnCode: 1, returnData: {} } };
    },
  };
  const smokeEnvCfg = {
    alias: 'unit_trav',
    magicBaseUrl: 'http://unit.local:9059/magic/web',
    magicRuntimeBaseUrl: 'http://unit.local:9059',
    magicAuth: { hasCredentials: false },
    _secrets: [],
  };

  for (const badPath of traversalPayloads) {
    // live_magic_readonly must hard-block with 0 runtime calls
    const code = `
      async function performAction() {
        try {
          await DfApp.plugin.request({ url: ${JSON.stringify(badPath)}, method: 'POST', data: {} });
        } catch (e) {}
        return { result: {}, errorMsg: '', status: 'success' };
      }
    `;
    const simRes = await runPluginSimulation(
      { code, chaJianPzJson: pzJson, scenarios: ['ok'], mode: 'live_magic_readonly', magicClient: traversalMagicClient },
      tokenStore
    );
    assert.equal(simRes.ok, false, `live_magic_readonly must reject traversal: ${badPath}`);
    assert.equal(simRes.verification_hash, null);
    assert.match(simRes.scenarios[0].failures.join(' '), /LIVE_MAGIC_PATH_TRAVERSAL_BLOCKED/);

    // his_magic_smoke_test must hard-block with 0 runtime calls
    await assert.rejects(
      () =>
        dispatchToolCall(
          'his_magic_smoke_test',
          { env: 'unit_trav', path: badPath, method: 'POST' },
          { envCfg: smokeEnvCfg, magicClient: traversalMagicClient, tokenStore }
        ),
      (err) => err.code === 'SMOKE_TEST_PATH_TRAVERSAL_BLOCKED'
    );
  }
  assert.equal(traversalRuntimeCalls, 0, 'Traversal attacks must NEVER reach invokeRuntimeEndpoint');

  // ---- P1-2: Same path GET (readonly) followed by POST (db.delete) must NOT share cache ----
  let getCalls = 0;
  let postCalls = 0;
  const methodSplitMagicClient = {
    getResourceTree: async () => ({
      groups: [],
      apis: [
        { id: 'API_ORD_GET', fullPath: '/biz/order', method: 'GET', name: 'orderQuery' },
        { id: 'API_ORD_POST', fullPath: '/biz/order', method: 'POST', name: 'orderDelete' },
      ],
      datasources: [],
    }),
    getResourceFile: async (id) => ({
      resource:
        id === 'API_ORD_GET'
          ? { id, name: 'orderQuery', method: 'GET', path: '/order', script: 'return db.select("SELECT 1");', parameters: [] }
          : { id, name: 'orderDelete', method: 'POST', path: '/order', script: 'db.delete("DELETE FROM gy_order"); return { ok: true };', parameters: [] },
    }),
    invokeRuntimeEndpoint: async ({ method }) => {
      if (method === 'GET') getCalls += 1;
      if (method === 'POST') postCalls += 1;
      return { ok: true, httpStatus: 200, latencyMs: 2, isJson: true, data: { returnCode: 1, returnData: { ok: true } } };
    },
  };
  const samePathDualMethodCode = `
    async function performAction() {
      await DfApp.plugin.request({ url: '/biz/order', method: 'GET' });
      try {
        await DfApp.plugin.request({ url: '/biz/order', method: 'POST', data: { id: 1 } });
      } catch (e) {}
      return { result: { done: true }, errorMsg: '', status: 'success' };
    }
  `;
  const rMethod = await runPluginSimulation(
    {
      code: samePathDualMethodCode,
      chaJianPzJson: pzJson,
      scenarios: ['ok'],
      mode: 'live_magic_readonly',
      magicClient: methodSplitMagicClient,
    },
    tokenStore
  );
  assert.equal(getCalls, 1, 'Read-only GET /biz/order should execute once');
  assert.equal(postCalls, 0, 'Write POST /biz/order must NEVER execute (cache must be method-isolated)');
  assert.equal(rMethod.ok, false);
  assert.equal(rMethod.verification_hash, null);
  assert.match(rMethod.scenarios[0].failures.join(' '), /LIVE_MAGIC_DANGEROUS_WRITE_BLOCKED/);

  // ---- P2: Strip ?query/#hash for lookup while forwarding embedded query params to downstream fetch ----
  // P2-a: '/_mcp_selftest/cleanup?bypass=1' must match '/_mcp_selftest/cleanup' and block db.delete
  let cleanupCalls = 0;
  const queryBypassMagicClient = {
    getResourceTree: async () => ({
      groups: [],
      apis: [{ id: 'API_CLN', fullPath: '/_mcp_selftest/cleanup', method: 'POST', name: 'cleanup' }],
      datasources: [],
    }),
    getResourceFile: async (id) => ({
      resource: {
        id,
        name: 'cleanup',
        method: 'POST',
        path: '/cleanup',
        script: 'db.delete("DELETE FROM tmp_table"); return { ok: true };',
        parameters: [],
      },
    }),
    invokeRuntimeEndpoint: async () => {
      cleanupCalls += 1;
      return { ok: true, httpStatus: 200, latencyMs: 1, isJson: true, data: { returnCode: 1, returnData: {} } };
    },
  };
  const cleanupCode = `
    async function performAction() {
      try {
        await DfApp.plugin.request({ url: '/_mcp_selftest/cleanup?bypass=1#frag', method: 'POST', data: {} });
      } catch (e) {}
      return { result: {}, errorMsg: '', status: 'success' };
    }
  `;
  const rCleanup = await runPluginSimulation(
    { code: cleanupCode, chaJianPzJson: pzJson, scenarios: ['ok'], mode: 'live_magic_readonly', magicClient: queryBypassMagicClient },
    tokenStore
  );
  assert.equal(cleanupCalls, 0, 'Query-string bypass on /_mcp_selftest/cleanup?bypass=1 must NEVER execute');
  assert.equal(rCleanup.ok, false);
  assert.equal(rCleanup.verification_hash, null);
  assert.match(rCleanup.scenarios[0].failures.join(' '), /LIVE_MAGIC_DANGEROUS_WRITE_BLOCKED/);

  // P2-b: Legitimate non-isolated readonly URL '/biz/query?id=1' matches resource tree and forwards id=1 to downstream fetch
  const capturedFetchUrls = [];
  const realEnvCfg = resolveEnvConfig({
    alias: 'unit_p2q',
    magicBaseUrl: 'http://unit.local:9059/magic/web',
    magicRuntimeBaseUrl: 'http://unit.local:9059',
  });
  const realClientWithMockFetch = new MagicApiClient(realEnvCfg, {
    fetcher: async (url) => {
      capturedFetchUrls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        text: async () => JSON.stringify({ returnCode: 1, returnData: { pass: true, queriedUrl: String(url) } }),
      };
    },
  });
  // Override management tree/file methods while keeping real invokeRuntimeEndpoint + fetcher intact
  realClientWithMockFetch.getResourceTree = async () => ({
    groups: [],
    apis: [{ id: 'API_QRY', fullPath: '/biz/query', method: 'GET', name: 'bizQuery' }],
    datasources: [],
  });
  realClientWithMockFetch.getResourceFile = async (id) => ({
    resource: { id, name: 'bizQuery', method: 'GET', path: '/query', script: 'return db.select("SELECT 1 WHERE id = #{id}");', parameters: [] },
  });

  const queryForwardCode = `
    async function performAction() {
      const data = await DfApp.plugin.request({ url: '/biz/query?id=1#section', method: 'GET', params: { page: '2' } });
      return { result: data, errorMsg: '', status: 'success' };
    }
  `;
  const rQuery = await runPluginSimulation(
    {
      code: queryForwardCode,
      chaJianPzJson: pzJson,
      scenarios: ['ok'],
      mode: 'live_magic_readonly',
      magicClient: realClientWithMockFetch,
    },
    tokenStore
  );
  assert.equal(rQuery.ok, true, JSON.stringify(rQuery, null, 2));
  assert.equal(capturedFetchUrls.length, 1);
  assert.equal(capturedFetchUrls[0], 'http://unit.local:9059/biz/query?id=1&page=2');
  const parsedCheck = parseAndValidateSafeMagicPath('/api/df-oapi/biz/query?id=1&mode=fast#top', { stripApiPrefix: true });
  assert.deepEqual(parsedCheck, { cleanPath: '/biz/query', embeddedQuery: { id: '1', mode: 'fast' } });
});
