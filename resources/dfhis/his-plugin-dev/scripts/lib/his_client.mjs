import { redactSecrets, registerRuntimeSecret, sha256Hex } from './env_config.mjs';

/**
 * Exact `conCatjs` tail matching df-web-zhushujugl/src/utils/index.js:70-75.
 */
export function conCatjs(value) {
  return (
    String(value ?? '') +
    '\n\n' +
    `(function () {
    const inputParams = JSON.parse(DfApp.plugin.inputParams)
    DfApp.plugin.performAction(performAction(inputParams))
  })()`
  );
}

const CONCATJS_TAIL_RX =
  /\r?\n\r?\n\(function\s*\(\)\s*\{\s*\r?\n\s*const\s+inputParams\s*=\s*JSON\.parse\(DfApp\.plugin\.inputParams\)\s*;?\s*\r?\n\s*DfApp\.plugin\.performAction\(performAction\(inputParams\)\)\s*;?\s*\r?\n\s*\}\)\(\)\s*$/;

export function stripStandardConCatjsWrapper(text) {
  const raw = String(text ?? '');
  if (CONCATJS_TAIL_RX.test(raw)) {
    return {
      hadWrapper: true,
      stripped: raw.replace(CONCATJS_TAIL_RX, ''),
    };
  }
  return {
    hadWrapper: false,
    stripped: raw,
  };
}

export function normalizeLineEndings(text) {
  return String(text ?? '').replace(/\r\n/g, '\n');
}

/**
 * Accurate DB vs OSS split-brain comparison (Gate 1 Constraint 1):
 * - DB (`gy_chajian_file.chajiannr`) vs OSS `wenJianId` compares raw source;
 *   if DB contains standard `conCatjs` wrapper tail (from historical `/winbff-jichufw` lazy backfill),
 *   strip standard wrapper and explicitly label `lazy_backfilled_with_wrapper`.
 * - OSS `wenJianId2` MUST match `conCatjs(raw)` (both exact and normalized wrapper indent check).
 */
export function comparePluginSourceConsistency({ dbContent, ossWenJian1, ossWenJian2 }) {
  const hasDb = typeof dbContent === 'string' && dbContent.length > 0;
  const hasOss1 = typeof ossWenJian1 === 'string' && ossWenJian1.length > 0;
  const hasOss2 = typeof ossWenJian2 === 'string' && ossWenJian2.length > 0;

  const dbSha256 = hasDb ? sha256Hex(dbContent) : null;
  const oss1Sha256 = hasOss1 ? sha256Hex(ossWenJian1) : null;
  const oss2Sha256 = hasOss2 ? sha256Hex(ossWenJian2) : null;

  const dbUnwrapped = stripStandardConCatjsWrapper(dbContent || '');
  const oss2Unwrapped = stripStandardConCatjsWrapper(ossWenJian2 || '');

  const normDb = normalizeLineEndings(dbContent || '');
  const normDbStripped = normalizeLineEndings(dbUnwrapped.stripped);
  const normOss1 = normalizeLineEndings(ossWenJian1 || '');
  const normOss2 = normalizeLineEndings(ossWenJian2 || '');
  const expectedWen2 = hasOss1 ? conCatjs(ossWenJian1) : (hasDb ? conCatjs(dbUnwrapped.stripped) : '');
  const normExpectedWen2 = normalizeLineEndings(expectedWen2);

  const dbVsOss1Exact = hasDb && hasOss1 && dbSha256 === oss1Sha256;
  const dbVsOss1Normalized = hasDb && hasOss1 && normDb === normOss1;
  const dbLazyBackfilledWithWrapper =
    hasDb && hasOss1 && !dbVsOss1Normalized && dbUnwrapped.hadWrapper && normDbStripped === normOss1;

  const oss2ExactMatch = hasOss2 && expectedWen2.length > 0 && oss2Sha256 === sha256Hex(expectedWen2);
  const oss2SemanticMatch =
    hasOss2 &&
    oss2Unwrapped.hadWrapper &&
    normalizeLineEndings(oss2Unwrapped.stripped) === (hasOss1 ? normOss1 : normDbStripped);
  const oss2MatchesConCatjs = oss2ExactMatch || normOss2 === normExpectedWen2 || oss2SemanticMatch;

  let splitBrainStatus = 'consistent';
  const findings = [];

  if (!hasDb && !hasOss1 && !hasOss2) {
    splitBrainStatus = 'all_missing';
    findings.push('DB(gy_chajian_file) 与 OSS(wenJianId/wenJianId2) 均未查到源码');
  } else if (!hasDb) {
    splitBrainStatus = 'db_missing';
    findings.push('gy_chajian_file 无记录（纯只读 /gy-jichufw 未触发懒回填）');
  } else if (!hasOss1 && !hasOss2) {
    splitBrainStatus = 'oss_missing';
    findings.push('OSS wenJianId 与 wenJianId2 均缺失，存在裂脑风险');
  } else {
    if (dbLazyBackfilledWithWrapper) {
      splitBrainStatus = 'lazy_backfilled_with_wrapper';
      findings.push('DB(gy_chajian_file.chajiannr) 含标准 conCatjs 尾段，剥离后与 OSS wenJianId 一致（历史 winbff 懒回填形态）');
    } else if (hasOss1 && !dbVsOss1Normalized) {
      splitBrainStatus = 'split_brain';
      findings.push('DB(gy_chajian_file.chajiannr) 与 OSS wenJianId 源码不一致（发生裂脑）');
    }
    if (hasOss2 && !oss2MatchesConCatjs) {
      splitBrainStatus = 'split_brain';
      findings.push('OSS wenJianId2 与 conCatjs(原文) 不一致（运行态打包稿与源码脱节）');
    } else if (!hasOss2) {
      if (splitBrainStatus === 'consistent') splitBrainStatus = 'oss_wenjian2_missing';
      findings.push('OSS wenJianId2 缺失，前端运行时无法加载执行');
    }
  }

  return {
    splitBrainStatus,
    isConsistent: splitBrainStatus === 'consistent' || splitBrainStatus === 'lazy_backfilled_with_wrapper',
    dbHasWrapper: dbUnwrapped.hadWrapper,
    oss2HasWrapper: oss2Unwrapped.hadWrapper,
    dbVsOss1Exact,
    dbVsOss1Normalized,
    dbLazyBackfilledWithWrapper,
    oss2ExactMatch,
    oss2MatchesConCatjs,
    hashes: {
      dbSha256,
      dbStrippedSha256: hasDb ? sha256Hex(dbUnwrapped.stripped) : null,
      ossWenJianIdSha256: oss1Sha256,
      ossWenJianId2Sha256: oss2Sha256,
      expectedWenJianId2Sha256: expectedWen2 ? sha256Hex(expectedWen2) : null,
    },
    findings,
  };
}

export function decodeJwtPayload(token) {
  try {
    const raw = String(token || '').replace(/^Bearer\s+/i, '').trim();
    const parts = raw.split('.');
    if (parts.length < 2) return {};
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    return JSON.parse(Buffer.from(b64 + pad, 'base64').toString('utf8'));
  } catch {
    return {};
  }
}

export class HisApiError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'HisApiError';
    this.code = details.code || 'HIS_API_ERROR';
    this.httpStatus = details.httpStatus ?? null;
    this.returnCode = details.returnCode ?? null;
    this.path = details.path || '';
  }
}

/**
 * Known anchor enum conflict codes verified in HIS source/data (38 and 65).
 */
export const KNOWN_ANCHOR_CONFLICT_CODES = new Set(['38', '65']);

export class HisClient {
  constructor(envCfg, options = {}) {
    this.envCfg = envCfg;
    this.fetcher = options.fetcher || fetch;
    this.timeoutMs = options.timeoutMs || 30000;
    this._cachedBearer = null;
    this._cachedExpEpoch = 0;
    this._jwtClaims = {};
  }

  _requireGatewayUrl() {
    if (!this.envCfg?.gatewayUrl) {
      throw new HisApiError(
        `环境 [${this.envCfg?.alias || 'unknown'}] 缺少 HIS 网关地址（请先调用 his_plugin_load_env_doc 载入《医院环境信息.md》，或通过环境变量 / environments.json 配置）。`,
        { code: 'HIS_GATEWAY_URL_MISSING' }
      );
    }
    return this.envCfg.gatewayUrl.replace(/\/+$/, '');
  }

  async ensureBearerToken() {
    const nowSec = Math.floor(Date.now() / 1000);
    if (this._cachedBearer && (this._cachedExpEpoch <= 0 || nowSec + 60 < this._cachedExpEpoch)) {
      return this._cachedBearer;
    }

    if (this.envCfg.hisAuth?.bearerToken) {
      const raw = this.envCfg.hisAuth.bearerToken.trim();
      const token = /^Bearer\s+/i.test(raw) ? raw : `Bearer ${raw}`;
      const claims = decodeJwtPayload(token);
      if (claims.exp && nowSec >= Number(claims.exp)) {
        throw new HisApiError('导入的 HIS_BEARER_TOKEN 已过期，请重新提供短时令牌或配置 HIS 账号密码。', {
          code: 'HIS_TOKEN_EXPIRED',
        });
      }
      this._cachedBearer = token;
      this._cachedExpEpoch = Number(claims.exp || 0);
      this._jwtClaims = claims;
      return token;
    }

    const username = this.envCfg.hisAuth?.username || '';
    const password = this.envCfg.hisAuth?.password || '';
    if (!username || !password) {
      throw new HisApiError(
        `环境 [${this.envCfg.alias}] 缺少 HIS 认证凭据（请先通过 his_plugin_load_env_doc 载入含 HIS 账号密码的《医院环境信息.md》，或在进程环境中提供 HIS_USERNAME/HIS_PASSWORD，零落盘）。`,
        { code: 'HIS_CREDENTIALS_MISSING' }
      );
    }

    const gw = this._requireGatewayUrl();
    const loginPath = this.envCfg.loginPath.startsWith('/') ? this.envCfg.loginPath : `/${this.envCfg.loginPath}`;
    const url = `${gw}${loginPath}`;
    const body = new URLSearchParams({ username, password });

    let resp;
    try {
      resp = await this.fetcher(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
    } catch (err) {
      throw new HisApiError(`HIS 网关登录连接失败 (${url}): ${redactSecrets(err.message, this.envCfg._secrets)}`, {
        code: 'HIS_LOGIN_NETWORK_ERROR',
        path: loginPath,
      });
    }

    let json;
    try {
      json = await resp.json();
    } catch {
      throw new HisApiError(`HIS 网关登录返回非 JSON (HTTP ${resp.status})`, {
        code: 'HIS_LOGIN_BAD_RESPONSE',
        httpStatus: resp.status,
        path: loginPath,
      });
    }

    const accessToken = json?.returnData?.accessToken || json?.data?.accessToken || json?.access_token;
    if (!resp.ok || !accessToken) {
      const msg = redactSecrets(json?.returnMessage || json?.message || `HTTP ${resp.status}`, this.envCfg._secrets);
      throw new HisApiError(`HIS 网关登录失败 (returnCode=${json?.returnCode ?? 'N/A'}): ${msg}`, {
        code: 'HIS_LOGIN_FAILED',
        httpStatus: resp.status,
        returnCode: json?.returnCode ?? null,
        path: loginPath,
      });
    }

    const bearer = /^Bearer\s+/i.test(accessToken) ? accessToken : `Bearer ${accessToken}`;
    const claims = decodeJwtPayload(bearer);
    this._cachedBearer = bearer;
    this._cachedExpEpoch = Number(claims.exp || 0);
    this._jwtClaims = claims;
    // Register dynamically issued bearer token in redaction list (in-memory only)
    if (Array.isArray(this.envCfg._secrets)) {
      this.envCfg._secrets.push(accessToken);
    }
    registerRuntimeSecret(accessToken);
    return bearer;
  }

  async _buildHeaders(extra = {}) {
    const token = await this.ensureBearerToken();
    const yhId = this._jwtClaims?.yongHuId || this._jwtClaims?.userId || this._jwtClaims?.user_name || this.envCfg.hisAuth?.username || '';
    const yhMc = this._jwtClaims?.zhiGongXm || this._jwtClaims?.userName || yhId || '';
    const yqId = this.envCfg.yuanQuId || this._jwtClaims?.yuanQuId || '1';
    const yyId = this.envCfg.yingYongId || '00';
    const xtId = this.envCfg.xiTongId || '00';
    const tenantId = this.envCfg.tenantId || yqId;

    return {
      Authorization: token,
      YuanQuId: String(yqId),
      YingYongId: String(yyId),
      XiTongId: String(xtId),
      DangQianYhId: String(yhId),
      DangQianYhMc: encodeURIComponent(String(yhMc)),
      tenantId: String(tenantId),
      ...extra,
    };
  }

  async requestJson(apiPath, { method = 'POST', query = null, data = undefined, allowNullData = true } = {}) {
    // Hard guard: NEVER call lazy-backfilling winbff getChaJianFile
    if (/\/winbff-jichufw\/sanFangCj\/getChaJianFile/i.test(apiPath)) {
      throw new HisApiError('安全拦截：禁止调用有懒回填写库副作用的 /winbff-jichufw/sanFangCj/getChaJianFile，请走 /gy-jichufw/sanFangCj/getChaJianFile。', {
        code: 'FORBIDDEN_WINBFF_READ_SIDE_EFFECT',
        path: apiPath,
      });
    }

    const gw = this._requireGatewayUrl();
    const normPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
    let url = `${gw}${normPath}`;
    if (query && typeof query === 'object') {
      const qs = new URLSearchParams();
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined && v !== null) qs.set(k, String(v));
      }
      const qStr = qs.toString();
      if (qStr) url += (url.includes('?') ? '&' : '?') + qStr;
    }

    const headers = await this._buildHeaders(data !== undefined ? { 'content-type': 'application/json; charset=utf-8' } : {});
    let resp;
    try {
      resp = await this.fetcher(url, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers,
        body: data !== undefined ? JSON.stringify(data) : undefined,
      });
    } catch (err) {
      throw new HisApiError(`HIS 接口网络错误 (${normPath}): ${redactSecrets(err.message, this.envCfg._secrets)}`, {
        code: 'HIS_NETWORK_ERROR',
        path: normPath,
      });
    }

    const rawText = await resp.text();
    let body;
    try {
      body = rawText ? JSON.parse(rawText) : {};
    } catch {
      throw new HisApiError(`HIS 接口返回非 JSON (${normPath}, HTTP ${resp.status})`, {
        code: 'HIS_NON_JSON_RESPONSE',
        httpStatus: resp.status,
        path: normPath,
      });
    }

    const okCode = body?.returnCode === 1 || body?.returnCode === '1';
    if (!resp.ok || !okCode) {
      const msg = redactSecrets(body?.returnMessage || body?.message || `HTTP ${resp.status}`, this.envCfg._secrets);
      throw new HisApiError(`HIS 接口失败 (${normPath}, returnCode=${body?.returnCode ?? 'N/A'}): ${msg}`, {
        code: 'HIS_BUSINESS_ERROR',
        httpStatus: resp.status,
        returnCode: body?.returnCode ?? null,
        path: normPath,
      });
    }
    if (!allowNullData && (body.returnData === null || body.returnData === undefined)) {
      throw new HisApiError(`HIS 接口返回空数据 (${normPath})`, {
        code: 'HIS_EMPTY_DATA',
        httpStatus: resp.status,
        returnCode: body.returnCode,
        path: normPath,
      });
    }
    return body.returnData;
  }

  // ---- Pure Read APIs ----
  async getMaoDianPage({ pageIndex = 1, pageSize = 999, queryString = '' } = {}) {
    return this.requestJson('/gy-jichufw/sanFangCj/getMaoDianPage', {
      data: { pageIndex, pageSize, queryString },
    });
  }

  async getChaJianPage({ pageIndex = 1, pageSize = 999, queryString = '', chaJianId = '' } = {}) {
    const payload = { pageIndex, pageSize, queryString };
    if (chaJianId) payload.chaJianId = chaJianId;
    return this.requestJson('/gy-jichufw/sanFangCj/getChaJianPage', { data: payload });
  }

  async getChaJianFile(chaJianId) {
    return this.requestJson('/gy-jichufw/sanFangCj/getChaJianFile', {
      query: { chaJianId },
    });
  }

  async getChaJianJl({ chaJianId, onlyfaBu = 0, pageIndex = 1, pageSize = 50 }) {
    return this.requestJson('/gy-jichufw/sanFangCj/getChaJianJl', {
      query: { chaJianId, onlyfaBu, pageIndex, pageSize },
    });
  }

  async getChaJianBackup(chaJianId) {
    return this.requestJson('/gy-jichufw/sanFangCj/getChaJianBackup', {
      query: { chaJianId },
    });
  }

  async getChaJianListByMdDm(maoDianDm, xiTongId = '') {
    const query = { maoDianDm };
    if (xiTongId) query.xiTongId = xiTongId;
    return this.requestJson('/gy-jichufw/sanFangCj/getChaJianListByMdDm', { query });
  }

  async getDiZhiPzList(queryString) {
    return this.requestJson('/gy-jichufw/diZhiPz/getList', {
      data: {
        diZhiLx: '',
        pageIndex: 1,
        pageSize: 10,
        queryString,
        zuoFeiBz: 0,
      },
    });
  }

  async downloadOssContent(objectId) {
    if (!objectId) return null;
    return this.requestJson('/oss/file/downloadFileContent', {
      query: { objectId },
    });
  }

  // ---- Controlled Write APIs ----
  async uploadOssText(content, fileName = 'plugin.js', bucketName = 'SFCJ') {
    const gw = this._requireGatewayUrl();
    const normPath = `/oss/file/uploadMultipartFile?bucketName=${encodeURIComponent(bucketName)}`;
    const url = `${gw}${normPath}`;
    const headers = await this._buildHeaders();
    // Do NOT set Content-Type manually so fetch sets multipart boundary automatically
    const form = new FormData();
    const blob = new Blob([String(content ?? '')], { type: 'text/javascript;charset=utf-8' });
    form.append('file', blob, fileName);

    let resp;
    try {
      resp = await this.fetcher(url, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(this.timeoutMs),
        headers,
        body: form,
      });
    } catch (err) {
      throw new HisApiError(`OSS 上传网络失败: ${redactSecrets(err.message, this.envCfg._secrets)}`, {
        code: 'OSS_UPLOAD_NETWORK_ERROR',
        path: normPath,
      });
    }

    const body = await resp.json().catch(() => ({}));
    const okCode = body?.returnCode === 1 || body?.returnCode === '1';
    if (!resp.ok || !okCode || !body?.returnData) {
      throw new HisApiError(
        `OSS 上传失败 (HTTP ${resp.status}, returnCode=${body?.returnCode ?? 'N/A'}): ${redactSecrets(body?.returnMessage || '', this.envCfg._secrets)}`,
        {
          code: 'OSS_UPLOAD_FAILED',
          httpStatus: resp.status,
          returnCode: body?.returnCode ?? null,
          path: normPath,
        }
      );
    }
    return String(body.returnData);
  }

  async deleteOssObject(objectId) {
    if (!objectId) return null;
    return this.requestJson('/oss/file/delectObject', {
      query: { objectId },
    });
  }

  async saveChaJianList(list) {
    return this.requestJson('/gy-jichufw/sanFangCj/saveChaJianList', { data: list });
  }

  async saveChaJianFileList(list) {
    return this.requestJson('/gy-jichufw/sanFangCj/saveChaJianFileList', { data: list });
  }

  async faBuCj({ chaJianId, wenJianId2, dtoState = 1 }) {
    if (!chaJianId || !wenJianId2) {
      throw new HisApiError('faBuCj 必须同时传入 chaJianId 与 wenJianId2（禁止空 wenJianId2 抹丢已发布文件引用）。', {
        code: 'FABU_MISSING_WENJIAN2',
      });
    }
    return this.requestJson('/gy-jichufw/sanFangCj/faBuCj', {
      data: { chaJianId, wenJianId2, dtoState },
    });
  }
}
