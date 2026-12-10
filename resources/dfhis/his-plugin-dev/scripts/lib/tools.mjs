import fs from 'node:fs';
import vm from 'node:vm';
import { assertNonDbaUserForNoLeakCheck, detectPlaywrightPath, runBrowserVerification } from './browser_verify.mjs';
import { defaultTokenStore } from './confirm_tokens.mjs';
import {
  canonicalJson,
  ensureBackupDir,
  listSessionEnvAliases,
  loadEnvDocIntoSession,
  redactSecrets,
  resolveEnvConfig,
  sha256Hex,
  writeControlledBackupFile,
} from './env_config.mjs';
import {
  comparePluginSourceConsistency,
  conCatjs,
  HisClient,
  KNOWN_ANCHOR_CONFLICT_CODES,
} from './his_client.mjs';
import {
  buildMagicOfflineIncrementalZip,
  comparableMagicResource,
  createMagicBackup,
  detectDangerousMagicWrite,
  fingerprintMagicResource,
  isIsolatedSelfTestPath,
  joinApiPath,
  MagicApiClient,
  MagicApiError,
  normalizeMagicScriptLines,
  parseAndValidateSafeMagicPath,
  validateMagicParameters,
} from './magic_client.mjs';
import { runPluginSimulation } from './sandbox_vm.mjs';
import { DFAPP_PLUGIN_44_MEMBERS, getPluginContract, scaffoldPlugin } from './scaffold.mjs';
import { runStaticLint, validateChaJianPzJson } from './static_lint.mjs';

const QI_YONG_STATUS_LABELS = {
  0: '停用',
  1: '启用',
  2: '测试中',
};

function buildDraftVisibilityNotice(qiYongBz) {
  if (Number(qiYongBz) === 2) {
    return '测试态可见性声明：qiYongBz=2（测试中）对设置了 sessionStorage.devDebug="test" 的浏览器会话及 DBA 账号均可见，普通非 DBA 医生账号默认不可见；严禁用 DBA 账号冒充普通用户验收。';
  }
  return '停用态可见性声明：qiYongBz=0（停用）对所有账号（含 devDebug="test" 与 DBA）均不可见；如需恢复测试请改用 qiYongBz=2。';
}

function diffPluginScopesOnUpdate(existingScopes, incomingScopes, effectiveId) {
  const existingList = Array.isArray(existingScopes) ? existingScopes : [];
  const tupleKey = (s) =>
    `${s.fanWeiLx ?? 0}|${String(s.zuHuId || '')}|${String(s.yuanQuId || '')}|${String(s.keShiId || '')}|${String(s.bingQuId || '')}`;
  const usedIds = new Set();
  const usedIndexes = new Set();
  const result = [];

  for (const s of incomingScopes) {
    let matchedIdx = -1;
    if (s.chaJianFwId) {
      matchedIdx = existingList.findIndex(
        (ex, idx) => !usedIndexes.has(idx) && String(ex.chaJianFwId || '') === String(s.chaJianFwId)
      );
    }
    if (matchedIdx === -1) {
      const wantKey = tupleKey(s);
      matchedIdx = existingList.findIndex((ex, idx) => !usedIndexes.has(idx) && tupleKey(ex) === wantKey);
    }

    if (matchedIdx !== -1) {
      const prev = existingList[matchedIdx];
      usedIndexes.add(matchedIdx);
      if (prev.chaJianFwId) usedIds.add(String(prev.chaJianFwId));
      result.push({
        ...prev,
        chaJianFwId: prev.chaJianFwId,
        chaJianId: effectiveId,
        fanWeiLx: s.fanWeiLx ?? prev.fanWeiLx ?? 0,
        zuHuId: s.zuHuId ?? prev.zuHuId ?? '',
        yuanQuId: s.yuanQuId ?? prev.yuanQuId ?? '',
        keShiId: s.keShiId ?? prev.keShiId ?? '',
        bingQuId: s.bingQuId ?? prev.bingQuId ?? '',
        qiYongBz: s.qiYongBz ?? prev.qiYongBz ?? 1,
        dtoState: 1,
      });
    } else {
      result.push({
        dtoState: 0,
        ...(effectiveId ? { chaJianId: effectiveId } : {}),
        fanWeiLx: s.fanWeiLx ?? 0,
        zuHuId: s.zuHuId ?? '',
        yuanQuId: s.yuanQuId ?? '',
        keShiId: s.keShiId ?? '',
        bingQuId: s.bingQuId ?? '',
        qiYongBz: s.qiYongBz ?? 1,
      });
    }
  }

  for (let idx = 0; idx < existingList.length; idx++) {
    if (!usedIndexes.has(idx)) {
      const oldScope = existingList[idx];
      if (!oldScope.chaJianFwId || !usedIds.has(String(oldScope.chaJianFwId))) {
        result.push({
          ...oldScope,
          chaJianId: oldScope.chaJianId || effectiveId,
          dtoState: 2,
        });
      }
    }
  }

  return result;
}

const ENV_PROP_SCHEMA = {
  type: 'string',
  description: '医院环境别名（由 his_plugin_load_env_doc 载入的会话别名，或既有 environments.json 别名，如 "152"/"199"）；若直接传 envDocPath 可省略',
};

const ENV_DOC_PATH_PROP_SCHEMA = {
  type: 'string',
  description: '可选：本机《XX医院环境信息.md》文件路径（仅读入内存不落盘，支持免环境变量直连）',
};

export const TOOL_DEFINITIONS = [
  // Group 1: Dual-end environment discovery & zero-env doc loader (read)
  {
    name: 'his_plugin_load_env_doc',
    description: '[read] 零环境变量直连医院：安全读取本机《XX医院环境信息.md》（或 .txt/.env），仅提取 HIS 与 9059 MagicAPI 配置存入当前 MCP 进程内存会话注册表（绝不落盘、退出销毁、严格隔离 PG/Nacos/ToDesk/SSH 区块、忽略旧万能密码），同步注册全局脱敏集并返回纯脱敏摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: '本机《XX医院环境信息.md》文件路径（仅白名单 .md/.txt/.env，硬拒符号链接与系统/用户敏感目录）' },
        alias: { type: 'string', description: '可选：医院别名（未传时自动从文件名/文档标题/主机名生成干净确定性别名）' },
      },
      required: ['filePath'],
    },
  },
  {
    name: 'his_plugin_list_anchors',
    description: '[read] 查询目标医院真实启用锚点清单（POST /gy-jichufw/sanFangCj/getMaoDianPage），自动标注已知枚举冲突码（38/65）与已绑定插件数。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        keyword: { type: 'string', description: '按锚点名称/代码/描述模糊过滤' },
        xiTongId: { type: 'string', description: '按系统 ID 过滤（如 "04"/"10"/"00"）' },
        onlyEnabled: { type: 'boolean', description: '仅返回 qiYongBz===1 的启用锚点' },
      },
    },
  },
  {
    name: 'his_plugin_list',
    description: '[read] 查询目标医院插件清单（POST /gy-jichufw/sanFangCj/getChaJianPage），输出状态（0停用/1启用/2测试中）、绑定锚点、适用院区范围与发布版本。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        keyword: { type: 'string', description: '按插件名称/ID 模糊过滤' },
        qiYongBz: { type: 'integer', enum: [0, 1, 2], description: '按启用状态过滤（0停用/1启用/2测试中）' },
      },
    },
  },
  {
    name: 'his_plugin_get_detail',
    description: '[read] 纯只读读取插件详情（/gy-jichufw/sanFangCj/getChaJianFile + OSS wenJianId/wenJianId2 + getChaJianJl + getChaJianBackup），执行 DB vs OSS 源码哈希裂脑比对（严禁调懒回填的 winbff 接口）。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        chaJianId: { type: 'string', description: '插件 ID' },
        includeSource: { type: 'boolean', description: '是否返回源码全文（默认 false，仅返回哈希与摘要）' },
      },
      required: ['chaJianId'],
    },
  },
  {
    name: 'his_magic_inspect_env',
    description: '[read] 连接目标院 :9059/magic/web（jd-api/df-oapi）登录，显式探测响应头是否下发 Magic-Token、拉取资源树（目录/接口/函数/数据源）或指定接口基线与 SHA-256。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        keyword: { type: 'string', description: '按路径或名称过滤接口/分组' },
        resourceId: { type: 'string', description: '可选：读取指定接口 ID 的完整基线与 SHA-256' },
      },
    },
  },
  // Group 2: Contract & dual-end scaffold (read)
  {
    name: 'his_plugin_get_contract',
    description: '[read] 返回本机权威契约库：44 项 DfApp.plugin 成员签名与降级写法、pluginConfig.chaJianPz 解析警示、脱敏锚点入参夹具、MagicScript 与 parameters 规范。',
    inputSchema: {
      type: 'object',
      properties: {
        pluginType: { type: 'string', enum: ['frontend_js', 'magic_script'], description: '契约类型：frontend_js 或 magic_script' },
        maoDianDm: { type: 'string', description: '可选：目标锚点代码（匹配脱敏入参夹具）' },
      },
    },
  },
  {
    name: 'his_plugin_scaffold',
    description: '[read] 按 5 种原型（validate/sync/link/reminder/extend-button）一次生成对齐契约的前端单文件 main.js + chaJianPz JSON 及配套 MagicScript + parameters 元数据。',
    inputSchema: {
      type: 'object',
      properties: {
        archetype: { type: 'string', enum: ['validate', 'sync', 'link', 'reminder', 'extend-button'] },
        name: { type: 'string', description: '插件名称' },
        maoDianDm: { type: 'string', description: '目标锚点代码' },
        withMagicApi: { type: 'boolean', description: '是否同步生成配套 MagicAPI 脚本与 parameters（默认 true）' },
        magicPath: { type: 'string', description: '配套 MagicAPI 路径（默认 /_mcp_selftest/plugin_check）' },
      },
      required: ['archetype', 'name', 'maoDianDm'],
    },
  },
  // Group 3: Static lint gate (sandbox)
  {
    name: 'his_plugin_static_lint',
    description: '[sandbox] 零副作用静态门禁：前端 7 项坑（语法/禁ESM/禁双跑IIFE/禁returnMsg/直读conFig告警/非空chaJianPzJson/performAction契约）+ MagicScript（parameters一致性/禁高危生产写）+ 双端交叉契约校验。',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: '前端插件 JS 源码' },
        chaJianPzJson: { type: 'string', description: '插件配置 JSON 字符串（必填非空 JSON Object）' },
        magicScript: { type: 'string', description: '可选：后端 MagicScript 源码' },
        magicResourceMeta: { type: 'object', description: '可选：后端 MagicAPI 元数据（groupPath/path/method/parameters）' },
      },
    },
  },
  // Group 4: Sandbox simulation & safe smoke test (sandbox)
  {
    name: 'his_plugin_simulate',
    description: '[sandbox] 基于 node:vm 的 44 成员高保真无头沙箱（支持 ok/block/down/timeout、mock/live_magic_readonly、fuJiaScripts 挂载至 sandbox.parent），全绿签发不可伪造 HMAC-SHA256 verification_hash。',
    inputSchema: {
      type: 'object',
      properties: {
        code: { type: 'string', description: '前端插件 JS 源码' },
        chaJianPzJson: { type: 'string', description: '非空 JSON Object 配置字符串' },
        maoDianDm: { type: 'string', description: '目标锚点代码' },
        scenarios: { type: 'array', items: { type: 'string', enum: ['ok', 'block', 'down', 'timeout'] } },
        mode: { type: 'string', enum: ['mock', 'live_magic_readonly'], description: '默认 mock；live_magic_readonly 允许穿透调用只读/隔离 MagicAPI' },
        env: { type: 'string', description: 'live_magic_readonly 模式下的目标测试环境别名' },
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        mockInput: { type: 'object', description: '可选：自定义脱敏入参对象' },
        mockResponses: { type: 'object', description: '可选：按场景覆盖模拟响应' },
        fuJiaScripts: { type: 'array', items: { type: 'string' }, description: '可选：预加载至 sandbox.parent 的附加脚本源码数组' },
      },
      required: ['code', 'chaJianPzJson'],
    },
  },
  {
    name: 'his_magic_smoke_test',
    description: '[sandbox] 对 :9059 运行态 MagicAPI 做安全冒烟（默认仅限只读或 /_mcp_selftest/*、/_mcp_sandbox/*，硬禁收费/发药/退费写接口及含写库 SQL 源码），自动覆盖正常/缺必填/异常类型/空值边界。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        path: { type: 'string', description: 'MagicAPI 完整运行路径（如 /_mcp_selftest/echo）' },
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'DELETE'], description: 'HTTP 方法（默认 POST）' },
        sampleInputs: { type: 'array', items: { type: 'object' }, description: '脱敏样例入参数组' },
        allowWrite: { type: 'boolean', description: '默认 false；即使为 true 仍硬禁收费/发药/退费等业务写接口' },
      },
      required: ['path'],
    },
  },
  // Group 5: Controlled incremental publish, draft deploy, disable & rollback
  {
    name: 'his_magic_deploy_incremental',
    description: '[draft_write] 两阶段 MagicAPI 增量发布（无 confirmToken 先返回 plan+token，带 token 执行）：基线 SHA-256 核对 + 0600 备份 + parameters 强校验 + UTF-8→Base64→ROT13 保存 + 整资源与规范化换行回读防假成功 + 断网交付离线增量 ZIP。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        operation: { type: 'string', enum: ['create', 'update'] },
        groupPath: { type: 'string', description: '目标目录路径（如 /_mcp_selftest）' },
        resourcePayload: { type: 'object', description: '接口定义（含 name/path/method/script/parameters，update 时含 id）' },
        expectedBaselineSha256: { type: 'string', description: 'update 时必填：写前完整资源基线 SHA-256' },
        confirmToken: { type: 'string', description: '阶段一返回的一次性确认令牌' },
        offlineOutputDir: { type: 'string', description: '可选：地址不通时输出离线 ZIP 的目录' },
        nativeFormatVerified: { type: 'boolean', description: '仅当已实证目标版本原生导出格式时设为 true，否则诚实标为源码备份包' },
      },
      required: ['operation', 'groupPath', 'resourcePayload'],
    },
  },
  {
    name: 'his_plugin_deploy_draft',
    description: '[draft_write] 两阶段前端测试态草稿发布：强验 HMAC verification_hash、硬禁 qiYongBz=1、写前拒覆写线上启用插件（支持自动建隔离测试副本）、按 4 步零脏行序（OSS→saveChaJianList→saveChaJianFileList→faBuCj）写入并三端哈希回读。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        chaJianId: { type: 'string', description: '可选：编辑既有测试/停用插件 ID（若目标 qiYongBz=1 则硬拒绝原地覆写）' },
        pluginName: { type: 'string', description: '插件名称' },
        banBen: { type: 'string', description: '插件大版本号（默认 "1.0"）' },
        chaJianMs: { type: 'string', description: '插件描述说明' },
        code: { type: 'string', description: '前端 JS 源码（不含 conCatjs 尾段）' },
        chaJianPzJson: { type: 'string', description: '非空 JSON Object 配置字符串' },
        anchors: { type: 'array', items: { type: 'object' }, description: '绑定锚点数组 [{ maoDianId, maoDianDm?, shunXuHao?, qiYongBz? }]' },
        scopes: { type: 'array', items: { type: 'object' }, description: '适用范围数组（默认公用 fanWeiLx=0）' },
        qiYongBz: { type: 'integer', description: '仅允许 2（测试中）或 0（停用），严禁 1（全院启用）' },
        verification_hash: { type: 'string', description: 'his_plugin_simulate 签发的 HMAC-SHA256 验证哈希' },
        createIsolatedCopyOnProdConflict: { type: 'boolean', description: '目标为线上启用插件(qiYongBz=1)时，是否改为新建隔离测试副本（默认 false 硬拒绝）' },
        confirmToken: { type: 'string', description: '阶段一返回的一次性确认令牌' },
      },
      required: ['pluginName', 'code', 'chaJianPzJson', 'anchors', 'verification_hash'],
    },
  },
  {
    name: 'his_plugin_disable_or_rollback',
    description: '[state_change] 两阶段原子停用与回滚：前端 disable 同步置停对照表+透传原 wenJianId2 调 faBuCj 刷新 gy_chajianjl；前端 rollback 校验 backup.chaJianId===id 与语法预检后三端同步回写；MagicAPI rollback 核对并发哈希后恢复并回读。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        target: { type: 'string', enum: ['frontend_plugin', 'magic_api'] },
        action: { type: 'string', enum: ['disable', 'rollback'] },
        id: { type: 'string', description: '插件 ID（chaJianId）或 MagicAPI 资源 ID' },
        backupRef: { type: 'string', description: 'rollback 时提供：HIS 备份 beiFenId 或本地 0600 备份 JSON 文件路径' },
        expectedCurrentSha256: { type: 'string', description: 'MagicAPI rollback 可选防并发覆盖当前远端 SHA-256' },
        confirmToken: { type: 'string', description: '阶段一返回的一次性确认令牌' },
      },
      required: ['target', 'action', 'id'],
    },
  },
  // Group 6: Environment diagnosis & real browser verification
  {
    name: 'his_plugin_diagnose_env',
    description: '[read] 纯只读零副作用诊断：无 env/envDocPath 时做本机自检（sandbox_ready/Node版本/Playwright探测）；传入 env 或 envDocPath 时全链路诊断 CDN monaco-editor/loader.js、空主键脏行与 DB/OSS 裂脑、锚点冲突与范围、:9059 与 Magic-Token 能力。',
    inputSchema: {
      type: 'object',
      properties: {
        env: { type: 'string', description: '可选：医院环境别名；与 envDocPath 均不传则执行本机体检' },
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        chaJianId: { type: 'string', description: '可选：核查指定插件 DB/OSS 裂脑与范围配置' },
        maoDianDm: { type: 'string', description: '可选：核查指定锚点定义与冲突' },
        magicPath: { type: 'string', description: '可选：核查指定 MagicAPI 路径是否存在于资源树' },
      },
    },
  },
  {
    name: 'his_plugin_verify_browser',
    description: '[sandbox] 隔离 Playwright 真浏览器验收：注入 sessionStorage.devDebug="test" 验证测试卡加载执行与调通 :9059（0 控制台错误），并在全新隔离 BrowserContext 中强制使用非 DBA 普通业务账号验证零可见（严禁 DBA 假验证）。',
    inputSchema: {
      type: 'object',
      properties: {
        env: ENV_PROP_SCHEMA,
        envDocPath: ENV_DOC_PATH_PROP_SCHEMA,
        chaJianId: { type: 'string', description: '待验收测试态插件 ID' },
        maoDianDm: { type: 'string', description: '目标锚点代码' },
        xiTongId: { type: 'string', description: '可选：系统 ID' },
        testPageRoute: { type: 'string', description: '可选：门户内业务路由（如 /apps/19/waiBuZiDianGl/chaJianGlCopy）' },
        magicPath: { type: 'string', description: '可选：验证浏览器侧通过 /api/df-oapi 调通的 MagicAPI 路径' },
        verifyNoLeakForNormalUser: { type: 'boolean', description: '是否验证普通非 DBA 用户零可见（默认 true）' },
        evidenceDir: { type: 'string', description: '可选：截图证据输出目录（严禁指向 git 仓目录）' },
        systemName: { type: 'string', description: '可选：门户登录所选系统名' },
      },
      required: ['chaJianId', 'maoDianDm'],
    },
  },
];

function createClients(argsOrEnv, deps = {}, { requireEnv = true } = {}) {
  if (deps.envCfg) {
    const hisClient = deps.hisClient || new HisClient(deps.envCfg, { fetcher: deps.fetcher });
    const magicClient = deps.magicClient || new MagicApiClient(deps.envCfg, { fetcher: deps.fetcher });
    return { envCfg: deps.envCfg, hisClient, magicClient };
  }

  let envInput = argsOrEnv;
  let envDocPath = '';
  if (argsOrEnv && typeof argsOrEnv === 'object' && !Array.isArray(argsOrEnv) && ('env' in argsOrEnv || 'envDocPath' in argsOrEnv || 'env_doc_path' in argsOrEnv)) {
    envInput = argsOrEnv.env;
    envDocPath = String(argsOrEnv.envDocPath || argsOrEnv.env_doc_path || '').trim();
  }

  const hasEnvObjDoc = Boolean(envInput && typeof envInput === 'object' && (envInput.envDocPath || envInput.env_doc_path));
  const hasEnvValue = Boolean(
    envDocPath ||
    hasEnvObjDoc ||
    (typeof envInput === 'string' && envInput.trim()) ||
    (envInput && typeof envInput === 'object' && Object.keys(envInput).length > 0)
  );
  if (requireEnv && !hasEnvValue) {
    throw Object.assign(
      new Error('缺少目标医院环境参数：请先调用 his_plugin_load_env_doc 载入《医院环境信息.md》并传入 env 别名，或直接传入 envDocPath。'),
      { code: 'ENV_REQUIRED' }
    );
  }

  const envCfg = resolveEnvConfig(envInput, {
    env: deps.env || process.env,
    configPath: deps.configPath,
    envDocPath: envDocPath || undefined,
    homedir: deps.homedir,
  });
  const hisClient = deps.hisClient || new HisClient(envCfg, { fetcher: deps.fetcher });
  const magicClient = deps.magicClient || new MagicApiClient(envCfg, { fetcher: deps.fetcher });
  return { envCfg, hisClient, magicClient };
}

export async function dispatchToolCall(toolName, args = {}, deps = {}) {
  const tokenStore = deps.tokenStore || defaultTokenStore;
  const input = args && typeof args === 'object' ? args : {};

  switch (toolName) {
    case 'his_plugin_load_env_doc':
      return handleLoadEnvDoc(input, deps);
    case 'his_plugin_list_anchors':
      return handleListAnchors(input, deps);
    case 'his_plugin_list':
      return handleListPlugins(input, deps);
    case 'his_plugin_get_detail':
      return handleGetPluginDetail(input, deps);
    case 'his_magic_inspect_env':
      return handleMagicInspectEnv(input, deps);
    case 'his_plugin_get_contract':
      return getPluginContract(input);
    case 'his_plugin_scaffold':
      return scaffoldPlugin(input);
    case 'his_plugin_static_lint':
      return runStaticLint(input);
    case 'his_plugin_simulate':
      return handleSimulate(input, deps, tokenStore);
    case 'his_magic_smoke_test':
      return handleMagicSmokeTest(input, deps);
    case 'his_magic_deploy_incremental':
      return handleMagicDeployIncremental(input, deps, tokenStore);
    case 'his_plugin_deploy_draft':
      return handlePluginDeployDraft(input, deps, tokenStore);
    case 'his_plugin_disable_or_rollback':
      return handleDisableOrRollback(input, deps, tokenStore);
    case 'his_plugin_diagnose_env':
      return handleDiagnoseEnv(input, deps);
    case 'his_plugin_verify_browser':
      return handleVerifyBrowser(input, deps);
    default:
      throw Object.assign(new Error(`未知工具: ${toolName}`), { code: 'UNKNOWN_TOOL' });
  }
}

async function handleLoadEnvDoc(args, deps) {
  const { summary } = loadEnvDocIntoSession({
    filePath: args.filePath,
    alias: args.alias,
    homedir: deps.homedir,
  });
  return summary;
}

async function handleListAnchors(args, deps) {
  const { envCfg, hisClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  const [anchorPage, pluginPage] = await Promise.all([
    hisClient.getMaoDianPage({ pageIndex: 1, pageSize: 999, queryString: args.keyword || '' }),
    hisClient.getChaJianPage({ pageIndex: 1, pageSize: 999, queryString: '' }).catch(() => ({ list: [] })),
  ]);

  const rawAnchors = Array.isArray(anchorPage?.list) ? anchorPage.list : [];
  const rawPlugins = Array.isArray(pluginPage?.list) ? pluginPage.list : [];

  // Count bound plugins per maoDianId & detect duplicate maoDianDm codes
  const boundCountByAnchorId = new Map();
  for (const p of rawPlugins) {
    for (const dz of p.maoDianCjDzList || []) {
      const mid = String(dz.maoDianId || '');
      if (!mid) continue;
      boundCountByAnchorId.set(mid, (boundCountByAnchorId.get(mid) || 0) + 1);
    }
  }
  const codeFreq = new Map();
  for (const a of rawAnchors) {
    const dm = String(a.maoDianDm || '');
    if (dm) codeFreq.set(dm, (codeFreq.get(dm) || 0) + 1);
  }

  const kw = String(args.keyword || '').trim().toLowerCase();
  const filtered = rawAnchors.filter((a) => {
    if (args.onlyEnabled && a.qiYongBz !== 1 && a.qiYongBz !== '1') return false;
    if (args.xiTongId && String(a.xiTongId || '') !== String(args.xiTongId)) return false;
    if (kw) {
      const hay = `${a.maoDianDm || ''} ${a.maoDianMc || ''} ${a.maoDianMs || ''} ${a.maoDianId || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });

  const anchors = filtered.map((a) => {
    const dm = String(a.maoDianDm || '');
    const isKnownConflict = KNOWN_ANCHOR_CONFLICT_CODES.has(dm);
    const duplicateCount = codeFreq.get(dm) || 0;
    return {
      maoDianId: a.maoDianId,
      maoDianDm: dm,
      maoDianMc: a.maoDianMc || '',
      xiTongId: a.xiTongId || '',
      qiYongBz: a.qiYongBz,
      boundPluginCount: boundCountByAnchorId.get(String(a.maoDianId || '')) || 0,
      isKnownConflictCode: isKnownConflict,
      duplicateCodeCount: duplicateCount,
      conflictWarning:
        isKnownConflict || duplicateCount > 1
          ? `锚点代码 ${dm} 存在冲突风险（knownConflict=${isKnownConflict}, 同码出现 ${duplicateCount} 次），绑定时请显式核对 maoDianId 与 xiTongId`
          : null,
      maoDianMsPreview: String(a.maoDianMs || '').slice(0, 160),
    };
  });

  return redactSecrets(
    {
      ok: true,
      env: envCfg.alias,
      totalReturned: anchors.length,
      totalInHospital: rawAnchors.length,
      conflictAnchorsCount: anchors.filter((a) => a.conflictWarning).length,
      anchors,
    },
    envCfg._secrets
  );
}

async function handleListPlugins(args, deps) {
  const { envCfg, hisClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  const page = await hisClient.getChaJianPage({
    pageIndex: 1,
    pageSize: 999,
    queryString: args.keyword || '',
  });
  const list = Array.isArray(page?.list) ? page.list : [];
  const filtered = list.filter((p) => {
    if (args.qiYongBz !== undefined && args.qiYongBz !== null) {
      if (Number(p.qiYongBz) !== Number(args.qiYongBz)) return false;
    }
    return true;
  });

  const plugins = filtered.map((p) => ({
    chaJianId: p.chaJianId,
    chaJianMc: p.chaJianMc,
    chaJianLx: p.chaJianLx,
    banBen: p.banBen || '',
    faBuBb: p.faBuBb || '',
    qiYongBz: p.qiYongBz,
    statusLabel: QI_YONG_STATUS_LABELS[Number(p.qiYongBz)] || `未知(${p.qiYongBz})`,
    wenJianId: p.wenJianId || '',
    wenJianId2: p.wenJianId2 || '',
    maoDianCjDzList: (p.maoDianCjDzList || []).map((d) => ({
      duiZhaoId: d.duiZhaoId,
      maoDianId: d.maoDianId,
      maoDianMc: d.maoDianMc || '',
      qiYongBz: d.qiYongBz,
      shunXuHao: d.shunXuHao,
      banBenHao: d.banBenHao || '',
    })),
    chaJianSyFwList: (p.chaJianSyFwList || []).map((s) => ({
      chaJianFwId: s.chaJianFwId,
      fanWeiLx: s.fanWeiLx,
      yuanQuId: s.yuanQuId || '',
      keShiId: s.keShiId || '',
      qiYongBz: s.qiYongBz,
    })),
  }));

  return redactSecrets(
    {
      ok: true,
      env: envCfg.alias,
      total: plugins.length,
      plugins,
    },
    envCfg._secrets
  );
}

async function handleGetPluginDetail(args, deps) {
  const { envCfg, hisClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  const chaJianId = String(args.chaJianId || '').trim();
  if (!chaJianId) throw new Error('chaJianId 不能为空');

  const page = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId });
  const plugin = (page?.list || []).find((p) => String(p.chaJianId) === chaJianId) || (page?.list || [])[0];
  if (!plugin) {
    throw Object.assign(new Error(`未找到插件 chaJianId=${chaJianId}`), { code: 'PLUGIN_NOT_FOUND' });
  }

  // Strictly read-only: ONLY /gy-jichufw/sanFangCj/getChaJianFile (NEVER /winbff-jichufw!)
  let dbFile = null;
  let dbFileError = null;
  try {
    dbFile = await hisClient.getChaJianFile(chaJianId);
  } catch (err) {
    dbFileError = err.message;
  }

  let oss1 = null;
  let oss2 = null;
  let oss1Error = null;
  let oss2Error = null;
  if (plugin.wenJianId) {
    try {
      oss1 = await hisClient.downloadOssContent(plugin.wenJianId);
    } catch (err) {
      oss1Error = err.message;
    }
  }
  if (plugin.wenJianId2) {
    try {
      oss2 = await hisClient.downloadOssContent(plugin.wenJianId2);
    } catch (err) {
      oss2Error = err.message;
    }
  }

  const [jlRes, backupRes] = await Promise.all([
    hisClient.getChaJianJl({ chaJianId, onlyfaBu: 0, pageIndex: 1, pageSize: 20 }).catch((e) => ({ error: e.message, list: [] })),
    hisClient.getChaJianBackup(chaJianId).catch((e) => ({ error: e.message })),
  ]);

  const consistency = comparePluginSourceConsistency({
    dbContent: dbFile?.chaJianNr ?? null,
    ossWenJian1: typeof oss1 === 'string' ? oss1 : null,
    ossWenJian2: typeof oss2 === 'string' ? oss2 : null,
  });

  const backups = Array.isArray(backupRes)
    ? backupRes.map((b) => ({
        beiFenId: b.beiFenId,
        chaJianId: b.chaJianId,
        chaJianMc: b.chaJianMc,
        beiFenRen: b.beiFenRen,
        beiFenSj: b.beiFenSj,
        sourceSha256: b.chaJianNr ? sha256Hex(b.chaJianNr) : null,
        sourceLength: b.chaJianNr ? b.chaJianNr.length : 0,
      }))
    : [];

  const history = Array.isArray(jlRes?.list)
    ? jlRes.list.slice(0, 20).map((j) => ({
        jiLuId: j.jiLuId,
        leiXing: j.leiXing,
        qiYongBz: j.qiYongBz,
        faBuBb: j.faBuBb || '',
        faBuSj: j.faBuSj || null,
        wenJianId: j.wenJianId || '',
        wenJianId2: j.wenJianId2 || '',
      }))
    : [];

  return redactSecrets(
    {
      ok: true,
      env: envCfg.alias,
      readOnlyEndpoint: '/gy-jichufw/sanFangCj/getChaJianFile',
      plugin: {
        chaJianId: plugin.chaJianId,
        chaJianMc: plugin.chaJianMc,
        chaJianMs: plugin.chaJianMs || '',
        banBen: plugin.banBen || '',
        faBuBb: plugin.faBuBb || '',
        chaJianLx: plugin.chaJianLx,
        qiYongBz: plugin.qiYongBz,
        statusLabel: QI_YONG_STATUS_LABELS[Number(plugin.qiYongBz)] || `未知(${plugin.qiYongBz})`,
        chaJianPz: plugin.chaJianPz || '',
        wenJianId: plugin.wenJianId || '',
        wenJianId2: plugin.wenJianId2 || '',
        maoDianCjDzList: plugin.maoDianCjDzList || [],
        chaJianSyFwList: plugin.chaJianSyFwList || [],
      },
      consistency,
      readErrors: { dbFileError, oss1Error, oss2Error },
      historyCount: history.length,
      history,
      backupCount: backups.length,
      backups,
      ...(args.includeSource
        ? {
            sources: {
              dbChaJianNr: dbFile?.chaJianNr ?? null,
              ossWenJian1: typeof oss1 === 'string' ? oss1 : null,
              ossWenJian2: typeof oss2 === 'string' ? oss2 : null,
            },
          }
        : {}),
    },
    envCfg._secrets
  );
}

async function handleMagicInspectEnv(args, deps) {
  const { envCfg, magicClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  const loginInfo = await magicClient.login();
  const tree = await magicClient.getResourceTree();
  const kw = String(args.keyword || '').trim().toLowerCase();

  const matchKw = (item) =>
    !kw ||
    `${item.name || ''} ${item.fullPath || ''} ${item.path || ''} ${item.id || ''}`.toLowerCase().includes(kw);

  let resourceDetail = null;
  if (args.resourceId) {
    const det = await magicClient.getResourceFile(args.resourceId);
    resourceDetail = {
      id: det.resource.id,
      groupId: det.resource.groupId,
      name: det.resource.name,
      path: det.resource.path,
      method: det.resource.method,
      parameters: det.resource.parameters || [],
      options: det.resource.options || [],
      description: det.resource.description || '',
      resourceSha256: det.resourceSha256,
      comparableSha256: det.comparableSha256,
      scriptSha256: det.scriptSha256,
      normalizedScriptSha256: det.normalizedScriptSha256,
      scriptLength: String(det.resource.script || '').length,
      script: det.resource.script || '',
    };
  }

  return redactSecrets(
    {
      ok: true,
      env: envCfg.alias,
      magicBaseUrl: envCfg.magicBaseUrl,
      login: loginInfo,
      summary: {
        groupCount: tree.groups.length,
        apiCount: tree.apis.length,
        functionCount: tree.functions.length,
        datasourceCount: tree.datasources.length,
      },
      datasources: tree.datasources,
      groups: tree.groups.filter(matchKw).slice(0, 100),
      apis: tree.apis.filter(matchKw).slice(0, 100),
      functions: tree.functions.filter(matchKw).slice(0, 50),
      resourceDetail,
    },
    envCfg._secrets
  );
}

async function handleSimulate(args, deps, tokenStore) {
  let envCfg = null;
  let magicClient = null;
  if (args.mode === 'live_magic_readonly' || args.env || args.envDocPath) {
    const created = createClients(
      { env: args.env || (args.envDocPath ? undefined : 'default'), envDocPath: args.envDocPath },
      deps,
      { requireEnv: false }
    );
    envCfg = created.envCfg;
    magicClient = created.magicClient;
  }
  return runPluginSimulation(
    {
      code: args.code,
      chaJianPzJson: args.chaJianPzJson,
      maoDianDm: args.maoDianDm || '2',
      scenarios: args.scenarios || ['ok', 'block', 'down', 'timeout'],
      mode: args.mode || 'mock',
      mockInput: args.mockInput || null,
      mockResponses: args.mockResponses || {},
      fuJiaScripts: args.fuJiaScripts || [],
      envCfg,
      magicClient,
    },
    tokenStore
  );
}

async function handleMagicSmokeTest(args, deps) {
  const { envCfg, magicClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  const { cleanPath: apiPath, embeddedQuery } = parseAndValidateSafeMagicPath(args.path, {
    stripApiPrefix: true,
    errorCode: 'SMOKE_TEST_PATH_TRAVERSAL_BLOCKED',
  });
  const method = String(args.method || 'POST').toUpperCase();

  // Check path/name safety first
  let scriptSource = '';
  let matchedMeta = null;
  if (envCfg.magicAuth?.hasCredentials && envCfg.magicBaseUrl) {
    try {
      const tree = await magicClient.getResourceTree();
      const found =
        tree.apis.find((a) => joinApiPath(a.fullPath) === apiPath && String(a.method || '').toUpperCase() === method) ||
        tree.apis.find((a) => joinApiPath(a.fullPath) === apiPath && !a.method);
      if (found) {
        const det = await magicClient.getResourceFile(found.id);
        matchedMeta = det.resource;
        scriptSource = det.resource.script || '';
      }
    } catch {
      // If management inspect fails, path safety check still runs
    }
  }

  const danger = detectDangerousMagicWrite({
    script: scriptSource,
    apiPath,
    name: matchedMeta?.name || '',
  });
  if (danger.blocked) {
    throw Object.assign(
      new Error(`安全冒烟硬拦截: ${danger.hits.map((h) => h.message).join(' ; ')}`),
      { code: 'SMOKE_TEST_DANGEROUS_WRITE_BLOCKED' }
    );
  }

  const isolated = isIsolatedSelfTestPath(apiPath);
  if (!isolated && !scriptSource && !args.allowWrite && method !== 'GET') {
    throw Object.assign(
      new Error(
        `安全冒烟拒绝：目标路径 ${apiPath} 不在隔离命名空间（/_mcp_selftest/* 或 /_mcp_sandbox/*）且无法读取其 MagicScript 源码核实只读性。`
      ),
      { code: 'SMOKE_TEST_UNVERIFIED_NON_ISOLATED' }
    );
  }

  const baseSamples = Array.isArray(args.sampleInputs) && args.sampleInputs.length > 0
    ? args.sampleInputs
    : [{ maoDianDm: '2', visitId: 'SIM_SMOKE_001', patientId: 'SIM_PAT_001' }];

  const firstSample = baseSamples[0] || {};
  const keys = Object.keys(firstSample);
  const cases = [
    ...baseSamples.map((payload, idx) => ({ name: `normal_${idx + 1}`, payload })),
    // Boundary: missing required parameter
    {
      name: 'missing_required_param',
      payload: keys.length > 0 ? Object.fromEntries(Object.entries(firstSample).slice(1)) : {},
    },
    // Boundary: wrong type
    {
      name: 'invalid_type_param',
      payload: keys.length > 0 ? { ...firstSample, [keys[0]]: { unexpectedObject: true } } : { invalid: 12345 },
    },
    // Boundary: empty / null values
    {
      name: 'empty_null_boundary',
      payload: Object.fromEntries(keys.map((k) => [k, ''])),
    },
  ];

  const useFormOrQuery = Boolean(matchedMeta && Array.isArray(matchedMeta.parameters) && matchedMeta.parameters.length > 0 && !matchedMeta.requestBody);
  const results = [];
  const hasEmbeddedQuery = Object.keys(embeddedQuery).length > 0;
  for (const c of cases) {
    const mergedQuery =
      method === 'GET'
        ? { ...embeddedQuery, ...(c.payload || {}) }
        : hasEmbeddedQuery
          ? embeddedQuery
          : null;
    const res = await magicClient.invokeRuntimeEndpoint({
      apiPath,
      method,
      query: mergedQuery,
      body: method === 'GET' ? null : c.payload,
      headers: method !== 'GET' && useFormOrQuery
        ? { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' }
        : {},
    });
    const rc = res.data && typeof res.data === 'object' ? (res.data.returnCode ?? res.data.code) : undefined;
    results.push({
      caseName: c.name,
      httpStatus: res.httpStatus,
      ok: res.ok,
      isJson: res.isJson,
      latencyMs: res.latencyMs,
      hasReturnCode: rc !== undefined,
      businessOk: rc === undefined ? res.ok : (rc === 1 || rc === '1' || rc === 0 && c.name !== 'normal_1'),
      dataSummary: redactSecrets(res.data ?? res.rawPreview, envCfg._secrets),
    });
  }

  const normalOk = results
    .filter((r) => r.caseName.startsWith('normal_'))
    .every((r) => r.ok && r.isJson && r.businessOk);
  return redactSecrets(
    {
      ok: normalOk,
      env: envCfg.alias,
      path: apiPath,
      method,
      isolatedNamespace: isolated,
      sourceInspected: Boolean(scriptSource),
      casesRun: results.length,
      results,
    },
    envCfg._secrets
  );
}

async function handleMagicDeployIncremental(args, deps, tokenStore) {
  const { envCfg, magicClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  const operation = String(args.operation || '').trim();
  if (!['create', 'update'].includes(operation)) {
    throw new Error('operation 仅支持 create 或 update');
  }
  const groupPath = joinApiPath(args.groupPath || '');
  const payload = args.resourcePayload || {};
  if (!payload || typeof payload !== 'object' || typeof payload.script !== 'string' || !payload.script.trim()) {
    throw new Error('resourcePayload.script 不能为空');
  }

  // Mandatory non-empty parameters validation
  const paramValidation = validateMagicParameters(payload.script, payload.parameters);
  if (!paramValidation.ok) {
    throw Object.assign(
      new Error(`MagicAPI 参数声明门禁未通过: ${paramValidation.errors.map((e) => e.message).join(' ; ')}`),
      { code: 'MAGIC_PARAMETERS_INVALID' }
    );
  }

  const targetFullPath = joinApiPath(groupPath, payload.path || '');
  const canonicalArgsForConfirm = {
    env: envCfg.alias,
    magicBaseUrl: envCfg.magicBaseUrl || '',
    operation,
    groupPath,
    targetFullPath,
    id: payload.id || null,
    name: payload.name || '',
    method: String(payload.method || 'POST').toUpperCase(),
    scriptSha256: sha256Hex(payload.script),
    parameters: payload.parameters,
    payloadSha256: sha256Hex(canonicalJson(payload)),
    expectedBaselineSha256: args.expectedBaselineSha256 || null,
  };

  // Probe online connectivity; on network error auto-deliver honest offline incremental ZIP
  let loginInfo;
  let tree;
  try {
    loginInfo = await magicClient.login();
    tree = await magicClient.getResourceTree();
  } catch (err) {
    if (err instanceof MagicApiError && err.isNetworkError) {
      const outDir = args.offlineOutputDir || ensureBackupDir();
      const offlineZip = buildMagicOfflineIncrementalZip({
        outputDir: outDir,
        groupPath,
        resourcePayload: {
          ...payload,
          method: String(payload.method || 'POST').toUpperCase(),
          path: joinApiPath(payload.path || ''),
        },
        nativeFormatVerified: Boolean(args.nativeFormatVerified),
      });
      return redactSecrets(
        {
          ok: true,
          status: 'offline_zip_generated',
          reason: err.message,
          offlinePackage: offlineZip,
        },
        envCfg._secrets
      );
    }
    throw err;
  }

  const desiredMethod = String(payload.method || 'POST').toUpperCase();
  const desiredLeafPath = joinApiPath(payload.path || '');

  let existingResource = null;
  let existingBaselineSha = null;
  let existingComparableSha = null;
  let existingNormScript = null;

  if (operation === 'update') {
    const targetId = payload.id;
    if (!targetId) {
      throw new Error('update 模式必须提供 resourcePayload.id');
    }
    const det = await magicClient.getResourceFile(targetId);
    existingResource = det.resource;
    existingBaselineSha = det.resourceSha256;
    existingComparableSha = det.comparableSha256;
    existingNormScript = normalizeMagicScriptLines(det.resource.script || '');
    if (!args.expectedBaselineSha256) {
      throw Object.assign(
        new Error(`update 模式必须提供 expectedBaselineSha256（当前远端基线: ${existingBaselineSha}）。`),
        { code: 'MAGIC_BASELINE_REQUIRED' }
      );
    }
    if (args.expectedBaselineSha256 !== existingBaselineSha) {
      throw Object.assign(
        new Error(`基线冲突拒绝覆盖：expected=${args.expectedBaselineSha256}，远端当前=${existingBaselineSha}`),
        { code: 'MAGIC_BASELINE_CONFLICT' }
      );
    }
  } else {
    // create: refuse if same path + method already exists
    const dup = tree.apis.find(
      (a) => joinApiPath(a.fullPath) === targetFullPath && a.method === desiredMethod
    );
    if (dup) {
      throw Object.assign(
        new Error(`同路径接口已存在 (${desiredMethod} ${targetFullPath}, id=${dup.id})，禁止把 create 隐式变为 update。`),
        { code: 'MAGIC_CREATE_PATH_EXISTS' }
      );
    }
  }

  // Stage 1: Dry-run plan + confirmToken
  if (!args.confirmToken) {
    const issued = tokenStore.issueConfirmToken({
      tool: 'his_magic_deploy_incremental',
      payload: canonicalArgsForConfirm,
    });
    return redactSecrets(
      {
        ok: true,
        phase: 'dry_run_plan',
        env: envCfg.alias,
        login: loginInfo,
        operation,
        groupPath,
        targetFullPath,
        method: desiredMethod,
        baselineResourceSha256: existingBaselineSha,
        newScriptSha256: sha256Hex(payload.script),
        parametersCount: payload.parameters.length,
        confirmToken: issued.confirmToken,
        confirmExpiresAt: issued.expiresAt,
        nextStep: '核对变更摘要无误后，携带本次 confirmToken 重新调用 his_magic_deploy_incremental 执行写入。',
      },
      envCfg._secrets
    );
  }

  // Stage 2: Consume confirmToken & execute incremental write + readback verification
  tokenStore.consumeConfirmToken({
    confirmToken: args.confirmToken,
    tool: 'his_magic_deploy_incremental',
    payload: canonicalArgsForConfirm,
  });

  // Re-check baseline right before write & take 0600 backup on update
  let backupMeta = null;
  if (operation === 'update') {
    const fresh = await magicClient.getResourceFile(payload.id);
    if (fresh.resourceSha256 !== existingBaselineSha) {
      throw Object.assign(new Error('写前并发修改检测：远端基线已变动，已中止写入。'), {
        code: 'MAGIC_CONCURRENT_EDIT',
      });
    }
    backupMeta = createMagicBackup(fresh.resource, args.offlineOutputDir);
  }

  // Resolve or create nested group folders incrementally
  let groupId = existingResource?.groupId || payload.groupId || null;
  if (!groupId) {
    groupId = await ensureMagicGroupPath(magicClient, tree, groupPath);
  }

  const desiredResource =
    operation === 'update'
      ? {
          ...existingResource,
          ...payload,
          id: existingResource.id,
          groupId: existingResource.groupId,
          method: desiredMethod,
          path: desiredLeafPath,
          parameters: payload.parameters,
          script: payload.script,
        }
      : {
          id: null,
          groupId,
          name: payload.name || desiredLeafPath.replace(/^\/+/, ''),
          path: desiredLeafPath,
          method: desiredMethod,
          script: payload.script,
          parameters: payload.parameters,
          options: Array.isArray(payload.options) ? payload.options : [],
          properties: payload.properties || {},
          headers: Array.isArray(payload.headers) ? payload.headers : [],
          paths: Array.isArray(payload.paths) ? payload.paths : [],
          requestBody: payload.requestBody || '',
          responseBody: payload.responseBody || '',
          description: payload.description || '',
          requestBodyDefinition: payload.requestBodyDefinition || null,
          responseBodyDefinition: payload.responseBodyDefinition || null,
        };

  const saveRespData = await magicClient.saveApiEncoded(desiredResource);

  // Resolve created ID if create
  let savedId = operation === 'update' ? existingResource.id : (typeof saveRespData === 'string' && saveRespData ? saveRespData : null);
  if (!savedId) {
    const postTree = await magicClient.getResourceTree();
    const found = postTree.apis.find(
      (a) => joinApiPath(a.fullPath) === targetFullPath && a.method === desiredMethod
    );
    if (!found) {
      throw Object.assign(
        new Error(
          `MagicAPI 保存返回成功但回读资源树未找到新建接口 ${desiredMethod} ${targetFullPath}（hasMagicToken=${loginInfo.hasMagicToken}，疑似无 Token 假成功，硬判失败）。`
        ),
        { code: 'MAGIC_SAVE_NO_EFFECT_FAKE_SUCCESS' }
      );
    }
    savedId = found.id;
  }

  // Mandatory full-resource & normalized-line readback comparison
  const readback = await magicClient.getResourceFile(savedId);
  const desiredNormScript = normalizeMagicScriptLines(payload.script);
  const readbackNormScript = normalizeMagicScriptLines(readback.resource.script || '');
  const desiredComparable = comparableMagicResource(desiredResource);
  const desiredComparableSha = fingerprintMagicResource(desiredComparable);

  if (operation === 'update') {
    const existingComparable = comparableMagicResource(existingResource);
    const intendedChange =
      desiredNormScript !== existingNormScript ||
      canonicalJson(desiredComparable.parameters) !== canonicalJson(existingComparable.parameters) ||
      desiredComparableSha !== existingComparableSha;
    if (intendedChange && readback.comparableSha256 === existingComparableSha && readbackNormScript === existingNormScript) {
      throw Object.assign(
        new Error(
          `MagicAPI 保存未生效（假成功拦截）：保存返回 code=1 但整资源回读仍等于旧基线（hasMagicToken=${loginInfo.hasMagicToken}）。已保留本地备份 ${backupMeta?.backupPath || ''}，请勿重试。`
        ),
        { code: 'MAGIC_SAVE_NO_EFFECT_FAKE_SUCCESS' }
      );
    }
  }

  if (readbackNormScript !== desiredNormScript) {
    throw Object.assign(
      new Error('MagicAPI 写后回读脚本规范化内容与预期不一致（拒绝报成功）。'),
      { code: 'MAGIC_READBACK_SCRIPT_MISMATCH' }
    );
  }
  const rbParams = readback.resource.parameters || [];
  if (!Array.isArray(rbParams) || rbParams.length === 0) {
    throw Object.assign(
      new Error('MagicAPI 写后回读 parameters 为空（运行期参数将丢失，硬判失败）。'),
      { code: 'MAGIC_READBACK_PARAMETERS_EMPTY' }
    );
  }
  const rbParamNames = new Set(rbParams.map((p) => String(p?.name || '').trim()).filter(Boolean));
  const missingRbParams = (payload.parameters || [])
    .map((p) => String(p?.name || '').trim())
    .filter((name) => name && !rbParamNames.has(name));
  if (missingRbParams.length > 0) {
    throw Object.assign(
      new Error(`MagicAPI 写后回读 parameters 缺失已声明参数: ${missingRbParams.join(', ')}`),
      { code: 'MAGIC_READBACK_PARAMETERS_MISMATCH' }
    );
  }

  return redactSecrets(
    {
      ok: true,
      phase: 'applied_and_verified',
      env: envCfg.alias,
      login: loginInfo,
      operation,
      id: savedId,
      groupId: readback.resource.groupId,
      fullPath: targetFullPath,
      method: readback.resource.method,
      backup: backupMeta,
      beforeResourceSha256: existingBaselineSha,
      afterResourceSha256: readback.resourceSha256,
      afterComparableSha256: readback.comparableSha256,
      expectedComparableSha256: desiredComparableSha,
      scriptSha256: readback.scriptSha256,
      normalizedScriptVerified: true,
      parametersCount: rbParams.length,
    },
    envCfg._secrets
  );
}

async function ensureMagicGroupPath(magicClient, initialTree, groupPath) {
  const segments = joinApiPath(groupPath).split('/').filter(Boolean);
  if (segments.length === 0) return '0';

  let tree = initialTree;
  let parentId = '0';
  let accPath = '';
  for (const seg of segments) {
    accPath = joinApiPath(accPath, seg);
    let existing = tree.groups.find((g) => joinApiPath(g.fullPath) === accPath && g.type === 'api');
    if (!existing) {
      await magicClient.saveFolder({
        properties: {},
        id: null,
        name: seg,
        type: 'api',
        parentId,
        path: `/${seg}`,
        paths: [],
        options: [],
      });
      tree = await magicClient.getResourceTree();
      existing = tree.groups.find((g) => joinApiPath(g.fullPath) === accPath && g.type === 'api');
      if (!existing) {
        throw Object.assign(new Error(`创建 MagicAPI 目录 ${accPath} 后回读资源树未找到（疑似无 Magic-Token 保存未生效）。`), {
          code: 'MAGIC_FOLDER_CREATE_UNVERIFIED',
        });
      }
    }
    parentId = existing.id;
  }
  return parentId;
}

async function handlePluginDeployDraft(args, deps, tokenStore) {
  const { envCfg, hisClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);

  // Hard Guard 1: NEVER allow direct production enable qiYongBz=1
  const requestedStatus = args.qiYongBz === undefined || args.qiYongBz === null ? 2 : Number(args.qiYongBz);
  if (requestedStatus === 1) {
    throw Object.assign(
      new Error('安全红线拦截：严禁 MCP 直接设置 qiYongBz=1（全院启用）。仅允许发布为 2（测试中）或 0（停用），由实施人工在简搭页复核后启用。'),
      { code: 'FORBIDDEN_DIRECT_PROD_ENABLE' }
    );
  }
  if (![0, 2].includes(requestedStatus)) {
    throw new Error(`非法 qiYongBz=${requestedStatus}，草稿发布仅允许 2（测试中）或 0（停用）。`);
  }

  // Hard Guard 2: Verify static lint + HMAC verification_hash bound to current code & chaJianPzJson
  const lint = runStaticLint({ code: args.code, chaJianPzJson: args.chaJianPzJson });
  if (!lint.ok) {
    throw Object.assign(
      new Error(`静态门禁未通过，拒绝部署: ${lint.errors.map((e) => e.message).join(' ; ')}`),
      { code: 'STATIC_LINT_FAILED' }
    );
  }
  const pzInfo = validateChaJianPzJson(args.chaJianPzJson);
  const requiredScenarios = ['ok', 'down', 'timeout'];
  if (pzInfo.parsed?.interruptType === 0 || pzInfo.parsed?.interruptType === '0') {
    requiredScenarios.push('block');
  }
  const vhInfo = tokenStore.verifyVerificationHash({
    verificationHash: args.verification_hash,
    code: args.code,
    chaJianPzJson: args.chaJianPzJson,
    requiredScenarios,
  });

  if (!Array.isArray(args.anchors) || args.anchors.length === 0) {
    throw new Error('anchors 不能为空，至少需要绑定一个有效 maoDianId。');
  }

  // Query target plugin state before write (anti-overwrite guard + existing metadata)
  let existing = null;
  if (args.chaJianId) {
    const page = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId: args.chaJianId });
    existing = (page?.list || []).find((p) => String(p.chaJianId) === String(args.chaJianId)) || null;
    if (!existing) {
      throw Object.assign(new Error(`指定更新的 chaJianId=${args.chaJianId} 不存在。`), { code: 'PLUGIN_NOT_FOUND' });
    }
  } else {
    // Check duplicate by exact pluginName
    const page = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 50, queryString: args.pluginName });
    existing = (page?.list || []).find((p) => p.chaJianMc === args.pluginName) || null;
  }

  // Hard Guard 3: Refuse in-place overwrite of live qiYongBz=1 plugin!
  let effectiveMode = existing ? 'update' : 'create';
  let effectiveName = args.pluginName;
  let effectiveId = existing ? existing.chaJianId : '';
  let redirectedToIsolatedCopy = false;

  if (existing && Number(existing.qiYongBz) === 1) {
    if (!args.createIsolatedCopyOnProdConflict) {
      throw Object.assign(
        new Error(
          `防覆写线上硬锁触发：目标插件 [${existing.chaJianMc}] (chaJianId=${existing.chaJianId}) 当前为全院启用态 (qiYongBz=1)，gy_chajian_file 为单槽位，严禁原地覆写！请改用 createIsolatedCopyOnProdConflict=true 自动建隔离测试副本（qiYongBz=2）。`
        ),
        { code: 'PROD_OVERWRITE_BLOCKED' }
      );
    }
    // Redirect cleanly to creating an isolated test copy (qiYongBz=2, dtoState=0) with deterministic suffix (P1-4)
    const detSuffix = String(existing.chaJianId || '').slice(-4) || vhInfo.codeSha256.slice(0, 4);
    effectiveMode = 'create';
    effectiveId = '';
    effectiveName = existing.chaJianMc.endsWith('_测试副本')
      ? `${existing.chaJianMc}_${detSuffix}`
      : `${existing.chaJianMc}_测试副本`;
    redirectedToIsolatedCopy = true;
    existing = null;
  }

  const banBen = String(args.banBen || existing?.banBen || '1.0').trim() || '1.0';
  const effectiveChaJianMs = args.chaJianMs ?? existing?.chaJianMs ?? 'MCP 隔离测试草稿';
  const scopes =
    Array.isArray(args.scopes) && args.scopes.length > 0
      ? effectiveMode === 'update'
        ? diffPluginScopesOnUpdate(existing?.chaJianSyFwList || [], args.scopes, effectiveId)
        : args.scopes.map((s) => ({
            dtoState: 0,
            fanWeiLx: s.fanWeiLx ?? 0,
            zuHuId: s.zuHuId ?? '',
            yuanQuId: s.yuanQuId ?? '',
            keShiId: s.keShiId ?? '',
            bingQuId: s.bingQuId ?? '',
            qiYongBz: s.qiYongBz ?? 1,
          }))
      : effectiveMode === 'create'
        ? [{ dtoState: 0, fanWeiLx: 0, keShiId: '', qiYongBz: 1 }]
        : (existing?.chaJianSyFwList || []).map((s) => ({ ...s, dtoState: 1 }));

  // Build maoDianCjDzList accurately preserving existing duiZhaoId on update (Constraint 2)
  const existingDzByAnchor = new Map(
    (existing?.maoDianCjDzList || []).map((dz) => [String(dz.maoDianId), dz])
  );
  const desiredAnchorIds = new Set();
  const maoDianCjDzList = [];
  for (let i = 0; i < args.anchors.length; i++) {
    const a = args.anchors[i];
    const maoDianId = String(a.maoDianId || '').trim();
    if (!maoDianId) throw new Error(`anchors[${i}] 缺少 maoDianId`);
    desiredAnchorIds.add(maoDianId);
    const prev = existingDzByAnchor.get(maoDianId);
    if (prev && effectiveMode === 'update') {
      maoDianCjDzList.push({
        ...prev,
        dtoState: 1,
        qiYongBz: a.qiYongBz ?? (requestedStatus === 0 ? 0 : 1),
        shunXuHao: a.shunXuHao ?? prev.shunXuHao ?? (i + 1),
      });
    } else {
      maoDianCjDzList.push({
        dtoState: 0,
        ...(effectiveId ? { chaJianId: effectiveId } : {}),
        maoDianId,
        qiYongBz: a.qiYongBz ?? (requestedStatus === 0 ? 0 : 1),
        shunXuHao: a.shunXuHao ?? (i + 1),
        neiZhiBz: 0,
      });
    }
  }
  if (effectiveMode === 'update') {
    for (const [oldMid, oldDz] of existingDzByAnchor.entries()) {
      if (!desiredAnchorIds.has(oldMid)) {
        maoDianCjDzList.push({ ...oldDz, dtoState: 2 });
      }
    }
  }

  const canonicalConfirmPayload = {
    env: envCfg.alias,
    gatewayUrl: envCfg.gatewayUrl || '',
    yuanQuId: envCfg.yuanQuId || '',
    effectiveMode,
    effectiveId,
    effectiveName,
    chaJianMs: effectiveChaJianMs,
    banBen,
    requestedStatus,
    codeSha256: vhInfo.codeSha256,
    chaJianPzSha256: vhInfo.chaJianPzSha256,
    anchors: args.anchors,
    maoDianCjDzList,
    scopes,
    redirectedToIsolatedCopy,
  };
  const visibilityNotice = buildDraftVisibilityNotice(requestedStatus);

  // Stage 1: Dry-run plan + confirmToken
  if (!args.confirmToken) {
    const issued = tokenStore.issueConfirmToken({
      tool: 'his_plugin_deploy_draft',
      payload: canonicalConfirmPayload,
    });
    return redactSecrets(
      {
        ok: true,
        phase: 'dry_run_plan',
        env: envCfg.alias,
        effectiveMode,
        redirectedToIsolatedCopy,
        targetChaJianId: effectiveId || '(will-be-generated)',
        pluginName: effectiveName,
        banBen,
        qiYongBz: requestedStatus,
        statusLabel: QI_YONG_STATUS_LABELS[requestedStatus],
        visibilityNotice,
        codeSha256: vhInfo.codeSha256,
        chaJianPzSha256: vhInfo.chaJianPzSha256,
        anchorCount: maoDianCjDzList.filter((d) => d.dtoState !== 2).length,
        scopeCount: scopes.filter((s) => s.dtoState !== 2).length,
        fourStepPlan: [
          '1. 上传原文(wenJianId)与 conCatjs(原文)(wenJianId2) 至 OSS SFCJ 桶',
          `2. 调用 saveChaJianList(dtoState=${effectiveMode === 'create' ? 0 : 1}, qiYongBz=${requestedStatus}, banBen=${banBen}, chaJianLx=1) 取得/更新真实 chaJianId`,
          `3. 使用非空 chaJianId 调用 saveChaJianFileList 落盘 gy_chajian_file（杜绝空主键脏行）`,
          '4. 调用 faBuCj(chaJianId, wenJianId2) 生成 gy_chajianjl 快照并三端回读校验哈希',
        ],
        confirmToken: issued.confirmToken,
        confirmExpiresAt: issued.expiresAt,
      },
      envCfg._secrets
    );
  }

  // Stage 2: Consume confirmToken and execute strict 4-step zero-dirty-row deployment
  tokenStore.consumeConfirmToken({
    confirmToken: args.confirmToken,
    tool: 'his_plugin_deploy_draft',
    payload: canonicalConfirmPayload,
  });

  const wrappedCode = conCatjs(args.code);
  const stamp = Date.now();
  // Step 1: Upload raw + wrapped JS to OSS SFCJ
  const wenJianId = await hisClient.uploadOssText(args.code, `plugin_raw_${stamp}.js`, 'SFCJ');
  const wenJianId2 = await hisClient.uploadOssText(wrappedCode, `plugin_run_${stamp}.js`, 'SFCJ');

  // Step 2: saveChaJianList FIRST to obtain real non-empty chaJianId (zero empty-PK dirty rows)
  const dtoState = effectiveMode === 'create' ? 0 : 1;
  const chaJianDto = {
    ...(existing ? { chaJianId: existing.chaJianId } : {}),
    chaJianMc: effectiveName,
    chaJianMs: effectiveChaJianMs,
    banBen,
    chaJianLx: 1,
    neiZhiBz: 0,
    chaJianPz: args.chaJianPzJson,
    qiYongBz: requestedStatus,
    wenJianId,
    wenJianId2,
    dtoState,
    maoDianCjDzList,
    chaJianSyFwList: scopes,
  };
  const savedIds = await hisClient.saveChaJianList([chaJianDto]);
  const finalChaJianId = effectiveMode === 'create'
    ? (Array.isArray(savedIds) && savedIds[0] ? String(savedIds[0]) : '')
    : String(effectiveId);
  if (!finalChaJianId) {
    throw new Error('saveChaJianList 未返回新建 chaJianId，已中止后续步骤防止产生空主键脏行。');
  }

  // Step 3: saveChaJianFileList with guaranteed non-empty chaJianId
  const fileRecord = {
    dtoState: effectiveMode === 'create' ? 0 : 1,
    chaJianId: finalChaJianId,
    chaJianMc: effectiveName,
    chaJianNr: args.code,
  };
  try {
    await hisClient.saveChaJianFileList([fileRecord]);
  } catch (err) {
    // If updating a legacy plugin that never had a gy_chajian_file row, fall back to dtoState=0
    if (effectiveMode === 'update') {
      await hisClient.saveChaJianFileList([{ ...fileRecord, dtoState: 0 }]);
    } else {
      throw err;
    }
  }

  // Step 4: faBuCj to refresh gy_chajianjl snapshot
  await hisClient.faBuCj({ chaJianId: finalChaJianId, wenJianId2, dtoState });

  // Mandatory Post-Write Readback Verification across DB + OSS + gy_chajianjl
  const [rbPage, rbFile, rbOss1, rbOss2, rbJl] = await Promise.all([
    hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId: finalChaJianId }),
    hisClient.getChaJianFile(finalChaJianId),
    hisClient.downloadOssContent(wenJianId),
    hisClient.downloadOssContent(wenJianId2),
    hisClient.getChaJianJl({ chaJianId: finalChaJianId, onlyfaBu: 1, pageIndex: 1, pageSize: 5 }),
  ]);
  const rbPlugin = (rbPage?.list || []).find((p) => String(p.chaJianId) === finalChaJianId) || {};
  const consistency = comparePluginSourceConsistency({
    dbContent: rbFile?.chaJianNr ?? null,
    ossWenJian1: typeof rbOss1 === 'string' ? rbOss1 : null,
    ossWenJian2: typeof rbOss2 === 'string' ? rbOss2 : null,
  });

  if (!consistency.isConsistent || consistency.hashes.dbSha256 !== vhInfo.codeSha256) {
    throw Object.assign(
      new Error(`写后三端回读哈希不一致: status=${consistency.splitBrainStatus}, expected=${vhInfo.codeSha256}, db=${consistency.hashes.dbSha256}`),
      { code: 'PLUGIN_READBACK_HASH_MISMATCH' }
    );
  }

  return redactSecrets(
    {
      ok: true,
      phase: 'deployed_and_verified',
      env: envCfg.alias,
      effectiveMode,
      redirectedToIsolatedCopy,
      chaJianId: finalChaJianId,
      pluginName: effectiveName,
      qiYongBz: rbPlugin.qiYongBz,
      statusLabel: QI_YONG_STATUS_LABELS[Number(rbPlugin.qiYongBz)] || QI_YONG_STATUS_LABELS[requestedStatus],
      visibilityNotice,
      faBuBb: rbPlugin.faBuBb || '',
      wenJianId,
      wenJianId2,
      consistency,
      latestPublishRecord: (rbJl?.list || [])[0] || null,
    },
    envCfg._secrets
  );
}

async function handleDisableOrRollback(args, deps, tokenStore) {
  const { envCfg, hisClient, magicClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  const { target, action, id, backupRef, expectedCurrentSha256 } = args;

  if (!['frontend_plugin', 'magic_api'].includes(target)) {
    throw new Error('target 仅支持 frontend_plugin 或 magic_api');
  }
  if (!['disable', 'rollback'].includes(action)) {
    throw new Error('action 仅支持 disable 或 rollback');
  }
  if (!id) throw new Error('id 不能为空');

  const confirmPayload = {
    env: envCfg.alias,
    gatewayUrl: envCfg.gatewayUrl || '',
    magicBaseUrl: envCfg.magicBaseUrl || '',
    yuanQuId: envCfg.yuanQuId || '',
    target,
    action,
    id: String(id),
    backupRef: backupRef || null,
    expectedCurrentSha256: expectedCurrentSha256 || null,
  };

  // ---- Target 1: Frontend Plugin Disable ----
  if (target === 'frontend_plugin' && action === 'disable') {
    const page = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId: id });
    const existing = (page?.list || []).find((p) => String(p.chaJianId) === String(id));
    if (!existing) throw Object.assign(new Error(`插件 chaJianId=${id} 不存在`), { code: 'PLUGIN_NOT_FOUND' });
    if (!existing.wenJianId2) {
      throw Object.assign(new Error(`插件 ${id} 缺少 wenJianId2，无法安全透传至 faBuCj 刷新快照。`), {
        code: 'DISABLE_MISSING_WENJIAN2',
      });
    }

    if (!args.confirmToken) {
      const issued = tokenStore.issueConfirmToken({ tool: 'his_plugin_disable_or_rollback', payload: confirmPayload });
      return redactSecrets(
        {
          ok: true,
          phase: 'dry_run_plan',
          env: envCfg.alias,
          target,
          action,
          chaJianId: existing.chaJianId,
          pluginName: existing.chaJianMc,
          currentQiYongBz: existing.qiYongBz,
          anchorMappingsToDisable: (existing.maoDianCjDzList || []).length,
          preservedWenJianId2: existing.wenJianId2,
          confirmToken: issued.confirmToken,
          confirmExpiresAt: issued.expiresAt,
        },
        envCfg._secrets
      );
    }

    tokenStore.consumeConfirmToken({
      confirmToken: args.confirmToken,
      tool: 'his_plugin_disable_or_rollback',
      payload: confirmPayload,
    });

    // Constraint 2: Preserve every original duiZhaoId + dtoState=1 + qiYongBz=0 AND pass original wenJianId2 to faBuCj!
    const disabledDzList = (existing.maoDianCjDzList || []).map((dz) => ({
      ...dz,
      dtoState: 1,
      qiYongBz: 0,
    }));

    await hisClient.saveChaJianList([
      {
        chaJianId: existing.chaJianId,
        qiYongBz: 0,
        dtoState: 1,
        maoDianCjDzList: disabledDzList,
      },
    ]);
    await hisClient.faBuCj({
      chaJianId: existing.chaJianId,
      wenJianId2: existing.wenJianId2,
      dtoState: 1,
    });

    // Post-write readback verification
    const [rbPage, rbJl] = await Promise.all([
      hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId: id }),
      hisClient.getChaJianJl({ chaJianId: id, onlyfaBu: 1, pageIndex: 1, pageSize: 5 }),
    ]);
    const rbPlugin = (rbPage?.list || []).find((p) => String(p.chaJianId) === String(id)) || {};
    const latestJl = (rbJl?.list || [])[0] || null;
    const allDzDisabled = (rbPlugin.maoDianCjDzList || []).every((d) => Number(d.qiYongBz) === 0);

    return redactSecrets(
      {
        ok: Number(rbPlugin.qiYongBz) === 0 && allDzDisabled && Number(latestJl?.qiYongBz) === 0,
        phase: 'disabled_and_verified',
        env: envCfg.alias,
        chaJianId: id,
        pluginName: rbPlugin.chaJianMc,
        qiYongBz: rbPlugin.qiYongBz,
        allAnchorMappingsDisabled: allDzDisabled,
        preservedWenJianId2: rbPlugin.wenJianId2,
        latestFaBuBb: rbPlugin.faBuBb || '',
        latestPublishRecordQiYongBz: latestJl?.qiYongBz ?? null,
      },
      envCfg._secrets
    );
  }

  // ---- Target 2: Frontend Plugin Atomic 3-Way Rollback ----
  if (target === 'frontend_plugin' && action === 'rollback') {
    if (!backupRef) throw new Error('frontend_plugin rollback 必须提供 backupRef（beiFenId 或备份文件路径）');

    const page = await hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId: id });
    const existing = (page?.list || []).find((p) => String(p.chaJianId) === String(id));
    if (!existing) throw Object.assign(new Error(`插件 chaJianId=${id} 不存在`), { code: 'PLUGIN_NOT_FOUND' });

    let backupObj = null;
    if (fs.existsSync(backupRef) && fs.statSync(backupRef).isFile()) {
      backupObj = JSON.parse(fs.readFileSync(backupRef, 'utf8'));
    } else {
      const backups = await hisClient.getChaJianBackup(id);
      backupObj = (Array.isArray(backups) ? backups : []).find((b) => String(b.beiFenId) === String(backupRef)) || null;
    }
    if (!backupObj) {
      throw Object.assign(new Error(`未找到指定备份 backupRef=${backupRef}`), { code: 'BACKUP_NOT_FOUND' });
    }

    // Constraint 2: Strictly enforce backup.chaJianId === id & JS syntax precheck!
    if (String(backupObj.chaJianId || '') !== String(id)) {
      throw Object.assign(
        new Error(`防串备份硬拦截：备份所属 chaJianId=${backupObj.chaJianId} 与目标 id=${id} 不一致！`),
        { code: 'BACKUP_CHAJIAN_ID_MISMATCH' }
      );
    }
    const backupCode = String(backupObj.chaJianNr || '');
    if (!backupCode.trim()) {
      throw Object.assign(new Error('备份源码内容为空，拒绝回滚。'), { code: 'BACKUP_EMPTY_SOURCE' });
    }
    try {
      new vm.Script(backupCode, { filename: 'rollback_backup.js' });
    } catch (err) {
      throw Object.assign(new Error(`备份源码 JS 语法预检失败，拒绝回滚: ${err.message}`), {
        code: 'BACKUP_SYNTAX_ERROR',
      });
    }

    const backupSha256 = sha256Hex(backupCode);

    if (!args.confirmToken) {
      const issued = tokenStore.issueConfirmToken({ tool: 'his_plugin_disable_or_rollback', payload: confirmPayload });
      return redactSecrets(
        {
          ok: true,
          phase: 'dry_run_plan',
          env: envCfg.alias,
          target,
          action,
          chaJianId: id,
          pluginName: existing.chaJianMc,
          backupRef,
          backupChaJianId: backupObj.chaJianId,
          backupSha256,
          syntaxPrecheckPassed: true,
          confirmToken: issued.confirmToken,
          confirmExpiresAt: issued.expiresAt,
        },
        envCfg._secrets
      );
    }

    tokenStore.consumeConfirmToken({
      confirmToken: args.confirmToken,
      tool: 'his_plugin_disable_or_rollback',
      payload: confirmPayload,
    });

    // Synchronous 3-store restore: OSS wenJianId + OSS wenJianId2(conCatjs) + DB saveChaJianFileList + saveChaJianList + faBuCj
    const stamp = Date.now();
    const newWen1 = await hisClient.uploadOssText(backupCode, `rollback_raw_${stamp}.js`, 'SFCJ');
    const newWen2 = await hisClient.uploadOssText(conCatjs(backupCode), `rollback_run_${stamp}.js`, 'SFCJ');

    await hisClient.saveChaJianFileList([
      {
        dtoState: 1,
        chaJianId: existing.chaJianId,
        chaJianMc: existing.chaJianMc,
        chaJianNr: backupCode,
      },
    ]);
    await hisClient.saveChaJianList([
      {
        chaJianId: existing.chaJianId,
        wenJianId: newWen1,
        wenJianId2: newWen2,
        dtoState: 1,
      },
    ]);
    await hisClient.faBuCj({
      chaJianId: existing.chaJianId,
      wenJianId2: newWen2,
      dtoState: 1,
    });

    // 3-way hash readback verification
    const [rbFile, rbOss1, rbOss2, rbPage] = await Promise.all([
      hisClient.getChaJianFile(id),
      hisClient.downloadOssContent(newWen1),
      hisClient.downloadOssContent(newWen2),
      hisClient.getChaJianPage({ pageIndex: 1, pageSize: 10, chaJianId: id }),
    ]);
    const consistency = comparePluginSourceConsistency({
      dbContent: rbFile?.chaJianNr ?? null,
      ossWenJian1: typeof rbOss1 === 'string' ? rbOss1 : null,
      ossWenJian2: typeof rbOss2 === 'string' ? rbOss2 : null,
    });
    const rbPlugin = (rbPage?.list || []).find((p) => String(p.chaJianId) === String(id)) || {};

    return redactSecrets(
      {
        ok: consistency.isConsistent && consistency.hashes.dbSha256 === backupSha256,
        phase: 'rolled_back_and_verified',
        env: envCfg.alias,
        chaJianId: id,
        backupRef,
        expectedBackupSha256: backupSha256,
        wenJianId: newWen1,
        wenJianId2: newWen2,
        faBuBb: rbPlugin.faBuBb || '',
        consistency,
      },
      envCfg._secrets
    );
  }

  // ---- Target 3: MagicAPI Rollback ----
  if (target === 'magic_api' && action === 'rollback') {
    if (!backupRef || !fs.existsSync(backupRef)) {
      throw Object.assign(new Error(`MagicAPI rollback 必须提供存在的本地备份文件路径: ${backupRef || '(empty)'}`), {
        code: 'MAGIC_BACKUP_NOT_FOUND',
      });
    }
    const backupResource = JSON.parse(fs.readFileSync(backupRef, 'utf8'));
    if (String(backupResource.id || '') !== String(id)) {
      throw Object.assign(
        new Error(`MagicAPI 备份资源 id=${backupResource.id} 与目标 id=${id} 不一致，拒绝回滚。`),
        { code: 'MAGIC_BACKUP_ID_MISMATCH' }
      );
    }

    const remoteBefore = await magicClient.getResourceFile(id);
    if (expectedCurrentSha256 && remoteBefore.resourceSha256 !== expectedCurrentSha256) {
      throw Object.assign(
        new Error(`防并发覆盖拦截：远端当前哈希=${remoteBefore.resourceSha256}，与预期 ${expectedCurrentSha256} 不一致（可能已被他人修改）。`),
        { code: 'MAGIC_ROLLBACK_CONCURRENT_CONFLICT' }
      );
    }

    if (!args.confirmToken) {
      const issued = tokenStore.issueConfirmToken({ tool: 'his_plugin_disable_or_rollback', payload: confirmPayload });
      return redactSecrets(
        {
          ok: true,
          phase: 'dry_run_plan',
          env: envCfg.alias,
          target,
          action,
          id,
          remoteCurrentSha256: remoteBefore.resourceSha256,
          backupResourceSha256: fingerprintMagicResource(backupResource),
          confirmToken: issued.confirmToken,
          confirmExpiresAt: issued.expiresAt,
        },
        envCfg._secrets
      );
    }

    tokenStore.consumeConfirmToken({
      confirmToken: args.confirmToken,
      tool: 'his_plugin_disable_or_rollback',
      payload: confirmPayload,
    });

    await magicClient.saveApiEncoded(backupResource);
    const remoteAfter = await magicClient.getResourceFile(id);
    const normBackup = normalizeMagicScriptLines(backupResource.script || '');
    const normAfter = normalizeMagicScriptLines(remoteAfter.resource.script || '');
    if (normAfter !== normBackup) {
      throw Object.assign(new Error('MagicAPI 回滚后回读脚本不一致，回滚未生效。'), {
        code: 'MAGIC_ROLLBACK_READBACK_MISMATCH',
      });
    }

    return redactSecrets(
      {
        ok: true,
        phase: 'rolled_back_and_verified',
        env: envCfg.alias,
        id,
        beforeRollbackSha256: remoteBefore.resourceSha256,
        afterRollbackSha256: remoteAfter.resourceSha256,
        normalizedScriptVerified: true,
      },
      envCfg._secrets
    );
  }

  throw Object.assign(new Error(`不支持的操作组合: target=${target}, action=${action}`), {
    code: 'UNSUPPORTED_ACTION',
  });
}

async function handleDiagnoseEnv(args, deps) {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const localReport = {
    sandbox_ready: true,
    nodeVersion: process.versions.node,
    nodeMajor,
    nodeOk: nodeMajor >= 18,
    toolCount: TOOL_DEFINITIONS.length,
    dfAppPluginMemberCount: DFAPP_PLUGIN_44_MEMBERS.length,
    loadedSessionAliases: listSessionEnvAliases(),
    playwright: detectPlaywrightPath(deps.env || process.env),
  };

  if (!args.env && !args.envDocPath && !deps.envCfg) {
    return {
      ok: localReport.sandbox_ready && localReport.nodeOk,
      mode: 'local_selfcheck',
      ...localReport,
    };
  }

  const { envCfg, hisClient, magicClient } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  localReport.loadedSessionAliases = listSessionEnvAliases();
  const fetcher = deps.fetcher || fetch;
  const checks = {
    his_gateway: { ok: false },
    cdn_monaco: { ok: false },
    anchors: { ok: false },
    plugin_consistency: { ok: true, skipped: !args.chaJianId },
    empty_pk_dirty_row: { checked: false, hasDirtyRow: false },
    magic_api: { ok: false },
  };

  // 1. HIS Gateway + CDN Monaco probe
  try {
    await hisClient.ensureBearerToken();
    checks.his_gateway = { ok: true, gatewayUrl: envCfg.gatewayUrl, yuanQuId: envCfg.yuanQuId };

    // CDN check via diZhiPz('cdn地址')
    try {
      const cdnRes = await hisClient.getDiZhiPzList('cdn地址');
      const cdnEntry = (cdnRes?.list || [])[0];
      const cdnUrl = cdnEntry?.diZhi || '';
      if (cdnUrl) {
        const loaderUrl = `${cdnUrl.replace(/\/+$/, '')}/monaco-editor/min/vs/loader.js`;
        const altLoaderUrl = `${cdnUrl.replace(/\/+$/, '')}/vs/loader.js`;
        let headStatus = null;
        let reachable = false;
        let probedUrl = loaderUrl;
        for (const candidate of [loaderUrl, altLoaderUrl, cdnUrl]) {
          try {
            const resp = await fetcher(candidate, { method: 'HEAD', signal: AbortSignal.timeout(5000) });
            headStatus = resp.status;
            probedUrl = candidate;
            if (resp.ok) {
              reachable = true;
              break;
            }
          } catch {
            // try next candidate
          }
        }
        checks.cdn_monaco = { ok: reachable, cdnUrl, probedUrl, httpStatus: headStatus };
      } else {
        checks.cdn_monaco = { ok: false, reason: 'diZhiPz("cdn地址") 未配置' };
      }
    } catch (err) {
      checks.cdn_monaco = { ok: false, reason: err.message };
    }

    // 2. Anchors + conflict codes
    try {
      const mdPage = await hisClient.getMaoDianPage({ pageIndex: 1, pageSize: 999 });
      const list = mdPage?.list || [];
      const conflicts = list.filter((a) => KNOWN_ANCHOR_CONFLICT_CODES.has(String(a.maoDianDm || '')));
      const targetAnchor = args.maoDianDm
        ? list.filter((a) => String(a.maoDianDm || '') === String(args.maoDianDm))
        : null;
      checks.anchors = {
        ok: true,
        totalAnchors: list.length,
        enabledAnchors: list.filter((a) => Number(a.qiYongBz) === 1).length,
        knownConflictRows: conflicts.length,
        ...(targetAnchor ? { matchedTargetAnchors: targetAnchor.map((a) => ({ maoDianId: a.maoDianId, maoDianDm: a.maoDianDm, xiTongId: a.xiTongId, qiYongBz: a.qiYongBz })) } : {}),
      };
    } catch (err) {
      checks.anchors = { ok: false, reason: err.message };
    }

    // 3. Check empty-PK dirty row in gy_chajian_file (pure read-only /gy-jichufw)
    try {
      const emptyFile = await hisClient.getChaJianFile('');
      checks.empty_pk_dirty_row = {
        checked: true,
        hasDirtyRow: Boolean(emptyFile && emptyFile.chaJianNr),
        note: emptyFile && emptyFile.chaJianNr ? '检测到 gy_chajian_file 存在 chaJianId="" 空主键脏行（由网页旧版保存序产生）' : '无空主键脏行',
      };
    } catch {
      checks.empty_pk_dirty_row = { checked: true, hasDirtyRow: false, note: '无空主键脏行' };
    }

    // 4. Optional plugin DB/OSS split-brain & scope check
    if (args.chaJianId) {
      const det = await handleGetPluginDetail({ env: args.env, chaJianId: args.chaJianId, includeSource: false }, { ...deps, envCfg, hisClient });
      const scopes = det.plugin.chaJianSyFwList || [];
      const hasGlobalScope = scopes.some((s) => Number(s.fanWeiLx) === 0 && Number(s.qiYongBz) !== 0);
      const matchesYuanQu = hasGlobalScope || scopes.some((s) => Number(s.fanWeiLx) === 2 && String(s.yuanQuId) === String(envCfg.yuanQuId) && Number(s.qiYongBz) !== 0);
      checks.plugin_consistency = {
        ok: det.consistency.isConsistent,
        skipped: false,
        splitBrainStatus: det.consistency.splitBrainStatus,
        hashes: det.consistency.hashes,
        scopeCount: scopes.length,
        matchesCurrentYuanQu: matchesYuanQu,
        findings: det.consistency.findings,
      };
    }
  } catch (err) {
    checks.his_gateway = { ok: false, reason: redactSecrets(err.message, envCfg._secrets) };
  }

  // 5. MagicAPI :9059 check
  if (envCfg.magicBaseUrl) {
    try {
      const login = await magicClient.login();
      const tree = await magicClient.getResourceTree();
      let magicPathCheck = null;
      if (args.magicPath) {
        const norm = joinApiPath(args.magicPath);
        const hit = tree.apis.find((a) => joinApiPath(a.fullPath) === norm);
        magicPathCheck = { path: norm, found: Boolean(hit), id: hit?.id || null, method: hit?.method || null };
      }
      checks.magic_api = {
        ok: true,
        magicBaseUrl: envCfg.magicBaseUrl,
        hasMagicToken: login.hasMagicToken,
        tokenMode: login.tokenMode,
        warning: login.warning,
        groupCount: tree.groups.length,
        apiCount: tree.apis.length,
        datasourceCount: tree.datasources.length,
        magicPathCheck,
      };
    } catch (err) {
      checks.magic_api = { ok: false, magicBaseUrl: envCfg.magicBaseUrl, reason: redactSecrets(err.message, envCfg._secrets) };
    }
  } else {
    checks.magic_api = { ok: false, skipped: true, reason: '未配置 MAGIC_BASE_URL' };
  }

  return redactSecrets(
    {
      ok: Boolean(localReport.sandbox_ready && checks.his_gateway.ok && (checks.magic_api.ok || checks.magic_api.skipped)),
      mode: 'hospital_full_diagnose',
      env: envCfg.toSafeSummary(),
      local: localReport,
      checks,
    },
    envCfg._secrets
  );
}

async function handleVerifyBrowser(args, deps) {
  const { envCfg } = createClients({ env: args.env, envDocPath: args.envDocPath }, deps);
  if (deps.runBrowserVerificationFn) {
    return deps.runBrowserVerificationFn({ ...args, envCfg });
  }
  return runBrowserVerification({
    envCfg,
    chaJianId: args.chaJianId,
    maoDianDm: args.maoDianDm,
    xiTongId: args.xiTongId || '',
    testPageRoute: args.testPageRoute || '',
    magicPath: args.magicPath || '',
    verifyNoLeakForNormalUser: args.verifyNoLeakForNormalUser !== false,
    evidenceDir: args.evidenceDir || '',
    systemName: args.systemName || '',
    env: deps.env || process.env,
  });
}

export { assertNonDbaUserForNoLeakCheck };
