import path from 'node:path';
import {
  canonicalJson,
  redactSecrets,
  registerRuntimeSecret,
  sha256Hex,
  writeControlledBackupFile,
} from './env_config.mjs';
import { writeAndVerifyZip } from './zip_builder.mjs';

export function rot13(text) {
  return String(text || '').replace(/[a-zA-Z]/g, (c) => {
    const base = c <= 'Z' ? 65 : 97;
    return String.fromCharCode(((c.charCodeAt(0) - base + 13) % 26) + base);
  });
}

/**
 * Verified DF MagicAPI save wire encoding:
 * JSON.stringify(resource) -> UTF-8 bytes -> Base64 -> ROT13
 */
export function encodeMagicResource(resource) {
  const b64 = Buffer.from(JSON.stringify(resource), 'utf8').toString('base64');
  return rot13(b64);
}

export function decodeMagicResource(encoded) {
  const b64 = rot13(String(encoded || ''));
  return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
}

export function comparableMagicResource(resource) {
  if (!resource || typeof resource !== 'object') return resource;
  const out = {};
  for (const [k, v] of Object.entries(resource)) {
    if (k === 'updateTime' || k === 'updateBy') continue;
    out[k] = v;
  }
  return out;
}

export function fingerprintMagicResource(resource) {
  return sha256Hex(canonicalJson(resource));
}

export function normalizeMagicScriptLines(script) {
  return String(script ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((ln) => ln.replace(/[ \t]+$/g, ''))
    .join('\n')
    .trimEnd();
}

export function stripScriptComments(script) {
  const src = String(script || '');
  // Remove /* ... */ and // ... while preserving strings roughly
  return src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1 ');
}

const DANGEROUS_BUSINESS_PATH_RX =
  /(shou\s*fei|ji\s*fei|jie\s*suan|fa\s*yao|tui\s*yao|tui\s*fei|gua\s*hao|yu\s*jiao\s*jin|kou\s*fei|he\s*xiao|fei\s*yong|charge|billing|dispense|refund|payment|settlement|pay(?:ment)?|prepay|cancel\s*order)/i;

const DANGEROUS_SQL_OR_DB_WRITE_PATTERNS = [
  { code: 'MAGIC_DB_INSERT', rx: /\bdb(?:\[[^\]]+\]|\.\w+)?\s*\.\s*(?:insert|save)\s*\(/i, label: 'db.insert/save' },
  { code: 'MAGIC_DB_UPDATE', rx: /\bdb(?:\[[^\]]+\]|\.\w+)?\s*\.\s*(?:update|batchUpdate)\s*\(/i, label: 'db.update/batchUpdate' },
  { code: 'MAGIC_DB_DELETE', rx: /\bdb(?:\[[^\]]+\]|\.\w+)?\s*\.\s*delete\s*\(/i, label: 'db.delete' },
  { code: 'MAGIC_DB_TABLE_WRITE', rx: /\bdb(?:\[[^\]]+\]|\.\w+)?\s*\.\s*table\s*\([^)]*\)[\s\S]{0,120}\.\s*(?:insert|update|delete|save)\s*\(/i, label: 'db.table().insert/update/delete' },
  { code: 'SQL_INSERT', rx: /\bINSERT\s+INTO\b/i, label: 'INSERT INTO' },
  { code: 'SQL_UPDATE', rx: /\bUPDATE\s+[A-Za-z0-9_."`[\]]+\s+SET\b/i, label: 'UPDATE ... SET' },
  { code: 'SQL_DELETE', rx: /\bDELETE\s+FROM\b/i, label: 'DELETE FROM' },
  { code: 'SQL_TRUNCATE', rx: /\bTRUNCATE\s+(?:TABLE\s+)?[A-Za-z0-9_."`[\]]+/i, label: 'TRUNCATE' },
  { code: 'SQL_DROP', rx: /\bDROP\s+(?:TABLE|INDEX|VIEW|DATABASE|SCHEMA)\b/i, label: 'DROP' },
  { code: 'SQL_ALTER', rx: /\bALTER\s+(?:TABLE|DATABASE|SCHEMA)\b/i, label: 'ALTER' },
];

/**
 * Single authoritative MagicAPI path validator & normalizer (P1-1 + P2 + R3 P2):
 * - Strips `#hash`, splits `?query` into `embeddedQuery`, optionally strips `/api/(df-oapi|jd-api)` prefix.
 * - Rejects control chars, backslashes, `;` matrix parameters (raw or percent-encoded `%3b`),
 *   encoded slashes `%2f`/`%5c` (any decode round), invalid `%` encoding,
 *   `.`/`..` traversal segments (across raw + up to 3 decodeURIComponent rounds + over-encoding guard),
 *   protocol-relative `//host`, and URL schemes (`http://`, `javascript:`, etc.).
 * - Constructs `cleanPath` from decoded `cur` to eliminate raw-vs-decoded path divergence.
 * - Returns `{ cleanPath, embeddedQuery }`.
 */
export function parseAndValidateSafeMagicPath(
  rawPath,
  { errorCode = 'MAGIC_PATH_TRAVERSAL_BLOCKED', stripApiPrefix = false } = {}
) {
  const input = String(rawPath ?? '').trim();
  if (!input) {
    return { cleanPath: '/', embeddedQuery: {} };
  }

  const hashIdx = input.indexOf('#');
  const noHash = hashIdx >= 0 ? input.slice(0, hashIdx) : input;
  const qIdx = noHash.indexOf('?');
  let pathPart = qIdx >= 0 ? noHash.slice(0, qIdx) : noHash;
  const queryStr = qIdx >= 0 ? noHash.slice(qIdx + 1) : '';

  const embeddedQuery = {};
  if (queryStr) {
    const usp = new URLSearchParams(queryStr);
    for (const [k, v] of usp.entries()) {
      embeddedQuery[k] = v;
    }
  }

  const fail = (reason) => {
    throw Object.assign(new Error(`MagicAPI 路径安全拦截（${reason}）: ${rawPath}`), { code: errorCode });
  };

  if (pathPart.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(pathPart) || pathPart.includes('://')) {
    fail('禁止协议相对路径或外部 URL scheme');
  }
  if (pathPart.includes(';') || /%3b/i.test(pathPart)) {
    fail('禁止路径矩阵参数 ";"（防止 Tomcat/Spring 路径解析分歧绕过）');
  }

  let prefixStripped = false;
  if (stripApiPrefix) {
    const stripped = pathPart
      .replace(/^\/api\/(?:df-oapi|jd-api)(?=\/|$)/i, '')
      .replace(/^\/(?:df-oapi|jd-api)(?=\/|$)/i, '');
    if (stripped !== pathPart) {
      pathPart = stripped;
      prefixStripped = true;
    }
  }

  if (!pathPart) {
    return { cleanPath: '/', embeddedQuery };
  }

  let cur = pathPart;
  for (let round = 0; round <= 3; round++) {
    if (round > 0) {
      let decoded;
      try {
        decoded = decodeURIComponent(cur);
      } catch {
        fail('存在非法百分号编码序列');
      }
      if (decoded === cur) break;
      cur = decoded;
    }

    if (/[\x00-\x1f\x7f]/.test(cur)) {
      fail('包含控制字符');
    }
    if (cur.includes('\\')) {
      fail('包含反斜杠字符');
    }
    if (cur.includes('?') || cur.includes('#')) {
      fail('路径段内存在编码查询串或锚点注入');
    }
    if (cur.includes(';')) {
      fail('禁止路径矩阵参数 ";"（防止 Tomcat/Spring 路径解析分歧绕过）');
    }
    if (/%(?:2f|5c|3b)/i.test(cur)) {
      fail('包含编码斜杠或分号 %2f / %5c / %3b');
    }
    if (cur.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cur) || cur.includes('://')) {
      fail('解码后命中协议相对路径或外部 URL scheme');
    }

    for (const seg of cur.split('/')) {
      if (seg === '.' || seg === '..') {
        fail('包含 "." 或 ".." 路径穿越段');
      }
    }

    // Reject over-encoded (>3 rounds) payloads that would still decode further
    if (round === 3 && /%[0-9a-f]{2}/i.test(cur)) {
      let nextDecoded;
      try {
        nextDecoded = decodeURIComponent(cur);
      } catch {
        fail('多层编码后存在非法百分号序列');
      }
      if (nextDecoded !== cur) {
        fail('存在超过 3 层的可疑多重 URL 编码');
      }
    }
  }

  if (stripApiPrefix && !prefixStripped) {
    cur = cur
      .replace(/^\/api\/(?:df-oapi|jd-api)(?=\/|$)/i, '')
      .replace(/^\/(?:df-oapi|jd-api)(?=\/|$)/i, '');
  }
  if (cur.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cur) || cur.includes('://')) {
    fail('剥离前缀后命中协议相对路径或外部 URL scheme');
  }

  const normalizedSegs = cur.split('/').filter(Boolean);
  const cleanPath = normalizedSegs.length > 0 ? `/${normalizedSegs.join('/')}` : '/';
  return { cleanPath, embeddedQuery };
}

export function isIsolatedSelfTestPath(apiPath) {
  const raw = String(apiPath ?? '').trim();
  if (!raw) return false;
  if (/[?#\\;]/.test(raw) || /%(?:2e|2f|5c|3b)/i.test(raw)) {
    return false;
  }
  try {
    const { cleanPath } = parseAndValidateSafeMagicPath(raw);
    return /^\/_mcp_(?:selftest|sandbox)(?:\/|$)/i.test(cleanPath);
  } catch {
    return false;
  }
}

/**
 * Detect dangerous production billing/dispense/refund endpoints or MagicScript write statements.
 * Enforced in static_lint, smoke_test, and live_magic_readonly (Gate 1 Constraint 3).
 */
export function detectDangerousMagicWrite({ script = '', apiPath = '', name = '' } = {}) {
  const hits = [];
  const isolated = isIsolatedSelfTestPath(apiPath);

  if (DANGEROUS_BUSINESS_PATH_RX.test(String(apiPath || '')) || DANGEROUS_BUSINESS_PATH_RX.test(String(name || ''))) {
    hits.push({
      code: 'DANGEROUS_BUSINESS_ENDPOINT',
      severity: 'error',
      message: `高危业务接口拦截（涉及收费/发药/退费/结算/挂号等写副作用域）: path=${apiPath || '(empty)'} name=${name || '(empty)'}`,
    });
  }

  if (script) {
    const cleaned = stripScriptComments(script);
    for (const pat of DANGEROUS_SQL_OR_DB_WRITE_PATTERNS) {
      if (pat.rx.test(cleaned)) {
        hits.push({
          code: pat.code,
          severity: 'error',
          message: `MagicScript 源码命中写库/DDL 高危语句 (${pat.label})，只读冒烟与沙箱穿透严禁执行写库脚本。`,
        });
      }
    }
  }

  return {
    blocked: hits.length > 0,
    isolatedNamespace: isolated,
    hits,
  };
}

/**
 * Validate MagicAPI `parameters` declaration consistency with MagicScript (mandatory non-empty on deploy).
 */
export function validateMagicParameters(script, parameters) {
  const errors = [];
  const warnings = [];
  const cleaned = stripScriptComments(script || '');

  if (!Array.isArray(parameters) || parameters.length === 0) {
    errors.push({
      code: 'MAGIC_PARAMETERS_EMPTY',
      message: 'MagicAPI 资源必须声明非空 parameters 参数列表（否则运行期 named arguments 为 undefined）。',
    });
    return { ok: false, errors, warnings, declaredNames: [] };
  }

  const declaredNames = [];
  const seen = new Set();
  for (let i = 0; i < parameters.length; i++) {
    const item = parameters[i];
    const name = item && typeof item.name === 'string' ? item.name.trim() : '';
    if (!name || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) {
      errors.push({
        code: 'MAGIC_PARAMETER_INVALID_NAME',
        message: `parameters[${i}].name 非法: ${JSON.stringify(item?.name)}`,
      });
      continue;
    }
    if (seen.has(name)) {
      errors.push({
        code: 'MAGIC_PARAMETER_DUPLICATE',
        message: `parameters 存在重复参数名: ${name}`,
      });
      continue;
    }
    seen.add(name);
    declaredNames.push(name);

    const pType = item.type || item.dataType;
    if (!pType || typeof pType !== 'string') {
      warnings.push({
        code: 'MAGIC_PARAMETER_NO_TYPE',
        message: `parameters[${i}] (${name}) 缺少 type/dataType 声明，建议显式标注 String/Integer/Object 等类型。`,
      });
    }
  }

  if (/\brequest\.body\b/.test(cleaned)) {
    errors.push({
      code: 'MAGIC_FORBIDDEN_REQUEST_BODY',
      message: 'DF 定制版 MagicAPI 将请求参数直接注入为脚本变量，禁止写 request.body。',
    });
  }

  // Check if script defines `function main(...)` and verify its formal parameters match `parameters`
  const mainFnMatch = cleaned.match(/\bfunction\s+main\s*\(([^)]*)\)/);
  if (mainFnMatch) {
    const formalParams = mainFnMatch[1]
      .split(',')
      .map((s) => s.trim().split(/[=\s:]/)[0].trim())
      .filter(Boolean);
    for (const fp of formalParams) {
      if (!seen.has(fp)) {
        errors.push({
          code: 'MAGIC_FORMAL_PARAM_UNDECLARED',
          message: `脚本形参 "${fp}" 未在资源 parameters 中声明，运行期将取不到值。`,
        });
      }
    }
  }

  // Check every declared parameter is referenced in script
  for (const name of declaredNames) {
    const rx = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
    if (!rx.test(cleaned)) {
      errors.push({
        code: 'MAGIC_DECLARED_PARAM_UNUSED',
        message: `资源 parameters 声明了 "${name}"，但脚本中未引用该形参，请核对拼写或删去冗余声明。`,
      });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    declaredNames,
  };
}

export function joinApiPath(...parts) {
  const segs = [];
  for (const p of parts) {
    if (p === null || p === undefined) continue;
    const rawPart = String(p).trim();
    if (!rawPart) continue;
    if (rawPart.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPart) || rawPart.includes('://')) {
      parseAndValidateSafeMagicPath(rawPart);
    }
    const { cleanPath } = parseAndValidateSafeMagicPath(rawPart);
    for (const s of cleanPath.split('/')) {
      if (s) segs.push(s);
    }
  }
  const combined = segs.length > 0 ? `/${segs.join('/')}` : '/';
  return parseAndValidateSafeMagicPath(combined).cleanPath;
}

/**
 * Flatten MagicAPI POST /resource tree into groups + apis + functions + datasources.
 */
export function flattenMagicTree(treeData) {
  const groups = [];
  const apis = [];
  const functions = [];
  const datasources = [];

  function walkApiOrFunc(nodeWrap, parentPath, bucket) {
    if (!nodeWrap || typeof nodeWrap !== 'object') return;
    const node = nodeWrap.node || nodeWrap;
    const children = Array.isArray(nodeWrap.children) ? nodeWrap.children : [];
    const isFolder = node.type === 'api' || node.type === 'function' || children.length > 0 || !node.method;
    const curPath = joinApiPath(parentPath, node.path || '');

    if (isFolder && node.id && node.id !== '0') {
      groups.push({
        id: String(node.id),
        parentId: String(node.parentId ?? '0'),
        name: String(node.name || ''),
        path: String(node.path || ''),
        fullPath: curPath,
        type: String(node.type || bucket),
      });
    }

    if (!isFolder && node.id) {
      const entry = {
        id: String(node.id),
        groupId: String(node.groupId ?? node.parentId ?? '0'),
        name: String(node.name || ''),
        path: String(node.path || ''),
        fullPath: curPath,
        method: String(node.method || '').toUpperCase(),
      };
      if (bucket === 'function') functions.push(entry);
      else apis.push(entry);
    }

    for (const child of children) {
      walkApiOrFunc(child, curPath === '/' ? '' : curPath, bucket);
    }
  }

  const root = treeData || {};
  if (root.api) {
    const apiChildren = Array.isArray(root.api.children) ? root.api.children : (Array.isArray(root.api) ? root.api : [root.api]);
    for (const ch of apiChildren) walkApiOrFunc(ch, '', 'api');
  }
  if (root.function) {
    const fnChildren = Array.isArray(root.function.children) ? root.function.children : (Array.isArray(root.function) ? root.function : [root.function]);
    for (const ch of fnChildren) walkApiOrFunc(ch, '', 'function');
  }
  if (root.datasource) {
    const dsChildren = Array.isArray(root.datasource.children) ? root.datasource.children : (Array.isArray(root.datasource) ? root.datasource : []);
    for (const ch of dsChildren) {
      const n = ch?.node || ch;
      if (n && (n.key || n.name || n.id)) {
        datasources.push({
          id: String(n.id || ''),
          key: String(n.key || ''),
          name: String(n.name || ''),
        });
      }
    }
  }

  return { groups, apis, functions, datasources };
}

export class MagicApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'MagicApiError';
    this.code = details.code || 'MAGIC_API_ERROR';
    this.httpStatus = details.httpStatus ?? null;
    this.isNetworkError = Boolean(details.isNetworkError);
  }
}

export class MagicApiClient {
  constructor(envCfg, options = {}) {
    this.envCfg = envCfg;
    this.fetcher = options.fetcher || fetch;
    this.timeoutMs = options.timeoutMs || 30000;
    this._token = null;
    this._loginInfo = null;
  }

  _requireBaseUrl() {
    if (!this.envCfg?.magicBaseUrl) {
      throw new MagicApiError(
        `环境 [${this.envCfg?.alias || 'unknown'}] 缺少 MagicAPI 地址（请先调用 his_plugin_load_env_doc 载入含 9059 地址的《医院环境信息.md》，或通过环境变量配置 MAGIC_BASE_URL）。`,
        { code: 'MAGIC_BASE_URL_MISSING' }
      );
    }
    return this.envCfg.magicBaseUrl.replace(/\/+$/, '');
  }

  async _envelope(resp, endpointPath) {
    const text = await resp.text();
    let body;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      throw new MagicApiError(`MagicAPI 返回非 JSON (${endpointPath}, HTTP ${resp.status})`, {
        code: 'MAGIC_NON_JSON',
        httpStatus: resp.status,
      });
    }
    if (!resp.ok || body?.code !== 1) {
      throw new MagicApiError(
        `MagicAPI 请求失败 (${endpointPath}, HTTP ${resp.status}, code=${body?.code ?? 'N/A'}): ${redactSecrets(body?.message || '', this.envCfg._secrets)}`,
        {
          code: resp.status === 401 || resp.status === 403 ? 'MAGIC_AUTH_FAILED' : 'MAGIC_REQUEST_FAILED',
          httpStatus: resp.status,
        }
      );
    }
    return body.data;
  }

  async login(force = false) {
    if (this._loginInfo && !force) return this._loginInfo;
    const base = this._requireBaseUrl();
    const username = this.envCfg.magicAuth?.username || '';
    const password = this.envCfg.magicAuth?.password || '';
    if (!username || !password) {
      throw new MagicApiError(
        `环境 [${this.envCfg.alias}] 缺少 MagicAPI 凭据（请先通过 his_plugin_load_env_doc 载入含 9059 账号密码的《医院环境信息.md》，或在进程环境中提供 MAGIC_USERNAME / MAGIC_PASSWORD，零落盘）。`,
        { code: 'MAGIC_CREDENTIALS_MISSING' }
      );
    }

    let resp;
    try {
      resp = await this.fetcher(`${base}/login`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username, password }),
      });
    } catch (err) {
      throw new MagicApiError(`MagicAPI 登录连接失败 (${base}/login): ${redactSecrets(err.message, this.envCfg._secrets)}`, {
        code: 'MAGIC_NETWORK_ERROR',
        isNetworkError: true,
      });
    }

    await this._envelope(resp, '/login');
    const rawToken = resp.headers.get('magic-token') || resp.headers.get('Magic-Token') || '';
    const token = rawToken.trim() || null;
    this._token = token;
    if (token) {
      if (Array.isArray(this.envCfg._secrets)) {
        this.envCfg._secrets.push(token);
      }
      registerRuntimeSecret(token);
    }

    const serverHeader = resp.headers.get('server') || '';
    const magicVersionHeader = resp.headers.get('magic-version') || resp.headers.get('x-magic-version') || '';
    this._loginInfo = {
      loggedIn: true,
      hasMagicToken: Boolean(token),
      tokenMode: token ? 'magic-token-present' : 'no-magic-token-fake-save-risk',
      serverHeader,
      magicVersionHeader,
      warning: token
        ? null
        : '登录响应头未下发 Magic-Token（命中旧版 jd-api/MagicAPI 假成功风险：读取可用，但 /resource/file/api/save 可能返回 code=1 却未落库，必须以整资源回读比对为准）。',
    };
    return this._loginInfo;
  }

  async _request(endpointPath, { method = 'POST', body = undefined, contentType = 'application/json;charset=UTF-8', rawResponse = false } = {}) {
    await this.login();
    const base = this._requireBaseUrl();
    const headers = {};
    if (this._token) {
      headers['magic-token'] = this._token;
    }
    if (body !== undefined && contentType) {
      headers['content-type'] = contentType;
    }

    let resp;
    try {
      resp = await this.fetcher(`${base}${endpointPath}`, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers,
        body,
      });
    } catch (err) {
      throw new MagicApiError(`MagicAPI 网络失败 (${endpointPath}): ${redactSecrets(err.message, this.envCfg._secrets)}`, {
        code: 'MAGIC_NETWORK_ERROR',
        isNetworkError: true,
      });
    }

    if (rawResponse) return resp;
    return this._envelope(resp, endpointPath);
  }

  async getResourceTree() {
    const data = await this._request('/resource', { method: 'POST' });
    const flat = flattenMagicTree(data);
    return { raw: data, ...flat };
  }

  async getResourceFile(id) {
    const data = await this._request(`/resource/file/${encodeURIComponent(id)}`, { method: 'GET' });
    if (!data || typeof data !== 'object' || String(data.id) !== String(id)) {
      throw new MagicApiError(`MagicAPI 资源身份不匹配: expected=${id}, actual=${data?.id}`, {
        code: 'MAGIC_RESOURCE_MISMATCH',
      });
    }
    return {
      resource: data,
      resourceSha256: fingerprintMagicResource(data),
      comparableSha256: fingerprintMagicResource(comparableMagicResource(data)),
      scriptSha256: sha256Hex(String(data.script || '')),
      normalizedScriptSha256: sha256Hex(normalizeMagicScriptLines(data.script || '')),
    };
  }

  async saveFolder(folderPayload) {
    return this._request('/resource/folder/save', {
      method: 'POST',
      body: JSON.stringify(folderPayload),
      contentType: 'application/json;charset=UTF-8',
    });
  }

  async saveApiEncoded(apiResource) {
    const encoded = encodeMagicResource(apiResource);
    return this._request('/resource/file/api/save?auto=0', {
      method: 'POST',
      body: encoded,
      contentType: 'text/plain;charset=UTF-8',
    });
  }

  async deleteResource(id) {
    return this._request('/resource/delete', {
      method: 'POST',
      body: new URLSearchParams({ id: String(id) }).toString(),
      contentType: 'application/x-www-form-urlencoded',
    });
  }

  /**
   * Probe native MagicAPI export endpoint (POST /download) for a specific resource list.
   * Pure read-only: returns raw ZIP buffer if supported.
   */
  async probeNativeExportZip(resources = []) {
    const resp = await this._request('/download', {
      method: 'POST',
      body: JSON.stringify(resources),
      contentType: 'application/json;charset=UTF-8',
      rawResponse: true,
    });
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    const buf = Buffer.from(await resp.arrayBuffer());
    const isZip = buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50;
    return {
      ok: resp.ok && isZip,
      httpStatus: resp.status,
      contentType: ct,
      isZip,
      buffer: isZip ? buf : null,
      sizeBytes: buf.length,
    };
  }

  /**
   * Invoke a runtime MagicAPI endpoint safely (used by smoke_test & live_magic_readonly).
   */
  async invokeRuntimeEndpoint({ apiPath, method = 'POST', query = null, body = null, headers = {}, timeoutMs = 15000 }) {
    const runtimeBase = (this.envCfg.magicRuntimeBaseUrl || '').replace(/\/+$/, '');
    if (!runtimeBase) {
      throw new MagicApiError('缺少 MAGIC_RUNTIME_BASE_URL（或 MAGIC_BASE_URL）无法调用运行态接口。', {
        code: 'MAGIC_RUNTIME_URL_MISSING',
      });
    }
    const { cleanPath: normPath, embeddedQuery } = parseAndValidateSafeMagicPath(apiPath, {
      stripApiPrefix: true,
    });
    let url = `${runtimeBase}${normPath}`;
    const mergedQuery = {
      ...embeddedQuery,
      ...(query && typeof query === 'object' ? query : {}),
    };
    if (Object.keys(mergedQuery).length > 0) {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(mergedQuery)) {
        if (v !== undefined && v !== null) qs.set(k, String(v));
      }
      if (qs.toString()) {
        url += (url.includes('?') ? '&' : '?') + qs.toString();
      }
    }

    const upperMethod = String(method || 'POST').toUpperCase();
    const reqHeaders = { ...headers };
    let reqBody;
    if (!['GET', 'HEAD'].includes(upperMethod) && body !== undefined && body !== null) {
      if (typeof body === 'string') {
        reqBody = body;
      } else if (reqHeaders['content-type']?.includes('application/x-www-form-urlencoded')) {
        const form = new URLSearchParams();
        for (const [k, v] of Object.entries(body)) {
          if (v !== undefined && v !== null) form.set(k, String(v));
        }
        reqBody = form.toString();
      } else {
        reqHeaders['content-type'] = reqHeaders['content-type'] || 'application/json;charset=UTF-8';
        reqBody = JSON.stringify(body);
      }
    }

    const t0 = Date.now();
    let resp;
    try {
      resp = await this.fetcher(url, {
        method: upperMethod,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
        headers: reqHeaders,
        body: reqBody,
      });
    } catch (err) {
      throw new MagicApiError(`MagicAPI 运行态调用失败 (${upperMethod} ${normPath}): ${redactSecrets(err.message, this.envCfg._secrets)}`, {
        code: 'MAGIC_RUNTIME_NETWORK_ERROR',
        isNetworkError: true,
      });
    }

    const latencyMs = Date.now() - t0;
    const rawText = await resp.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }
    return {
      url,
      method: upperMethod,
      httpStatus: resp.status,
      ok: resp.ok,
      latencyMs,
      isJson: parsed !== null,
      data: parsed,
      rawPreview: rawText.slice(0, 500),
    };
  }
}

/**
 * Format MagicAPI native `.ms` file text (JSON metadata header + `================================` + script).
 * Matches upstream magic-api 2.x ResourceStorage format (`api/<group>/<name>.ms` + `group.json`).
 */
export function formatNativeMagicMsFile(resource) {
  const { script, ...meta } = resource;
  return `${JSON.stringify(meta, null, 2)}\n================================\n${String(script || '')}`;
}

/**
 * Build offline incremental ZIP package for MagicAPI with honest boundary labeling (Gate 1 Constraint 3).
 * Only labels `native_importable_incremental_zip` when `nativeFormatVerified === true` (empirically verified
 * against live `:9059` export format + round-trip checked); otherwise honestly labels `source_backup_zip_not_directly_importable`.
 */
export function buildMagicOfflineIncrementalZip({
  outputDir,
  groupPath,
  groupMeta,
  resourcePayload,
  nativeFormatVerified = false,
}) {
  const cleanGroup = String(groupPath || '/_mcp_incremental').replace(/^\/+|\/+$/g, '') || 'incremental';
  const safeApiName = String(resourcePayload.name || resourcePayload.path || 'api')
    .replace(/[^a-zA-Z0-9_\u4e00-\u9fa5-]+/g, '_')
    .slice(0, 60);

  const entries = [];
  if (nativeFormatVerified) {
    const groupObj = groupMeta || {
      properties: {},
      id: resourcePayload.groupId || 'offline-group',
      name: cleanGroup.split('/').pop(),
      type: 'api',
      parentId: '0',
      path: '/' + cleanGroup.split('/').pop(),
      paths: [],
      options: [],
    };
    entries.push({
      name: `api/${cleanGroup}/group.json`,
      content: JSON.stringify(groupObj, null, 2) + '\n',
    });
    entries.push({
      name: `api/${cleanGroup}/${safeApiName}.ms`,
      content: formatNativeMagicMsFile(resourcePayload),
    });
  } else {
    // Honest source backup package (explicitly NOT claimed as natively importable)
    entries.push({
      name: `backup/${cleanGroup}/${safeApiName}.resource.json`,
      content: JSON.stringify(resourcePayload, null, 2) + '\n',
    });
    entries.push({
      name: `backup/${cleanGroup}/${safeApiName}.ms.txt`,
      content: String(resourcePayload.script || ''),
    });
    entries.push({
      name: 'README.txt',
      content:
        '此压缩包为源码备份包（未针对目标院 MagicAPI 版本完成原生导出格式往返实证，不可直接原生导入）。\n' +
        '请现场对照 resource.json 与脚本内容在 MagicAPI 管理端手工增量更新，切勿全量覆盖。\n',
    });
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `magic_incremental_${safeApiName}_${stamp}.zip`;
  const zipPath = path.join(outputDir, fileName);
  const verified = writeAndVerifyZip(zipPath, entries);

  return {
    ...verified,
    packageType: nativeFormatVerified
      ? 'native_importable_incremental_zip'
      : 'source_backup_zip_not_directly_importable',
    packageLabel: nativeFormatVerified
      ? '原生可导入增量 ZIP（已对齐 MagicAPI 2.x group.json + .ms 导出格式并完成往返解压校验）'
      : '源码备份包（不可直接原生导入；未验证目标版本原生导入格式）',
    nativeFormatVerified: Boolean(nativeFormatVerified),
  };
}

export function createMagicBackup(resource, backupDir) {
  return writeControlledBackupFile(`magic_${resource.id || 'unknown'}`, resource, backupDir);
}
