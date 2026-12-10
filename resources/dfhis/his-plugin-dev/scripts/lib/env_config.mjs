import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadHospitalEnvDoc } from './env_doc_loader.mjs';

// Process-local in-memory session registry (strictly volatile; destroyed on process exit, NEVER persisted)
const sessionEnvRegistry = new Map();
const sessionSecretsByAlias = new Map();
const runtimeDynamicSecrets = new Set();

function sessionLookupKey(alias) {
  return String(alias || '').trim().toLowerCase();
}

function collectAllSessionSecrets() {
  const out = [];
  for (const list of sessionSecretsByAlias.values()) {
    for (const s of list) {
      if (s) out.push(s);
    }
  }
  for (const s of runtimeDynamicSecrets) {
    if (s) out.push(s);
  }
  return out;
}

export function registerRuntimeSecret(secret) {
  if (typeof secret === 'string' && secret.trim()) {
    runtimeDynamicSecrets.add(secret.trim());
  }
}

export function getSessionEnvEntry(alias) {
  const key = sessionLookupKey(alias);
  if (!key) return null;
  return sessionEnvRegistry.get(key) || null;
}

export function listSessionEnvAliases() {
  return [...sessionEnvRegistry.values()].map((e) => e.alias);
}

export function clearSessionEnvRegistry() {
  sessionEnvRegistry.clear();
  sessionSecretsByAlias.clear();
  runtimeDynamicSecrets.clear();
}

/**
 * Load a local hospital environment doc (.md / .txt / .env) strictly into process memory.
 * - Atomically overwrites existing entry & refreshes secret redaction set for the same alias.
 * - NEVER writes to environments.json or any disk file.
 * - Returns pure redacted summary with ZERO plaintext passwords, tokens, or raw document content.
 */
export function loadEnvDocIntoSession({ filePath, alias, homedir } = {}) {
  const parsed = loadHospitalEnvDoc(filePath, { alias, homedir });
  const key = sessionLookupKey(parsed.alias);
  const secrets = [...new Set(parsed._secrets || [])];

  const entry = {
    alias: parsed.alias,
    gatewayUrl: parsed.gatewayUrl,
    portalUrl: parsed.portalUrl,
    magicBaseUrl: parsed.magicBaseUrl,
    magicRuntimeBaseUrl: parsed.magicRuntimeBaseUrl,
    yuanQuId: parsed.yuanQuId,
    yingYongId: parsed.yingYongId,
    xiTongId: parsed.xiTongId,
    tenantId: parsed.tenantId,
    loginPath: parsed.loginPath,
    systemName: parsed.systemName,
    hisAuth: { ...parsed.hisAuth },
    hisNormalAuth: { ...parsed.hisNormalAuth },
    magicAuth: { ...parsed.magicAuth },
    parsedFields: [...parsed.parsedFields],
    sources: { ...parsed.sources },
    ignoredFields: [...parsed.ignoredFields],
    warnings: [...parsed.warnings],
    sourceFileName: parsed.sourceFileName,
    loadedAt: new Date().toISOString(),
    _secrets: secrets,
  };

  // Atomic overwrite of session entry + synchronized refresh of redaction secret set
  sessionEnvRegistry.set(key, entry);
  sessionSecretsByAlias.set(key, secrets);

  const summary = redactSecrets(
    {
      ok: true,
      alias: entry.alias,
      gatewayUrl: entry.gatewayUrl || null,
      portalUrl: entry.portalUrl || null,
      magicBaseUrl: entry.magicBaseUrl || null,
      magicRuntimeBaseUrl: entry.magicRuntimeBaseUrl || null,
      yuanQuId: entry.yuanQuId,
      yingYongId: entry.yingYongId,
      xiTongId: entry.xiTongId,
      tenantId: entry.tenantId,
      hasHisCredentials: entry.hisAuth.hasCredentials,
      hasNormalUserCredentials: entry.hisNormalAuth.hasCredentials,
      hasMagicCredentials: entry.magicAuth.hasCredentials,
      parsedFields: entry.parsedFields,
      sources: entry.sources,
      ignoredFields: entry.ignoredFields,
      warnings: entry.warnings,
      sourceFileName: entry.sourceFileName,
      inMemoryOnly: true,
      nextStep: `已将医院配置载入当前 MCP 会话内存（不落盘、退出即销毁）。后续直接传 env: "${entry.alias}" 调用任意工具即可。`,
    },
    secrets
  );

  return { entry, summary };
}

const SENSITIVE_KEY_RX = /(passw(?:or)?d|passphrase|pwd|secret|token|authorization|magic[-_]?token|cookie|api[-_]?key|private[-_]?key|credential)/i;
const SAFE_NON_SECRET_KEYS = new Set([
  'confirmToken',
  'tokenMode',
  'hasMagicToken',
  'verification_hash',
  'hasHisCredentials',
  'hasNormalUserCredentials',
  'hasMagicCredentials',
]);
const PROTECTED_STRUCTURAL_KEYS = new Set([
  'chaJianId',
  'wenJianId',
  'wenJianId2',
  'chaJianFwId',
  'duiZhaoId',
  'maoDianId',
  'jiLuId',
  'confirmToken',
  'verification_hash',
  'chaJianPz',
  'chaJianPzJson',
  'timeout',
  'faBuBb',
  'banBen',
  'id',
  'groupId',
]);

function isProtectedStructuralKey(key) {
  if (!key || typeof key !== 'string') return false;
  return PROTECTED_STRUCTURAL_KEYS.has(key) || /Sha256$/i.test(key);
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value ?? '', 'utf8').digest('hex');
}

export function canonicalValue(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalValue);
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) {
      if (value[k] !== undefined) {
        out[k] = canonicalValue(value[k]);
      }
    }
    return out;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value));
}

export function redactSecrets(input, extraSecrets = []) {
  // P1-5: NEVER run unanchored global substring replacement for short (<8 chars) or pure-numeric passwords,
  // which corrupt business/technical values such as `"timeout":"20000"` or snowflake IDs.
  // Only high-entropy long secrets (length >= 8 and non-numeric) are globally scrubbed from free text.
  const combinedSecrets = [...collectAllSessionSecrets(), ...(extraSecrets || [])];
  const highEntropySecrets = [...new Set(combinedSecrets)]
    .filter((s) => typeof s === 'string' && s.length >= 8 && !/^\d+$/.test(s))
    .sort((a, b) => b.length - a.length);

  function scrubString(str, skipFreeTextSecrets = false) {
    let out = str;
    if (!skipFreeTextSecrets) {
      for (const sec of highEntropySecrets) {
        if (out.includes(sec)) {
          out = out.split(sec).join('[REDACTED]');
        }
      }
    }
    out = out.replace(/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, 'Bearer [REDACTED]');
    out = out.replace(/(magic[-_]?token\s*[:=]\s*)[^\s,;"'\}]+/gi, '$1[REDACTED]');
    out = out.replace(/((?:passw(?:or)?d|passphrase|pwd|secret|api[-_]?key|access[-_]?token)\s*[:=]\s*)[^\s,;"'\}&]+/gi, '$1[REDACTED]');
    return out;
  }

  function walk(val, seen = new WeakSet(), parentKey = '') {
    if (val === null || val === undefined) return val;
    if (typeof val === 'string') return scrubString(val, isProtectedStructuralKey(parentKey));
    if (typeof val !== 'object') return val;
    if (seen.has(val)) return '[Circular]';
    seen.add(val);
    if (Array.isArray(val)) return val.map((item) => walk(item, seen, parentKey));
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (!SAFE_NON_SECRET_KEYS.has(k) && SENSITIVE_KEY_RX.test(k)) {
        out[k] = v ? '[REDACTED]' : '';
      } else {
        out[k] = walk(v, seen, k);
      }
    }
    return out;
  }

  return walk(input);
}

export function parseEnvFileContent(text) {
  const map = {};
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
    const eq = cleaned.indexOf('=');
    if (eq <= 0) continue;
    const key = cleaned.slice(0, eq).trim();
    let val = cleaned.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
      (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
    ) {
      val = val.slice(1, -1);
    }
    if (key) {
      map[key] = val;
    }
  }
  return map;
}

function readControlledEnvFile(filePath) {
  if (!filePath) return {};
  const expanded = filePath.startsWith('~/')
    ? path.join(os.homedir(), filePath.slice(2))
    : path.resolve(filePath);
  if (!fs.existsSync(expanded)) return {};
  const st = fs.statSync(expanded);
  if (!st.isFile()) return {};
  return parseEnvFileContent(fs.readFileSync(expanded, 'utf8'));
}

function loadNonSecretAliasesConfig(configPath) {
  const defaultPath = path.join(os.homedir(), '.config', 'his-plugin-dev', 'environments.json');
  const target = configPath || process.env.HIS_PLUGIN_DEV_CONFIG || defaultPath;
  if (!target || !fs.existsSync(target)) {
    return { configPath: target, aliases: {}, warnings: [] };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
    const warnings = [];
    const aliases = {};
    const src = raw && typeof raw === 'object' ? (raw.environments || raw) : {};
    for (const [alias, cfg] of Object.entries(src)) {
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) continue;
      const clean = {};
      for (const [k, v] of Object.entries(cfg)) {
        if (SENSITIVE_KEY_RX.test(k)) {
          warnings.push(`环境配置 ${alias} 中检测到敏感键 ${k}，已忽略（凭据禁止落盘，请改用进程环境变量或 0600 env 文件）。`);
          continue;
        }
        clean[k] = v;
      }
      aliases[alias] = clean;
    }
    return { configPath: target, aliases, warnings };
  } catch (err) {
    return {
      configPath: target,
      aliases: {},
      warnings: [`读取环境配置文件失败（已忽略）: ${err.message}`],
    };
  }
}

export function normalizeAliasKey(envAlias) {
  return String(envAlias || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function pickFirst(sources, keys) {
  for (const key of keys) {
    for (const src of sources) {
      if (!src) continue;
      const val = src[key];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return String(val).trim();
      }
    }
  }
  return '';
}

function validateHttpUrl(rawUrl, fieldName) {
  if (!rawUrl) return '';
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${fieldName} 不是合法 URL`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error(`${fieldName} 仅支持 http/https 协议`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${fieldName} 禁止在 URL 中内嵌凭据`);
  }
  return parsed.href.replace(/\/+$/, '');
}

/**
 * Resolve hospital environment connection config + in-memory credentials.
 * Priority:
 *   1. Explicit `envDocPath` (loaded into in-memory session registry)
 *   2. In-memory session registry (previously loaded via `his_plugin_load_env_doc`)
 *   3. Legacy `environments.json` + process env (`HIS_*`/`MAGIC_*`) / `HIS_PLUGIN_DEV_ENV_FILE`
 * NEVER persists credentials; NEVER reads deprecated UNIVERSAL_PWD.
 */
export function resolveEnvConfig(envInput, options = {}) {
  const procEnv = options.env || process.env;
  const inlineObj = envInput && typeof envInput === 'object' && !Array.isArray(envInput) ? envInput : null;
  const explicitDocPath = String(
    options.envDocPath || inlineObj?.envDocPath || inlineObj?.env_doc_path || ''
  ).trim();
  const requestedAlias = typeof envInput === 'string'
    ? envInput.trim()
    : String(inlineObj?.alias || inlineObj?.env || '').trim();

  // Priority 1: Explicit envDocPath (loads/updates in-memory session registry)
  let sessionEntry = null;
  let configSource = 'env_and_config';
  if (explicitDocPath) {
    const loaded = loadEnvDocIntoSession({
      filePath: explicitDocPath,
      alias: requestedAlias || undefined,
      homedir: options.homedir,
    });
    sessionEntry = loaded.entry;
    configSource = 'env_doc_path';
  } else if (requestedAlias) {
    // Priority 2: In-memory session registry loaded via `his_plugin_load_env_doc`
    const hit = getSessionEnvEntry(requestedAlias);
    if (hit) {
      sessionEntry = hit;
      configSource = 'session_memory';
    }
  }

  if (sessionEntry) {
    const alias = sessionEntry.alias;
    const gatewayUrl = validateHttpUrl(
      inlineObj?.gatewayUrl || inlineObj?.gateway_url || sessionEntry.gatewayUrl || '',
      'gatewayUrl'
    );
    const portalUrl = validateHttpUrl(
      inlineObj?.portalUrl || inlineObj?.portal_url || sessionEntry.portalUrl || '',
      'portalUrl'
    );
    const magicBaseUrl = validateHttpUrl(
      inlineObj?.magicBaseUrl ||
        inlineObj?.magic_base_url ||
        inlineObj?.oapiBaseUrl ||
        inlineObj?.oapi_base_url ||
        sessionEntry.magicBaseUrl ||
        '',
      'magicBaseUrl'
    );
    const magicRuntimeBaseUrl = validateHttpUrl(
      inlineObj?.magicRuntimeBaseUrl ||
        inlineObj?.magic_runtime_base_url ||
        sessionEntry.magicRuntimeBaseUrl ||
        (magicBaseUrl ? magicBaseUrl.replace(/\/magic\/web$/i, '') : ''),
      'magicRuntimeBaseUrl'
    );

    const yuanQuId = inlineObj?.yuanQuId || sessionEntry.yuanQuId || '1';
    const yingYongId = inlineObj?.yingYongId || sessionEntry.yingYongId || '00';
    const xiTongId = inlineObj?.xiTongId || sessionEntry.xiTongId || '00';
    const tenantId = inlineObj?.tenantId || sessionEntry.tenantId || yuanQuId;
    const loginPath = inlineObj?.loginPath || sessionEntry.loginPath || '/df-authorization/userLogin';
    const systemName = inlineObj?.systemName || sessionEntry.systemName || '';
    const secrets = [...(sessionEntry._secrets || [])];

    return {
      alias,
      configSource,
      gatewayUrl,
      portalUrl,
      magicBaseUrl,
      magicRuntimeBaseUrl,
      yuanQuId,
      yingYongId,
      xiTongId,
      tenantId,
      loginPath,
      systemName,
      hisAuth: { ...sessionEntry.hisAuth },
      hisNormalAuth: { ...sessionEntry.hisNormalAuth },
      magicAuth: { ...sessionEntry.magicAuth },
      warnings: [...(sessionEntry.warnings || [])],
      _secrets: secrets,
      toSafeSummary() {
        return {
          alias: this.alias,
          configSource: this.configSource,
          gatewayUrl: this.gatewayUrl || null,
          portalUrl: this.portalUrl || null,
          magicBaseUrl: this.magicBaseUrl || null,
          magicRuntimeBaseUrl: this.magicRuntimeBaseUrl || null,
          yuanQuId: this.yuanQuId,
          yingYongId: this.yingYongId,
          xiTongId: this.xiTongId,
          tenantId: this.tenantId,
          hasHisCredentials: this.hisAuth.hasCredentials,
          hasNormalUserCredentials: this.hisNormalAuth.hasCredentials,
          hasMagicCredentials: this.magicAuth.hasCredentials,
          warnings: this.warnings,
        };
      },
    };
  }

  // Priority 3: Legacy environments.json + process env + HIS_PLUGIN_DEV_ENV_FILE (100% backward compatible)
  const alias = requestedAlias;
  const aliasKey = normalizeAliasKey(alias);

  const { aliases, warnings } = loadNonSecretAliasesConfig(options.configPath);
  const fileAliasCfg = (alias && (aliases[alias] || aliases[alias.toLowerCase()])) || {};

  // Optional 0600 env files pointed to by controlled env vars (never bundled in repo)
  const aliasEnvFile = aliasKey ? procEnv[`HIS_PLUGIN_DEV_ENV_FILE_${aliasKey}`] : '';
  const globalEnvFile = procEnv.HIS_PLUGIN_DEV_ENV_FILE || '';
  const fileVarsAlias = readControlledEnvFile(aliasEnvFile);
  const fileVarsGlobal = readControlledEnvFile(globalEnvFile);
  const sources = [procEnv, fileVarsAlias, fileVarsGlobal];

  const prefixed = (prefix, suffix) => (aliasKey ? [`${prefix}_${aliasKey}_${suffix}`, `${prefix}_${suffix}`] : [`${prefix}_${suffix}`]);

  const gatewayUrl = validateHttpUrl(
    inlineObj?.gatewayUrl ||
      inlineObj?.gateway_url ||
      pickFirst(sources, prefixed('HIS', 'GATEWAY_URL')) ||
      fileAliasCfg.gatewayUrl ||
      fileAliasCfg.gateway_url ||
      '',
    'gatewayUrl'
  );

  const portalUrl = validateHttpUrl(
    inlineObj?.portalUrl ||
      inlineObj?.portal_url ||
      pickFirst(sources, prefixed('HIS', 'PORTAL_URL')) ||
      fileAliasCfg.portalUrl ||
      fileAliasCfg.portal_url ||
      '',
    'portalUrl'
  );

  const magicBaseUrl = validateHttpUrl(
    inlineObj?.magicBaseUrl ||
      inlineObj?.magic_base_url ||
      inlineObj?.oapiBaseUrl ||
      inlineObj?.oapi_base_url ||
      pickFirst(sources, [
        ...prefixed('MAGIC', 'BASE_URL'),
        ...prefixed('HIS', 'MAGIC_BASE_URL'),
        ...prefixed('HIS', 'OAPI_BASE_URL'),
      ]) ||
      fileAliasCfg.magicBaseUrl ||
      fileAliasCfg.magic_base_url ||
      fileAliasCfg.oapiBaseUrl ||
      fileAliasCfg.oapi_base_url ||
      '',
    'magicBaseUrl'
  );

  const magicRuntimeBaseUrl = validateHttpUrl(
    inlineObj?.magicRuntimeBaseUrl ||
      inlineObj?.magic_runtime_base_url ||
      pickFirst(sources, prefixed('MAGIC', 'RUNTIME_BASE_URL')) ||
      fileAliasCfg.magicRuntimeBaseUrl ||
      fileAliasCfg.magic_runtime_base_url ||
      (magicBaseUrl ? magicBaseUrl.replace(/\/magic\/web$/i, '') : ''),
    'magicRuntimeBaseUrl'
  );

  // Credentials ONLY from process env or explicit 0600 env file (never from environments.json or inline tool args)
  // Strictly exclude UNIVERSAL_PWD per credential hygiene rule.
  const hisUsername = pickFirst(sources, [
    ...prefixed('HIS', 'USERNAME'),
    ...(aliasKey ? [`DFHIS_${aliasKey}_USERNAME`] : []),
    'DFHIS_USERNAME',
  ]);
  const hisPassword = pickFirst(sources, [
    ...prefixed('HIS', 'PASSWORD'),
    ...(aliasKey ? [`DFHIS_${aliasKey}_PASSWORD`] : []),
    'DFHIS_PASSWORD',
  ]);
  const hisBearerToken = pickFirst(sources, [
    ...prefixed('HIS', 'BEARER_TOKEN'),
    ...prefixed('HIS', 'TOKEN'),
  ]);

  const hisNormalUsername = pickFirst(sources, [
    ...prefixed('HIS', 'NORMAL_USERNAME'),
    ...(aliasKey ? [`DFHIS_${aliasKey}_NORMAL_USERNAME`] : []),
    'DFHIS_NORMAL_USERNAME',
  ]);
  const hisNormalPassword = pickFirst(sources, [
    ...prefixed('HIS', 'NORMAL_PASSWORD'),
    ...(aliasKey ? [`DFHIS_${aliasKey}_NORMAL_PASSWORD`] : []),
    'DFHIS_NORMAL_PASSWORD',
  ]);

  const magicUsername = pickFirst(sources, prefixed('MAGIC', 'USERNAME'));
  const magicPassword = pickFirst(sources, prefixed('MAGIC', 'PASSWORD'));

  const yuanQuId =
    inlineObj?.yuanQuId ||
    pickFirst(sources, prefixed('HIS', 'YUANQU_ID')) ||
    fileAliasCfg.yuanQuId ||
    '1';
  const yingYongId =
    inlineObj?.yingYongId ||
    pickFirst(sources, prefixed('HIS', 'YINGYONG_ID')) ||
    fileAliasCfg.yingYongId ||
    '00';
  const xiTongId =
    inlineObj?.xiTongId ||
    pickFirst(sources, prefixed('HIS', 'XITONG_ID')) ||
    fileAliasCfg.xiTongId ||
    '00';
  const tenantId =
    inlineObj?.tenantId ||
    pickFirst(sources, prefixed('HIS', 'TENANT_ID')) ||
    fileAliasCfg.tenantId ||
    yuanQuId;
  const loginPath =
    inlineObj?.loginPath ||
    pickFirst(sources, prefixed('HIS', 'LOGIN_PATH')) ||
    fileAliasCfg.loginPath ||
    '/df-authorization/userLogin';
  const systemName =
    inlineObj?.systemName ||
    pickFirst(sources, prefixed('HIS', 'SYSTEM_NAME')) ||
    fileAliasCfg.systemName ||
    '';

  const secrets = [hisPassword, hisBearerToken, hisNormalPassword, magicPassword].filter(Boolean);

  return {
    alias: alias || 'default',
    gatewayUrl,
    portalUrl,
    magicBaseUrl,
    magicRuntimeBaseUrl,
    yuanQuId,
    yingYongId,
    xiTongId,
    tenantId,
    loginPath,
    systemName,
    hisAuth: {
      username: hisUsername,
      password: hisPassword,
      bearerToken: hisBearerToken,
      hasCredentials: Boolean(hisBearerToken || (hisUsername && hisPassword)),
    },
    hisNormalAuth: {
      username: hisNormalUsername,
      password: hisNormalPassword,
      hasCredentials: Boolean(hisNormalUsername && hisNormalPassword),
    },
    magicAuth: {
      username: magicUsername,
      password: magicPassword,
      hasCredentials: Boolean(magicUsername && magicPassword),
    },
    warnings,
    _secrets: secrets,
    toSafeSummary() {
      return {
        alias: this.alias,
        gatewayUrl: this.gatewayUrl || null,
        portalUrl: this.portalUrl || null,
        magicBaseUrl: this.magicBaseUrl || null,
        magicRuntimeBaseUrl: this.magicRuntimeBaseUrl || null,
        yuanQuId: this.yuanQuId,
        yingYongId: this.yingYongId,
        xiTongId: this.xiTongId,
        tenantId: this.tenantId,
        hasHisCredentials: this.hisAuth.hasCredentials,
        hasNormalUserCredentials: this.hisNormalAuth.hasCredentials,
        hasMagicCredentials: this.magicAuth.hasCredentials,
        warnings: this.warnings,
      };
    },
  };
}

export function ensureBackupDir(customDir) {
  const dir = customDir
    ? path.resolve(customDir)
    : path.join(os.homedir(), '.cache', 'his-plugin-dev', 'backups');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // Windows chmod is a no-op
  }
  return dir;
}

export function writeControlledBackupFile(prefix, payloadObj, customDir) {
  const dir = ensureBackupDir(customDir);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const rand = crypto.randomBytes(4).toString('hex');
  const safePrefix = String(prefix || 'backup').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60);
  const filePath = path.join(dir, `${safePrefix}_${stamp}_${rand}.json`);
  const content = JSON.stringify(payloadObj, null, 2) + '\n';
  fs.writeFileSync(filePath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  try {
    fs.chmodSync(filePath, 0o600);
  } catch {
    // Ignore on platforms without POSIX mode
  }
  return {
    backupPath: filePath,
    sha256: sha256Hex(content),
  };
}
