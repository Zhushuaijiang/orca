import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runBrowserVerification } from '../scripts/lib/browser_verify.mjs';
import { SecurityTokenStore } from '../scripts/lib/confirm_tokens.mjs';
import {
  clearSessionEnvRegistry,
  listSessionEnvAliases,
  loadEnvDocIntoSession,
  redactSecrets,
  resolveEnvConfig,
} from '../scripts/lib/env_config.mjs';
import {
  loadHospitalEnvDoc,
  MAX_ENV_DOC_BYTES,
  parseHospitalEnvDoc,
  readEnvDocSafely,
} from '../scripts/lib/env_doc_loader.mjs';
import {
  detectDangerousMagicWrite,
  isIsolatedSelfTestPath,
  MagicApiClient,
  parseAndValidateSafeMagicPath,
} from '../scripts/lib/magic_client.mjs';
import { runPluginSimulation } from '../scripts/lib/sandbox_vm.mjs';
import { scaffoldPlugin } from '../scripts/lib/scaffold.mjs';
import { dispatchToolCall, TOOL_DEFINITIONS } from '../scripts/lib/tools.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MCP_SERVER_PATH = path.resolve(__dirname, '..', 'scripts', 'mcp_server.mjs');

function makeSafeTempDir(prefix = 'his-plugin-envdoc-') {
  // On macOS os.tmpdir() points to /var/folders (which is under blocked /private/var).
  // Use /tmp (resolves to /private/tmp, outside sensitive /private/var) on POSIX.
  const base = process.platform === 'win32' ? os.tmpdir() : '/tmp';
  return fs.mkdtempSync(path.join(base, prefix));
}

test('E1. Multi-format parser: Markdown tables (bold/backticks/links/<br>), lists, section scoping, defaults, URL normalization & credential stripping', () => {
  // 1) Realistic DFHIS 4-col Markdown table (152/199 style) with non-HIS services that MUST stay isolated
  const tableMd = `# 某示范医院测试环境信息

## 服务器信息
| 服务名称 | 地址 | 账号 | 密码 |
| --- | --- | --- | --- |
| nacos地址 | [http://10.99.1.14:8848/nacos](http://10.99.1.14:8848/nacos) | nacos | MockNacosSecret#1 |
| postgresql地址 | 10.99.1.11:5432 | df\\_zhushuju | MockPgSecret#2 |
| loki地址 | [http://10.99.1.10:3000](http://10.99.1.10:3000) | admin | MockLokiSecret#3 |
| skywalking地址 | [http://10.99.1.15:28080](http://10.99.1.15:28080) | sw | MockSwSecret#4 |
| ToDesk远控 | 123456789 | todesk | MockToDeskSecret#5 |
| SSH跳板机 | 10.99.1.20:22 | root | MockSshSecret#6 |
| **网关地址** | [http://10.99.1.151:](http://10.99.1.151:)9000 | | |
| **主应用地址** | \`http://10.99.1.151:8015/#/login\` | \`his_tester\` | \`MockHisPass!2026\` |
| **OAPI MagicAPI** | [http://10.99.1.151:9059/magic/web/index.html](http://10.99.1.151:9059/magic/web/index.html) | \`magic_admin\` | \`MockMagicPass!2026\` |
`;

  const p1 = parseHospitalEnvDoc(tableMd, { fileName: '示范医院152环境信息.md' });
  assert.equal(p1.alias, '示范医院152');
  assert.equal(p1.gatewayUrl, 'http://10.99.1.151:9000');
  assert.equal(p1.portalUrl, 'http://10.99.1.151:8015');
  assert.equal(p1.magicBaseUrl, 'http://10.99.1.151:9059/magic/web');
  assert.equal(p1.magicRuntimeBaseUrl, 'http://10.99.1.151:9059');
  assert.equal(p1.yuanQuId, '1');
  assert.equal(p1.yingYongId, '00');
  assert.equal(p1.hisAuth.username, 'his_tester');
  assert.equal(p1.hisAuth.password, 'MockHisPass!2026');
  assert.equal(p1.magicAuth.username, 'magic_admin');
  assert.equal(p1.magicAuth.password, 'MockMagicPass!2026');

  // 2) Section-scoped lists, mixed Chinese/English colons, combined `user / pass`, `<br>` cells, explicit yuanQuId/yingYongId
  const sectionMd = `# 华东示例医院环境

## PostgreSQL 数据库
- 地址：10.88.0.11:5432
- 账号：pg_admin
- 密码：MockPgMustNotBleed#99

## Nacos 配置中心
- 账号/密码：nacos_user / MockNacosMustNotBleed#99

## ToDesk 远控
- 密码：MockToDeskMustNotBleed#99

## SSH 服务器
- 账号：root
- 密码：MockSshMustNotBleed#99

## HIS
### 门户/网关
- 门户地址：http://main.his.com:8015/#/login
- 网关地址：http://api.his.com:9000/login
* **账号/密码**：\`doc_admin\` / \`HisSectionPass#2026\`
- 院区ID：3
- 应用号：040101

### 9059 MagicAPI / 开放平台
1. 地址: http://10.88.0.20:9059
2. 用户名: oapi_dev
3. 口令: MagicSectionPass#2026
`;

  const p2 = parseHospitalEnvDoc(sectionMd, { fileName: 'env.md' });
  assert.equal(p2.alias, '华东示例医院');
  assert.equal(p2.portalUrl, 'http://main.his.com:8015');
  assert.equal(p2.gatewayUrl, 'http://api.his.com:9000');
  assert.equal(p2.magicBaseUrl, 'http://10.88.0.20:9059/magic/web');
  assert.equal(p2.magicRuntimeBaseUrl, 'http://10.88.0.20:9059');
  assert.equal(p2.hisAuth.username, 'doc_admin');
  assert.equal(p2.hisAuth.password, 'HisSectionPass#2026');
  assert.equal(p2.magicAuth.username, 'oapi_dev');
  assert.equal(p2.magicAuth.password, 'MagicSectionPass#2026');
  assert.equal(p2.yuanQuId, '3');
  assert.equal(p2.yingYongId, '040101');

  // 3) `<br>` multi-line table cell & 2-col KV table + URL embedded credentials stripped
  const brAndEmbeddedCredMd = `
## HIS
| 配置项 | 值 |
| --- | --- |
| 地址 | http://main.his.com/#/login<br>http://api.his.com:9000 |
| 账号/密码 | br_user / BrHisSecret#2026 |

## MagicAPI
| 名称 | 地址 | 账号/密码 |
| --- | --- | --- |
| jd-api | http://magic_u:EmbeddedUrlSecret#88@10.77.0.5:9059/df-oapi/magic/web/index.html | 账号：jd_admin<br>密码：BrMagicSecret#2026 |
`;
  const p3 = parseHospitalEnvDoc(brAndEmbeddedCredMd, { fileName: 'br_demo.md' });
  assert.equal(p3.portalUrl, 'http://main.his.com');
  assert.equal(p3.gatewayUrl, 'http://api.his.com:9000');
  assert.equal(p3.magicBaseUrl, 'http://10.77.0.5:9059/df-oapi/magic/web');
  assert.doesNotMatch(p3.magicBaseUrl, /EmbeddedUrlSecret|magic_u/);
  assert.ok(p3._secrets.includes('EmbeddedUrlSecret#88'));
  assert.ok(p3.warnings.some((w) => /内嵌凭据/.test(w)));
  assert.equal(p3.hisAuth.username, 'br_user');
  assert.equal(p3.hisAuth.password, 'BrHisSecret#2026');
  assert.equal(p3.magicAuth.username, 'jd_admin');
  assert.equal(p3.magicAuth.password, 'BrMagicSecret#2026');

  // 4) Pure `.env` format
  const envText = `
# hospital .env
export HIS_GATEWAY_URL="http://10.66.0.1:9000/"
HIS_PORTAL_URL='http://10.66.0.1:8015/#/login'
HIS_USERNAME=env_his_user
HIS_PASSWORD=EnvHisSecret#2026
MAGIC_BASE_URL=http://10.66.0.1:9059
MAGIC_USERNAME=env_magic_user
MAGIC_PASSWORD=EnvMagicSecret#2026
HIS_YUANQU_ID=2
HIS_YINGYONG_ID=04
PG_PASSWORD=PgEnvMustBeIgnored#99
`;
  const p4 = parseHospitalEnvDoc(envText, { fileName: '.env' });
  assert.equal(p4.alias, 'his_10_66_0_1');
  assert.equal(p4.gatewayUrl, 'http://10.66.0.1:9000');
  assert.equal(p4.portalUrl, 'http://10.66.0.1:8015');
  assert.equal(p4.magicBaseUrl, 'http://10.66.0.1:9059/magic/web');
  assert.equal(p4.hisAuth.username, 'env_his_user');
  assert.equal(p4.hisAuth.password, 'EnvHisSecret#2026');
  assert.equal(p4.magicAuth.username, 'env_magic_user');
  assert.equal(p4.magicAuth.password, 'EnvMagicSecret#2026');
  assert.equal(p4.yuanQuId, '2');
  assert.equal(p4.yingYongId, '04');

  // 5) Section isolation negative test: doc with ONLY PG/Nacos/ToDesk/SSH must NEVER bleed into HIS/Magic
  const onlyInfraMd = `# 运维信息
## PostgreSQL
- 地址：http://10.1.1.1:5432
- 账号：postgres
- 密码：OnlyPgSecret#123

## Nacos
- 地址：http://10.1.1.2:8848/nacos
- 账号：nacos
- 密码：OnlyNacosSecret#123

## ToDesk
- 密码：OnlyToDeskSecret#123
`;
  const pInfra = parseHospitalEnvDoc(onlyInfraMd);
  assert.equal(pInfra.gatewayUrl, '');
  assert.equal(pInfra.magicBaseUrl, '');
  assert.equal(pInfra.hisAuth.hasCredentials, false);
  assert.equal(pInfra.magicAuth.hasCredentials, false);
});

test('E2. Deprecated UNIVERSAL_PWD / 万能密码 is explicitly ignored across .env, tables, and lists', () => {
  const mdWithUniversal = `# 万能密码负向测试
## HIS
- 网关地址：http://10.55.0.1:9000
- 账号：tester
- 万能密码：ForbiddenUniversal#111
- 通用密码：ForbiddenCommon#222

| 项目 | 值 |
| --- | --- |
| 万能密码 | ForbiddenTableUniversal#333 |

UNIVERSAL_PWD=ForbiddenEnvUniversal#444
HIS_UNIVERSAL_PWD=ForbiddenHisEnvUniversal#555
`;
  const parsed = parseHospitalEnvDoc(mdWithUniversal);
  assert.equal(parsed.gatewayUrl, 'http://10.55.0.1:9000');
  assert.equal(parsed.hisAuth.username, 'tester');
  assert.equal(parsed.hisAuth.password, '');
  assert.equal(parsed.hisAuth.hasCredentials, false);
  assert.ok(parsed.warnings.some((w) => /UNIVERSAL_PWD|万能密码/.test(w)));
  assert.ok(parsed.ignoredFields.length > 0);
});

test('E3. Security guards: traversal, symlinks, parent symlink escape, sensitive dirs, extensions, 512 KiB cap, binary NUL, and macOS Containers allow', () => {
  const tmpRoot = makeSafeTempDir('his-plugin-secguard-');
  const fakeHome = path.join(tmpRoot, 'home');
  const sshDir = path.join(fakeHome, '.ssh');
  const keychainsDir = path.join(fakeHome, 'Library', 'Keychains');
  const wechatDir = path.join(fakeHome, 'Library', 'Containers', 'com.tencent.xinWeChat', 'Data');
  fs.mkdirSync(sshDir, { recursive: true });
  fs.mkdirSync(keychainsDir, { recursive: true });
  fs.mkdirSync(wechatDir, { recursive: true });

  try {
    const validMd = path.join(tmpRoot, 'hosp.md');
    const validDotEnv = path.join(tmpRoot, '.env');
    const validTxt = path.join(tmpRoot, 'hosp.TXT');
    const validContent = '## HIS\n- 网关地址：http://10.20.0.1:9000\n- 账号/密码：u1 / ValidSec#2026\n';
    fs.writeFileSync(validMd, validContent, 'utf8');
    fs.writeFileSync(validDotEnv, 'HIS_GATEWAY_URL=http://10.20.0.1:9000\n', 'utf8');
    fs.writeFileSync(validTxt, validContent, 'utf8');

    // Valid files accepted (.md, .TXT, bare .env, and macOS ~/Library/Containers/... download)
    assert.ok(readEnvDocSafely(validMd, { homedir: fakeHome }).text.includes('10.20.0.1'));
    assert.ok(readEnvDocSafely(validDotEnv, { homedir: fakeHome }).text.includes('10.20.0.1'));
    assert.ok(readEnvDocSafely(validTxt, { homedir: fakeHome }).text.includes('10.20.0.1'));
    const wechatDoc = path.join(wechatDir, '医院环境信息.md');
    fs.writeFileSync(wechatDoc, validContent, 'utf8');
    assert.ok(
      readEnvDocSafely('~/Library/Containers/com.tencent.xinWeChat/Data/医院环境信息.md', { homedir: fakeHome }).text.includes('10.20.0.1')
    );

    // 1) Invalid path inputs (empty, non-string, NUL, trailing dot, ADS leaf & parent, ~otheruser, Windows device/UNC paths)
    const invalidPaths = [
      '',
      '   ',
      null,
      123,
      `${validMd}\0.txt`,
      `${tmpRoot}/a.md.`,
      `${tmpRoot}/a.md::$DATA`,
      `${tmpRoot}/dir:ads/a.md`,
      'C:\\temp\\dir:stream\\a.md',
      '~root/a.md',
      '\\\\?\\C:\\Windows\\win.md',
      '\\\\.\\C:\\Windows\\win.md',
      '\\\\?\\C:\\ProgramData\\a.md',
      '//?/C:/Windows/win.md',
      '\\\\evil-server\\share\\a.md',
    ];
    for (const bad of invalidPaths) {
      assert.throws(
        () => readEnvDocSafely(bad, { homedir: fakeHome }),
        (err) => err.code === 'ENV_DOC_INVALID_PATH',
        `Expected ENV_DOC_INVALID_PATH for: ${String(bad)}`
      );
    }

    // 2) Path traversal
    for (const trav of ['../etc/passwd', `${tmpRoot}/../etc/hosts.md`, 'a/../../secret.md']) {
      assert.throws(() => readEnvDocSafely(trav, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_PATH_TRAVERSAL_BLOCKED');
    }

    // 3) Direct symlink file blocked by lstat
    const fileLink = path.join(tmpRoot, 'link.md');
    fs.symlinkSync(validMd, fileLink);
    assert.throws(() => readEnvDocSafely(fileLink, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_SYMLINK_BLOCKED');

    // 4) Parent directory symlink escape to /etc and ~/.ssh blocked
    const evilEtcLink = path.join(tmpRoot, 'evil_etc');
    fs.symlinkSync('/etc', evilEtcLink);
    assert.throws(
      () => readEnvDocSafely(path.join(evilEtcLink, 'hosts.md'), { homedir: fakeHome }),
      (err) => err.code === 'ENV_DOC_SENSITIVE_PATH_BLOCKED'
    );

    const sshSecretMd = path.join(sshDir, 'notes.md');
    fs.writeFileSync(sshSecretMd, validContent, 'utf8');
    const evilSshLink = path.join(tmpRoot, 'evil_ssh');
    fs.symlinkSync(sshDir, evilSshLink);
    assert.throws(
      () => readEnvDocSafely(path.join(evilSshLink, 'notes.md'), { homedir: fakeHome }),
      (err) => err.code === 'ENV_DOC_SENSITIVE_PATH_BLOCKED'
    );

    // 5) Directories rejected (both no-ext and .md-named dir)
    const subDir = path.join(tmpRoot, 'a_dir');
    const mdDir = path.join(tmpRoot, 'dir_as.md');
    fs.mkdirSync(subDir);
    fs.mkdirSync(mdDir);
    assert.throws(() => readEnvDocSafely(subDir, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_NOT_REGULAR_FILE');
    assert.throws(() => readEnvDocSafely(mdDir, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_NOT_REGULAR_FILE');

    // 6) Non-whitelisted extensions rejected
    for (const name of ['environments.json', 'script.js', 'run.sh', 'cert.pem', 'priv.key', 'noext']) {
      const p = path.join(tmpRoot, name);
      fs.writeFileSync(p, 'hello', 'utf8');
      assert.throws(() => readEnvDocSafely(p, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_UNSUPPORTED_EXTENSION');
    }

    // 7) All sensitive system & user directories hard-denied
    const sensitivePaths = [
      '/etc/hosts.md',
      '/private/etc/hosts.md',
      '/var/log/a.md',
      '/private/var/log/a.md',
      '/System/Library/a.md',
      '/Library/Preferences/a.md',
      '/proc/self/environ.md',
      '/sys/kernel/a.md',
      '/dev/null.md',
      '/root/a.md',
      '~/.ssh/a.md',
      '~/.aws/credentials.md',
      '~/.gnupg/a.md',
      '~/.kube/config.md',
      '~/.docker/config.md',
      '~/Library/Keychains/login.md',
      'C:\\Windows\\win.md',
      'C:\\ProgramData\\cfg.md',
    ];
    for (const sp of sensitivePaths) {
      assert.throws(
        () => readEnvDocSafely(sp, { homedir: fakeHome }),
        (err) => err.code === 'ENV_DOC_SENSITIVE_PATH_BLOCKED',
        `Expected sensitive path to be blocked: ${sp}`
      );
    }

    // 8) File > 512 KiB hard-denied
    const bigFile = path.join(tmpRoot, 'huge.md');
    fs.writeFileSync(bigFile, 'a'.repeat(MAX_ENV_DOC_BYTES + 10), 'utf8');
    assert.throws(() => readEnvDocSafely(bigFile, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_TOO_LARGE');

    // 9) Binary file with NUL byte rejected
    const binFile = path.join(tmpRoot, 'binary.md');
    fs.writeFileSync(binFile, Buffer.from([0x23, 0x20, 0x00, 0x61, 0x62]));
    assert.throws(() => readEnvDocSafely(binFile, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_BINARY_CONTENT');

    // 10) Doc with no HIS/Magic endpoints fails closed
    const emptyEndpointsFile = path.join(tmpRoot, 'only_pg.md');
    fs.writeFileSync(emptyEndpointsFile, '## PostgreSQL\n- 账号：pg\n- 密码：pg123\n', 'utf8');
    assert.throws(() => loadHospitalEnvDoc(emptyEndpointsFile, { homedir: fakeHome }), (err) => err.code === 'ENV_DOC_NO_ENDPOINTS_FOUND');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('E4. Zero persistence, zero leakage, global redactSecrets (preserving 20000), atomic overwrite, priority order & child process memory destruction', async () => {
  const tmpRoot = makeSafeTempDir('his-plugin-session-');
  const fakeHome = path.join(tmpRoot, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  clearSessionEnvRegistry();

  try {
    const docV1 = path.join(tmpRoot, 'hosp_v1.md');
    const docV2 = path.join(tmpRoot, 'hosp_v2.md');
    const docShortNum = path.join(tmpRoot, 'hosp_num.md');

    fs.writeFileSync(
      docV1,
      `# 医院A环境
## HIS
- 网关地址：http://10.10.1.1:9000
- 账号/密码：user_v1 / SuperSecretV1!2026
## MagicAPI
- 地址：http://10.10.1.1:9059/magic/web
- 账号/密码：magic_v1 / MagicSecretV1!2026
`,
      'utf8'
    );
    fs.writeFileSync(
      docV2,
      `# 医院A环境V2
## HIS
- 网关地址：http://10.10.2.2:9000
- 账号/密码：user_v2 / SuperSecretV2!2026
## MagicAPI
- 地址：http://10.10.2.2:9059/magic/web
- 账号/密码：magic_v2 / MagicSecretV2!2026
`,
      'utf8'
    );
    fs.writeFileSync(
      docShortNum,
      `## HIS
- 网关地址：http://10.10.3.3:9000
- 账号/密码：short_u / 20000
`,
      'utf8'
    );

    // 1) Load V1 via tool -> pure redacted summary, 0 plaintext secrets, environments.json untouched
    const sum1 = await dispatchToolCall('his_plugin_load_env_doc', { filePath: docV1, alias: 'hosp_a' }, { homedir: fakeHome });
    assert.equal(sum1.ok, true);
    assert.equal(sum1.alias, 'hosp_a');
    assert.equal(sum1.gatewayUrl, 'http://10.10.1.1:9000');
    assert.equal(sum1.magicBaseUrl, 'http://10.10.1.1:9059/magic/web');
    assert.equal(sum1.yuanQuId, '1');
    assert.equal(sum1.yingYongId, '00');
    assert.equal(sum1.hasHisCredentials, true);
    assert.equal(sum1.hasMagicCredentials, true);
    assert.equal(sum1.inMemoryOnly, true);
    const sum1Json = JSON.stringify(sum1);
    assert.doesNotMatch(sum1Json, /SuperSecretV1!2026|MagicSecretV1!2026/);
    assert.equal(fs.existsSync(path.join(fakeHome, '.config', 'his-plugin-dev', 'environments.json')), false);

    // Global redactSecrets automatically scrubs loaded high-entropy secrets even with no extraSecrets arg
    const scrubbedMsg = redactSecrets('login failed using SuperSecretV1!2026 and MagicSecretV1!2026');
    assert.doesNotMatch(scrubbedMsg, /SuperSecretV1!2026|MagicSecretV1!2026/);

    // 2) Short numeric password ("20000") must NOT corrupt timeout="20000" or IDs
    await dispatchToolCall('his_plugin_load_env_doc', { filePath: docShortNum, alias: 'hosp_num' }, { homedir: fakeHome });
    const numCheck = redactSecrets({
      chaJianPz: '{"timeout":"20000","interruptType":"1"}',
      chaJianId: '262820000123',
      password: '20000',
    });
    assert.equal(numCheck.chaJianPz, '{"timeout":"20000","interruptType":"1"}');
    assert.equal(numCheck.chaJianId, '262820000123');
    assert.equal(numCheck.password, '[REDACTED]');

    // 3) Atomic overwrite of same alias updates config & refreshes redaction set
    const sum2 = await dispatchToolCall('his_plugin_load_env_doc', { filePath: docV2, alias: 'hosp_a' }, { homedir: fakeHome });
    assert.equal(sum2.gatewayUrl, 'http://10.10.2.2:9000');
    const resolvedOverwrite = resolveEnvConfig('hosp_a', { env: {} });
    assert.equal(resolvedOverwrite.gatewayUrl, 'http://10.10.2.2:9000');
    assert.equal(resolvedOverwrite.hisAuth.password, 'SuperSecretV2!2026');
    assert.doesNotMatch(redactSecrets('oops SuperSecretV2!2026'), /SuperSecretV2!2026/);

    // 4) Resolution priority: explicit envDocPath > session memory > environments.json + process.env
    const legacyConfigPath = path.join(tmpRoot, 'legacy_envs.json');
    fs.writeFileSync(
      legacyConfigPath,
      JSON.stringify({ environments: { hosp_a: { gatewayUrl: 'http://10.99.9.9:9000', yuanQuId: '9' } } }),
      'utf8'
    );
    const legacyEnv = {
      HIS_HOSP_A_USERNAME: 'legacy_user',
      HIS_HOSP_A_PASSWORD: 'LegacyEnvSecret#99',
    };
    // Session memory beats legacy env + environments.json
    const fromSession = resolveEnvConfig('hosp_a', { env: legacyEnv, configPath: legacyConfigPath });
    assert.equal(fromSession.configSource, 'session_memory');
    assert.equal(fromSession.gatewayUrl, 'http://10.10.2.2:9000');
    assert.equal(fromSession.hisAuth.password, 'SuperSecretV2!2026');

    // Explicit envDocPath beats session memory
    const fromExplicitDoc = resolveEnvConfig('hosp_a', {
      env: legacyEnv,
      configPath: legacyConfigPath,
      envDocPath: docV1,
      homedir: fakeHome,
    });
    assert.equal(fromExplicitDoc.configSource, 'env_doc_path');
    assert.equal(fromExplicitDoc.gatewayUrl, 'http://10.10.1.1:9000');
    assert.equal(fromExplicitDoc.hisAuth.password, 'SuperSecretV1!2026');

    // Runtime object `{ envDocPath, alias }` compatibility also works
    const fromObjDoc = resolveEnvConfig(
      { envDocPath: docV2, alias: 'obj_alias' },
      { env: {}, homedir: fakeHome }
    );
    assert.equal(fromObjDoc.alias, 'obj_alias');
    assert.equal(fromObjDoc.gatewayUrl, 'http://10.10.2.2:9000');

    // Legacy backward compatibility when alias NOT in session memory
    const legacyEnvFile = path.join(tmpRoot, 'legacy.env');
    fs.writeFileSync(legacyEnvFile, 'HIS_LEGACY_ONLY_USERNAME=leg_u\nHIS_LEGACY_ONLY_PASSWORD=LegFileSecret#77\n', 'utf8');
    fs.writeFileSync(
      legacyConfigPath,
      JSON.stringify({ environments: { legacy_only: { gatewayUrl: 'http://10.88.8.8:9000', yuanQuId: '5' } } }),
      'utf8'
    );
    const fromLegacy = resolveEnvConfig('legacy_only', {
      env: { HIS_PLUGIN_DEV_ENV_FILE: legacyEnvFile },
      configPath: legacyConfigPath,
    });
    assert.equal(fromLegacy.gatewayUrl, 'http://10.88.8.8:9000');
    assert.equal(fromLegacy.yuanQuId, '5');
    assert.equal(fromLegacy.hisAuth.username, 'leg_u');
    assert.equal(fromLegacy.hisAuth.password, 'LegFileSecret#77');

    // 5) Flat JSON Schema verification across ALL 15 tools (WorkBuddy/Cursor/Qoder/OpenAI/Gemini compatibility)
    for (const tool of TOOL_DEFINITIONS) {
      const props = tool.inputSchema?.properties || {};
      assert.equal(tool.inputSchema?.oneOf, undefined, `${tool.name} must not use top-level oneOf`);
      for (const [k, schema] of Object.entries(props)) {
        assert.equal(schema.oneOf, undefined, `${tool.name}.${k} must not use oneOf`);
        assert.equal(schema.anyOf, undefined, `${tool.name}.${k} must not use anyOf`);
        assert.equal(Array.isArray(schema.type), false, `${tool.name}.${k} must not use union array type`);
      }
    }

    // 6) Subprocess lifecycle test: loaded alias lives ONLY in child RAM and vanishes after child exits
    const cleanSubEnv = { PATH: process.env.PATH || '', HOME: fakeHome };
    const reqs1 = [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'his_plugin_load_env_doc', arguments: { filePath: docV1, alias: 'ephemeral_152' } } },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'his_plugin_diagnose_env', arguments: {} } },
    ];
    const p1 = spawnSync(process.execPath, [MCP_SERVER_PATH], {
      input: reqs1.map((r) => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8',
      env: cleanSubEnv,
      timeout: 10000,
    });
    assert.equal(p1.status, 0, p1.stderr);
    assert.doesNotMatch(p1.stdout + p1.stderr, /SuperSecretV1!2026|MagicSecretV1!2026/);
    const out1 = p1.stdout.trim().split('\n').map((l) => JSON.parse(l));
    const loadRes = JSON.parse(out1[0].result.content[0].text);
    const diagRes1 = JSON.parse(out1[1].result.content[0].text);
    assert.equal(loadRes.ok, true);
    assert.equal(loadRes.alias, 'ephemeral_152');
    assert.deepEqual(diagRes1.loadedSessionAliases, ['ephemeral_152']);

    // Start brand-new child process -> memory MUST be empty & zero config files created
    const reqs2 = [
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'his_plugin_diagnose_env', arguments: {} } },
    ];
    const p2 = spawnSync(process.execPath, [MCP_SERVER_PATH], {
      input: reqs2.map((r) => JSON.stringify(r)).join('\n') + '\n',
      encoding: 'utf8',
      env: cleanSubEnv,
      timeout: 10000,
    });
    assert.equal(p2.status, 0, p2.stderr);
    const diagRes2 = JSON.parse(JSON.parse(p2.stdout.trim()).result.content[0].text);
    assert.deepEqual(diagRes2.loadedSessionAliases, []);
    assert.equal(fs.existsSync(path.join(fakeHome, '.config', 'his-plugin-dev', 'environments.json')), false);
  } finally {
    clearSessionEnvRegistry();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('E5. R3 P2 MagicAPI path hardening: decoded cur builds cleanPath & matrix params ";" hard-blocked with 0 side effects', async () => {
  // 1) Decoded `cur` builds `cleanPath`, closing raw-vs-decoded divergence
  assert.deepEqual(parseAndValidateSafeMagicPath('/_mcp_selftest/%63leanup'), {
    cleanPath: '/_mcp_selftest/cleanup',
    embeddedQuery: {},
  });
  assert.deepEqual(parseAndValidateSafeMagicPath('/%61pi/df-oapi/%62iz/query?k=1', { stripApiPrefix: true }), {
    cleanPath: '/biz/query',
    embeddedQuery: { k: '1' },
  });
  const encodedDangerous = parseAndValidateSafeMagicPath('/shou%46ei/pay');
  assert.equal(encodedDangerous.cleanPath, '/shouFei/pay');
  assert.equal(detectDangerousMagicWrite({ apiPath: encodedDangerous.cleanPath }).blocked, true);

  // 2) Matrix parameters ";" (raw & encoded) hard-blocked across parser, isIsolatedSelfTestPath, smoke_test & live_magic_readonly
  const matrixPayloads = [
    '/_mcp_selftest/;a=1/..',
    '/api;jsessionid=1/x',
    '/_mcp_selftest/echo;v=1',
    '/_mcp_selftest/%3ba=1/x',
    '/_mcp_selftest/%253ba=1/x',
  ];
  for (const mp of matrixPayloads) {
    assert.throws(
      () => parseAndValidateSafeMagicPath(mp, { stripApiPrefix: true }),
      (err) => err.code === 'MAGIC_PATH_TRAVERSAL_BLOCKED',
      `Matrix param must be blocked: ${mp}`
    );
    assert.equal(isIsolatedSelfTestPath(mp), false, `isIsolatedSelfTestPath must return false for ${mp}`);
  }

  let runtimeCalls = 0;
  const mockMagicClient = {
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
      runtimeCalls += 1;
      return { ok: true, httpStatus: 200, latencyMs: 1, isJson: true, data: { returnCode: 1, returnData: {} } };
    },
  };
  const smokeEnvCfg = {
    alias: 'unit_r3p2',
    magicBaseUrl: 'http://unit.local:9059/magic/web',
    magicRuntimeBaseUrl: 'http://unit.local:9059',
    magicAuth: { hasCredentials: false },
    _secrets: [],
  };
  const tokenStore = new SecurityTokenStore();
  const pzJson = JSON.stringify({ timeout: '20000', interruptType: '1', failOpen: true });

  for (const mp of matrixPayloads) {
    await assert.rejects(
      () =>
        dispatchToolCall(
          'his_magic_smoke_test',
          { env: 'unit_r3p2', path: mp, method: 'POST' },
          { envCfg: smokeEnvCfg, magicClient: mockMagicClient, tokenStore }
        ),
      (err) => err.code === 'SMOKE_TEST_PATH_TRAVERSAL_BLOCKED'
    );

    const matrixCode = `
      async function performAction() {
        try { await DfApp.plugin.request({ url: ${JSON.stringify(mp)}, method: 'POST', data: {} }); } catch (e) {}
        return { result: {}, errorMsg: '', status: 'success' };
      }
    `;
    const simRes = await runPluginSimulation(
      { code: matrixCode, chaJianPzJson: pzJson, scenarios: ['ok'], mode: 'live_magic_readonly', magicClient: mockMagicClient },
      tokenStore
    );
    assert.equal(simRes.ok, false);
    assert.equal(simRes.verification_hash, null);
    assert.match(simRes.scenarios[0].failures.join(' '), /LIVE_MAGIC_PATH_TRAVERSAL_BLOCKED/);
  }

  // 3) Encoded segment `/_mcp_selftest/%63leanup` resolves to `/_mcp_selftest/cleanup` and catches db.delete!
  const encodedCleanupCode = `
    async function performAction() {
      try { await DfApp.plugin.request({ url: '/_mcp_selftest/%63leanup', method: 'POST', data: {} }); } catch (e) {}
      return { result: {}, errorMsg: '', status: 'success' };
    }
  `;
  const encSim = await runPluginSimulation(
    { code: encodedCleanupCode, chaJianPzJson: pzJson, scenarios: ['ok'], mode: 'live_magic_readonly', magicClient: mockMagicClient },
    tokenStore
  );
  assert.equal(encSim.ok, false);
  assert.equal(encSim.verification_hash, null);
  assert.match(encSim.scenarios[0].failures.join(' '), /LIVE_MAGIC_DANGEROUS_WRITE_BLOCKED/);
  assert.equal(runtimeCalls, 0, 'Matrix params and encoded dangerous write paths must NEVER invoke runtime endpoint');

  // 4) P2-1: Encoded API prefix followed by protocol-relative `//evil.local` or scheme must be blocked after stripApiPrefix
  for (const badEncodedPrefix of ['/%61pi/df-oapi//evil.local', '/%61pi/df-oapi/http://evil.local/x']) {
    assert.throws(
      () => parseAndValidateSafeMagicPath(badEncodedPrefix, { stripApiPrefix: true }),
      (err) => err.code === 'MAGIC_PATH_TRAVERSAL_BLOCKED',
      `Encoded prefix bypass must be blocked: ${badEncodedPrefix}`
    );
  }
});

test('E6. R1 P1-1/P1-2/P1-3 Regressions: strict excluded section lock, bare host:port non-pollution, and header-respecting multi-col tables', () => {
  clearSessionEnvRegistry();
  try {
    // ---- P1-1 Case A: ## PostgreSQL 数据库 + ### 登录账号 + 4-col table MUST NOT bleed; trailing ## HIS 系统 works ----
    const pgNestedMd = `# 章节隔离反例A
## PostgreSQL 数据库
### 登录账号
- 账号：pg_super
- 密码：PgNestedLeak#111

| 服务名称 | 地址 | 账号 | 密码 |
| --- | --- | --- | --- |
| 主库登录地址 | http://10.1.1.11:5432 | postgres | PgTableLeak#999 |

## Nacos 配置中心
- 登录地址：http://10.1.1.14:8848/nacos（账号：nacos 密码：NacosLeak#222）
- 租户ID：nacos-prod-ns

## 模拟医保
- 网关地址：http://10.1.1.99:8080

## HIS 系统
- 网关地址：http://10.2.2.2:9000
- 账号：real_his_admin
- 密码：RealHisPass#333
`;
    const rA = parseHospitalEnvDoc(pgNestedMd);
    assert.equal(rA.gatewayUrl, 'http://10.2.2.2:9000');
    assert.equal(rA.portalUrl, '');
    assert.equal(rA.tenantId, '1', 'Nacos tenantId MUST NOT pollute HIS tenantId');
    assert.equal(rA.hisAuth.username, 'real_his_admin');
    assert.equal(rA.hisAuth.password, 'RealHisPass#333');
    assert.ok(!rA._secrets.includes('PgNestedLeak#111'));
    assert.ok(!rA._secrets.includes('PgTableLeak#999'));
    assert.ok(!rA._secrets.includes('NacosLeak#222'));

    // ---- P1-1 Case B: ## 运维文档 -> ### 登录账号 stays excluded, while explicit ### HIS 系统 breaks out ----
    const opsContainerMd = `# 运维容器测试
## 运维文档
### 登录账号
- 账号：ops_user
- 密码：OpsExcluded#444

### HIS 系统
- 网关地址：http://10.3.3.3:9000
- 账号：ops_his_user
- 密码：OpsHisAllowed#555
`;
    const rB = parseHospitalEnvDoc(opsContainerMd);
    assert.equal(rB.gatewayUrl, 'http://10.3.3.3:9000');
    assert.equal(rB.hisAuth.username, 'ops_his_user');
    assert.equal(rB.hisAuth.password, 'OpsHisAllowed#555');
    assert.ok(!rB._secrets.includes('OpsExcluded#444'));

    // ---- P1-2: Bare host:port(/path) URL lines must NEVER mis-parse credentials or pollute global redactSecrets ----
    const tmpDir = makeSafeTempDir('his-plugin-p12-');
    try {
      const bareHostDoc = path.join(tmpDir, 'bare_host.md');
      fs.writeFileSync(
        bareHostDoc,
        `# 裸地址测试
## HIS
- 网关地址：192.168.1.151:9000
- 账号：bare_his_user
- 密码：BareHisSecret#2026

## 9059 MagicAPI
- 地址：192.168.1.152:9059/magic/web
- 账号：bare_magic_user
- 密码：BareMagicSecret#2026
`,
        'utf8'
      );
      const { entry, summary } = loadEnvDocIntoSession({ filePath: bareHostDoc, alias: 'bare_test' });
      assert.equal(summary.ok, true);
      assert.equal(entry.gatewayUrl, 'http://192.168.1.151:9000');
      assert.equal(entry.magicBaseUrl, 'http://192.168.1.152:9059/magic/web');
      assert.equal(entry.hisAuth.username, 'bare_his_user');
      assert.equal(entry.hisAuth.password, 'BareHisSecret#2026');
      assert.equal(entry.magicAuth.username, 'bare_magic_user');
      assert.equal(entry.magicAuth.password, 'BareMagicSecret#2026');
      // Critical: magicBaseUrl must NOT be corrupted into `http://192.168.1.152:9059/[REDACTED]`!
      assert.equal(redactSecrets(entry.magicBaseUrl), 'http://192.168.1.152:9059/magic/web');
      assert.equal(summary.magicBaseUrl, 'http://192.168.1.152:9059/magic/web');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // ---- P1-3: Tables with recognized headers & NO password/user columns must NOT read 备注/说明 columns ----
    const remarkTablesMd = `# 表头严格映射测试
| 服务名称 | 地址 | 说明 |
| --- | --- | --- |
| 网关地址 | http://10.4.4.1:9000 | 门诊/住院共用入口 |

| 服务名称 | 地址 | 账号 | 备注 |
| --- | --- | --- | --- |
| 主应用地址 | http://10.4.4.1:8015 | doc_real | 仅内网访问 |

## HIS
- 密码：RealHisAfterRemark#2026
`;
    const rC = parseHospitalEnvDoc(remarkTablesMd);
    assert.equal(rC.gatewayUrl, 'http://10.4.4.1:9000');
    assert.equal(rC.portalUrl, 'http://10.4.4.1:8015');
    assert.equal(rC.hisAuth.username, 'doc_real');
    assert.equal(rC.hisAuth.password, 'RealHisAfterRemark#2026');
    assert.ok(!rC._secrets.includes('住院共用入口'));
    assert.ok(!rC._secrets.includes('仅内网访问'));
  } finally {
    clearSessionEnvRegistry();
  }
});

test('E7. R1 P1-5 & P2-2/P2-3 Regressions: cross-hospital confirmToken replay blocked on all 3 write tools, unified hints & fresh envDocPath diagnose aliases', async () => {
  clearSessionEnvRegistry();
  const tmpDir = makeSafeTempDir('his-plugin-p15-');
  const tokenStore = new SecurityTokenStore();

  try {
    const docA = path.join(tmpDir, 'hosp_a.md');
    const docB = path.join(tmpDir, 'hosp_b.md');
    fs.writeFileSync(
      docA,
      `# 医院A
## HIS
- 网关地址：http://10.100.1.1:9000
- 院区ID：1
- 账号/密码：user_a / SecretHospA#2026
## MagicAPI
- 地址：http://10.100.1.1:9059/magic/web
- 账号/密码：magic_a / MagicHospA#2026
`,
      'utf8'
    );
    fs.writeFileSync(
      docB,
      `# 医院B
## HIS
- 网关地址：http://10.200.2.2:9000
- 院区ID：2
- 账号/密码：user_b / SecretHospB#2026
## MagicAPI
- 地址：http://10.200.2.2:9059/magic/web
- 账号/密码：magic_b / MagicHospB#2026
`,
      'utf8'
    );

    // Load Hospital A under alias `hosp`
    await dispatchToolCall('his_plugin_load_env_doc', { filePath: docA, alias: 'hosp' });

    let hospBWriteCalls = 0;
    const mockHis = {
      getChaJianPage: async () => ({
        list: [
          {
            chaJianId: 'CJ_1',
            chaJianMc: '测试插件',
            qiYongBz: 2,
            wenJianId: 'W1',
            wenJianId2: 'W2',
            maoDianCjDzList: [{ duiZhaoId: 'DZ1', maoDianId: 'MD1', qiYongBz: 1 }],
            chaJianSyFwList: [{ chaJianFwId: 'FW1', fanWeiLx: 0, qiYongBz: 1 }],
          },
        ],
      }),
      uploadOssText: async () => { hospBWriteCalls += 1; return 'OSS_X'; },
      saveChaJianList: async () => { hospBWriteCalls += 1; return ['CJ_1']; },
      saveChaJianFileList: async () => { hospBWriteCalls += 1; return 'ok'; },
      faBuCj: async () => { hospBWriteCalls += 1; return 'ok'; },
    };
    const mockMagic = {
      login: async () => ({ loggedIn: true, hasMagicToken: true, tokenMode: 'magic-token-present' }),
      getResourceTree: async () => ({
        groups: [{ id: 'G1', fullPath: '/_mcp_selftest', type: 'api' }],
        apis: [],
        datasources: [],
      }),
      saveApiEncoded: async () => { hospBWriteCalls += 1; return 'API_1'; },
      saveFolder: async () => { hospBWriteCalls += 1; return 'G1'; },
    };

    // Prepare valid verification_hash for draft deploy
    const sc = scaffoldPlugin({ archetype: 'validate', name: '跨院重放测试', maoDianDm: '2', withMagicApi: true });
    const sim = await runPluginSimulation(
      { code: sc.frontend.mainJs, chaJianPzJson: sc.frontend.chaJianPzJson, scenarios: ['ok', 'block', 'down', 'timeout'] },
      tokenStore
    );
    assert.equal(sim.ok, true);

    // Stage 1 (Hospital A): obtain confirmTokens for all 3 write tools
    const magicArgs = {
      env: 'hosp',
      operation: 'create',
      groupPath: '/_mcp_selftest',
      resourcePayload: {
        name: 'cross_hosp_echo',
        path: '/cross_hosp_echo',
        method: 'POST',
        script: 'return { ok: true, id: visitId };',
        parameters: [{ name: 'visitId', type: 'String', required: true }],
      },
    };
    const mPlanA = await dispatchToolCall('his_magic_deploy_incremental', magicArgs, { magicClient: mockMagic, tokenStore });
    assert.equal(mPlanA.phase, 'dry_run_plan');

    const draftArgs = {
      env: 'hosp',
      chaJianId: 'CJ_1',
      pluginName: '测试插件',
      code: sc.frontend.mainJs,
      chaJianPzJson: sc.frontend.chaJianPzJson,
      anchors: [{ maoDianId: 'MD1' }],
      qiYongBz: 2,
      verification_hash: sim.verification_hash,
    };
    const dPlanA = await dispatchToolCall('his_plugin_deploy_draft', draftArgs, { hisClient: mockHis, tokenStore });
    assert.equal(dPlanA.phase, 'dry_run_plan');

    const disArgs = {
      env: 'hosp',
      target: 'frontend_plugin',
      action: 'disable',
      id: 'CJ_1',
    };
    const disPlanA = await dispatchToolCall('his_plugin_disable_or_rollback', disArgs, { hisClient: mockHis, tokenStore });
    assert.equal(disPlanA.phase, 'dry_run_plan');

    // Overwrite same alias `hosp` -> now points to Hospital B!
    await dispatchToolCall('his_plugin_load_env_doc', { filePath: docB, alias: 'hosp' });

    // Stage 2 (Hospital B): replaying Hospital A confirmTokens MUST be rejected on ALL 3 write tools with 0 write calls!
    await assert.rejects(
      () => dispatchToolCall('his_magic_deploy_incremental', { ...magicArgs, confirmToken: mPlanA.confirmToken }, { magicClient: mockMagic, tokenStore }),
      (err) => err.code === 'CONFIRM_TOKEN_PAYLOAD_MISMATCH'
    );
    await assert.rejects(
      () => dispatchToolCall('his_plugin_deploy_draft', { ...draftArgs, confirmToken: dPlanA.confirmToken }, { hisClient: mockHis, tokenStore }),
      (err) => err.code === 'CONFIRM_TOKEN_PAYLOAD_MISMATCH'
    );
    await assert.rejects(
      () => dispatchToolCall('his_plugin_disable_or_rollback', { ...disArgs, confirmToken: disPlanA.confirmToken }, { hisClient: mockHis, tokenStore }),
      (err) => err.code === 'CONFIRM_TOKEN_PAYLOAD_MISMATCH'
    );
    assert.equal(hospBWriteCalls, 0, 'Cross-hospital confirmToken replay must produce ZERO writes on Hospital B');

    // ---- P2-2: Unified his_plugin_load_env_doc hints in magic_client & browser_verify ----
    const emptyCfg = resolveEnvConfig({ alias: 'missing_creds', magicBaseUrl: 'http://10.0.0.1:9059/magic/web' }, { env: {} });
    await assert.rejects(
      () => new MagicApiClient(emptyCfg).login(),
      (err) => err.code === 'MAGIC_CREDENTIALS_MISSING' && /his_plugin_load_env_doc/.test(err.message)
    );
    await assert.rejects(
      () => runBrowserVerification({ envCfg: emptyCfg, chaJianId: '1', maoDianDm: '2' }),
      (err) => err.code === 'PORTAL_URL_MISSING' && /his_plugin_load_env_doc/.test(err.message)
    );
    const portalNoCredCfg = resolveEnvConfig({ alias: 'missing_his_creds', portalUrl: 'http://10.0.0.1:8015' }, { env: {} });
    await assert.rejects(
      () => runBrowserVerification({ envCfg: portalNoCredCfg, chaJianId: '1', maoDianDm: '2' }),
      (err) => err.code === 'HIS_CREDENTIALS_MISSING' && /his_plugin_load_env_doc/.test(err.message)
    );

    // ---- P2-3: Direct his_plugin_diagnose_env({ envDocPath }) immediately reflects loaded alias in local.loadedSessionAliases ----
    clearSessionEnvRegistry();
    const diagDirect = await dispatchToolCall(
      'his_plugin_diagnose_env',
      { envDocPath: docA },
      {
        hisClient: {
          ensureBearerToken: async () => 'Bearer mock',
          getDiZhiPzList: async () => ({ list: [] }),
          getMaoDianPage: async () => ({ list: [] }),
          getChaJianFile: async () => null,
        },
        magicClient: {
          login: async () => ({ loggedIn: true, hasMagicToken: true, tokenMode: 'magic-token-present', warning: null }),
          getResourceTree: async () => ({ groups: [], apis: [], datasources: [] }),
        },
      }
    );
    assert.equal(diagDirect.ok, true);
    assert.ok(diagDirect.local.loadedSessionAliases.includes(diagDirect.env.alias), `Expected loadedSessionAliases to include ${diagDirect.env.alias}`);
  } finally {
    clearSessionEnvRegistry();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
