/**
 * Isolated short-lived sandbox child worker (`--disallow-code-generation-from-strings`, `env: {}`).
 *
 * Security invariants:
 * - Spawned with an empty `env: {}` so host credentials/tokens/secrets are NEVER present in this process.
 * - Started with Node flag `--disallow-code-generation-from-strings` so any host-realm function constructor
 *   escape (`DfApp.plugin.getUserInfo.constructor('return process')()`, `lodash.get.constructor(...)`,
 *   `setTimeout.constructor(...)`, `parent.Object.constructor(...)`) immediately throws `EvalError`.
 * - Imports ONLY `node:crypto` and `node:vm` (zero credential/HTTP client modules loaded in child).
 * - In `live_magic_readonly` mode, all real HTTP calls are delegated over IPC to the parent process,
 *   which enforces lazy MagicScript source inspection + Fail-Closed write blocking before sending any request.
 */
import crypto from 'node:crypto';
import vm from 'node:vm';

// Defense-in-depth: wipe any OS-injected env vars (e.g. macOS __CF_USER_TEXT_ENCODING) when running as IPC worker.
if (typeof process.send === 'function') {
  for (const k of Object.keys(process.env)) {
    if (!k.startsWith('NODE_CHANNEL_')) {
      delete process.env[k];
    }
  }
}

const DEFAULT_VM_SYNC_TIMEOUT_MS = 2000;
const DEFAULT_PLUGIN_TIMEOUT_MS = 60000;

function joinApiPath(...segments) {
  const cleaned = segments
    .filter((s) => s !== null && s !== undefined)
    .map((s) => String(s).trim())
    .filter(Boolean)
    .join('/')
    .replace(/\/+/g, '/');
  if (!cleaned || cleaned === '/') return '/';
  return cleaned.startsWith('/') ? cleaned.replace(/\/+$/, '') || '/' : `/${cleaned.replace(/\/+$/, '')}`;
}

export function safeStringify(obj) {
  const stack = [];
  const serialize = (value) => {
    if (value === null) return 'null';
    const type = typeof value;
    if (type === 'string') return JSON.stringify(value);
    if (type === 'number') return Number.isFinite(value) ? String(value) : 'null';
    if (type === 'boolean') return value ? 'true' : 'false';
    if (type === 'undefined' || type === 'function') return undefined;
    if (value._isVue) return undefined;
    if (stack.includes(value)) return undefined;
    if (Array.isArray(value)) {
      stack.push(value);
      const items = value.map((v) => {
        const r = serialize(v);
        return r === undefined ? 'null' : r;
      });
      stack.pop();
      return '[' + items.join(',') + ']';
    }
    stack.push(value);
    const pairs = [];
    for (const k of Object.keys(value)) {
      if (k.startsWith('_') || k.startsWith('$')) continue;
      const v = serialize(value[k]);
      if (v !== undefined) {
        pairs.push(JSON.stringify(k) + ':' + v);
      }
    }
    stack.pop();
    return '{' + pairs.join(',') + '}';
  };
  return serialize(obj);
}

// ---- Zero-dependency utility implementations for DfApp.plugin ----

function createLodashShim() {
  const get = (obj, pathStr, defaultValue) => {
    if (obj == null) return defaultValue;
    const parts = Array.isArray(pathStr)
      ? pathStr
      : String(pathStr || '').replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj;
    for (const p of parts) {
      if (cur == null || typeof cur !== 'object') return defaultValue;
      cur = cur[p];
    }
    return cur === undefined ? defaultValue : cur;
  };
  const set = (obj, pathStr, value) => {
    if (!obj || typeof obj !== 'object') return obj;
    const parts = Array.isArray(pathStr)
      ? pathStr
      : String(pathStr || '').replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean);
    let cur = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      const k = parts[i];
      if (!cur[k] || typeof cur[k] !== 'object') cur[k] = {};
      cur = cur[k];
    }
    if (parts.length > 0) cur[parts[parts.length - 1]] = value;
    return obj;
  };
  const cloneDeep = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (v instanceof Date) return new Date(v.getTime());
    if (Array.isArray(v)) return v.map(cloneDeep);
    const out = {};
    for (const k of Object.keys(v)) out[k] = cloneDeep(v[k]);
    return out;
  };
  const isEmpty = (v) => {
    if (v == null) return true;
    if (typeof v === 'string' || Array.isArray(v)) return v.length === 0;
    if (v instanceof Map || v instanceof Set) return v.size === 0;
    if (typeof v === 'object') return Object.keys(v).length === 0;
    return false;
  };
  const isEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const uniq = (arr) => (Array.isArray(arr) ? [...new Set(arr)] : []);
  const uniqBy = (arr, iter) => {
    if (!Array.isArray(arr)) return [];
    const fn = typeof iter === 'function' ? iter : (x) => get(x, iter);
    const seen = new Set();
    return arr.filter((x) => {
      const k = fn(x);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  };
  const pick = (obj, keys) => {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    for (const k of keys || []) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) out[k] = obj[k];
    }
    return out;
  };
  const omit = (obj, keys) => {
    const out = {};
    if (!obj || typeof obj !== 'object') return out;
    const drop = new Set(keys || []);
    for (const k of Object.keys(obj)) {
      if (!drop.has(k)) out[k] = obj[k];
    }
    return out;
  };
  const groupBy = (arr, iter) => {
    const fn = typeof iter === 'function' ? iter : (x) => get(x, iter);
    const out = {};
    for (const item of arr || []) {
      const k = String(fn(item));
      if (!out[k]) out[k] = [];
      out[k].push(item);
    }
    return out;
  };
  const keyBy = (arr, iter) => {
    const fn = typeof iter === 'function' ? iter : (x) => get(x, iter);
    const out = {};
    for (const item of arr || []) out[String(fn(item))] = item;
    return out;
  };
  const merge = (target, ...sources) => {
    const out = target && typeof target === 'object' ? target : {};
    for (const src of sources) {
      if (!src || typeof src !== 'object') continue;
      for (const k of Object.keys(src)) {
        if (src[k] && typeof src[k] === 'object' && !Array.isArray(src[k])) {
          out[k] = merge(out[k] && typeof out[k] === 'object' ? out[k] : {}, src[k]);
        } else {
          out[k] = src[k];
        }
      }
    }
    return out;
  };
  const debounce = (fn, wait = 0) => {
    let t = null;
    return (...args) => {
      if (t) clearTimeout(t);
      t = setTimeout(() => fn(...args), wait);
    };
  };
  const throttle = (fn, wait = 0) => {
    let last = 0;
    return (...args) => {
      const now = Date.now();
      if (now - last >= wait) {
        last = now;
        return fn(...args);
      }
      return undefined;
    };
  };
  return {
    get,
    set,
    cloneDeep,
    isEmpty,
    isEqual,
    uniq,
    uniqBy,
    pick,
    omit,
    groupBy,
    keyBy,
    merge,
    debounce,
    throttle,
    isNil: (v) => v === null || v === undefined,
    isArray: Array.isArray,
    isString: (v) => typeof v === 'string',
    isNumber: (v) => typeof v === 'number' && !Number.isNaN(v),
    isFunction: (v) => typeof v === 'function',
    isPlainObject: (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v),
    trim: (s) => String(s ?? '').trim(),
    compact: (arr) => (Array.isArray(arr) ? arr.filter(Boolean) : []),
    flatten: (arr) => (Array.isArray(arr) ? arr.flat() : []),
    chunk: (arr, size = 1) => {
      if (!Array.isArray(arr) || size < 1) return [];
      const out = [];
      for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
      return out;
    },
    sumBy: (arr, iter) => {
      const fn = typeof iter === 'function' ? iter : (x) => Number(get(x, iter) || 0);
      return (arr || []).reduce((acc, item) => acc + Number(fn(item) || 0), 0);
    },
  };
}

function createCryptoJsShim() {
  const wrapBytes = (buf) => ({
    _buf: Buffer.from(buf),
    toString(encoder) {
      if (!encoder || encoder === enc.Hex) return this._buf.toString('hex');
      if (encoder === enc.Base64) return this._buf.toString('base64');
      if (encoder === enc.Utf8) return this._buf.toString('utf8');
      if (encoder === enc.Latin1) return this._buf.toString('latin1');
      return this._buf.toString('hex');
    },
  });
  const enc = {
    Utf8: {
      parse: (str) => wrapBytes(Buffer.from(String(str ?? ''), 'utf8')),
      stringify: (wa) => (wa?._buf ? wa._buf.toString('utf8') : String(wa ?? '')),
    },
    Hex: {
      parse: (str) => wrapBytes(Buffer.from(String(str ?? ''), 'hex')),
      stringify: (wa) => (wa?._buf ? wa._buf.toString('hex') : String(wa ?? '')),
    },
    Base64: {
      parse: (str) => wrapBytes(Buffer.from(String(str ?? ''), 'base64')),
      stringify: (wa) => (wa?._buf ? wa._buf.toString('base64') : String(wa ?? '')),
    },
    Latin1: {
      parse: (str) => wrapBytes(Buffer.from(String(str ?? ''), 'latin1')),
      stringify: (wa) => (wa?._buf ? wa._buf.toString('latin1') : String(wa ?? '')),
    },
  };
  const mode = { CBC: 'cbc', ECB: 'ecb', CTR: 'ctr', CFB: 'cfb', OFB: 'ofb' };
  const pad = { Pkcs7: 'pkcs7', Pkcs5: 'pkcs5', NoPadding: 'nopadding', Iso10126: 'iso10126', Iso97971: 'iso97971', AnsiX923: 'ansix923' };

  const toBuf = (v) => (v && v._buf ? v._buf : Buffer.from(String(v ?? ''), 'utf8'));
  const hashFn = (alg) => (data) => wrapBytes(crypto.createHash(alg).update(toBuf(data)).digest());
  const hmacFn = (alg) => (data, key) => wrapBytes(crypto.createHmac(alg, toBuf(key)).update(toBuf(data)).digest());

  const resolveAesAlg = (keyBuf, m) => {
    const bits = keyBuf.length <= 16 ? 128 : keyBuf.length <= 24 ? 192 : 256;
    const normMode = (m || 'cbc').toLowerCase();
    return { alg: `aes-${bits}-${normMode}`, key: Buffer.concat([keyBuf, Buffer.alloc(bits / 8)]).subarray(0, bits / 8), isEcb: normMode === 'ecb' };
  };

  const AES = {
    encrypt(msg, key, cfg = {}) {
      const kBuf = toBuf(key);
      const { alg, key: normKey, isEcb } = resolveAesAlg(kBuf, cfg.mode);
      const iv = isEcb ? null : Buffer.concat([toBuf(cfg.iv || ''), Buffer.alloc(16)]).subarray(0, 16);
      const cipher = crypto.createCipheriv(alg, normKey, iv);
      if (cfg.padding === pad.NoPadding) cipher.setAutoPadding(false);
      const ct = Buffer.concat([cipher.update(toBuf(msg)), cipher.final()]);
      return { ciphertext: wrapBytes(ct), toString: () => ct.toString('base64') };
    },
    decrypt(ctInput, key, cfg = {}) {
      const kBuf = toBuf(key);
      const { alg, key: normKey, isEcb } = resolveAesAlg(kBuf, cfg.mode);
      const iv = isEcb ? null : Buffer.concat([toBuf(cfg.iv || ''), Buffer.alloc(16)]).subarray(0, 16);
      const rawCt = typeof ctInput === 'string'
        ? Buffer.from(ctInput, 'base64')
        : (ctInput?.ciphertext?._buf || toBuf(ctInput));
      const decipher = crypto.createDecipheriv(alg, normKey, iv);
      if (cfg.padding === pad.NoPadding) decipher.setAutoPadding(false);
      return wrapBytes(Buffer.concat([decipher.update(rawCt), decipher.final()]));
    },
  };

  const TripleDES = {
    encrypt(msg, key, cfg = {}) {
      const rawKey = toBuf(key);
      let key24;
      if (rawKey.length >= 24) key24 = rawKey.subarray(0, 24);
      else if (rawKey.length === 16) key24 = Buffer.concat([rawKey, rawKey.subarray(0, 8)]);
      else key24 = Buffer.concat([rawKey, Buffer.alloc(24)]).subarray(0, 24);
      const normMode = (cfg.mode || 'cbc').toLowerCase();
      const isEcb = normMode === 'ecb';
      const iv = isEcb ? null : Buffer.concat([toBuf(cfg.iv || ''), Buffer.alloc(8)]).subarray(0, 8);
      const cipher = crypto.createCipheriv(`des-ede3-${normMode}`, key24, iv);
      if (cfg.padding === pad.NoPadding) cipher.setAutoPadding(false);
      const ct = Buffer.concat([cipher.update(toBuf(msg)), cipher.final()]);
      return { ciphertext: wrapBytes(ct), toString: () => ct.toString('base64') };
    },
    decrypt(ctInput, key, cfg = {}) {
      const rawKey = toBuf(key);
      let key24;
      if (rawKey.length >= 24) key24 = rawKey.subarray(0, 24);
      else if (rawKey.length === 16) key24 = Buffer.concat([rawKey, rawKey.subarray(0, 8)]);
      else key24 = Buffer.concat([rawKey, Buffer.alloc(24)]).subarray(0, 24);
      const normMode = (cfg.mode || 'cbc').toLowerCase();
      const isEcb = normMode === 'ecb';
      const iv = isEcb ? null : Buffer.concat([toBuf(cfg.iv || ''), Buffer.alloc(8)]).subarray(0, 8);
      const rawCt = typeof ctInput === 'string'
        ? Buffer.from(ctInput, 'base64')
        : (ctInput?.ciphertext?._buf || toBuf(ctInput));
      const decipher = crypto.createDecipheriv(`des-ede3-${normMode}`, key24, iv);
      if (cfg.padding === pad.NoPadding) decipher.setAutoPadding(false);
      return wrapBytes(Buffer.concat([decipher.update(rawCt), decipher.final()]));
    },
  };

  return {
    enc,
    mode,
    pad,
    MD5: hashFn('md5'),
    SHA1: hashFn('sha1'),
    SHA256: hashFn('sha256'),
    SHA512: hashFn('sha512'),
    HmacSHA256: hmacFn('sha256'),
    AES,
    TripleDES,
  };
}

class JSEncryptShim {
  constructor() {
    this._pubKey = '';
    this._privKey = '';
  }
  setPublicKey(key) {
    const s = String(key || '').trim();
    this._pubKey = s.includes('BEGIN PUBLIC KEY')
      ? s
      : `-----BEGIN PUBLIC KEY-----\n${s}\n-----END PUBLIC KEY-----`;
  }
  setPrivateKey(key) {
    const s = String(key || '').trim();
    this._privKey = s.includes('BEGIN')
      ? s
      : `-----BEGIN PRIVATE KEY-----\n${s}\n-----END PRIVATE KEY-----`;
  }
  encrypt(str) {
    if (!this._pubKey) return false;
    try {
      const out = crypto.publicEncrypt(
        { key: this._pubKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(String(str ?? ''), 'utf8')
      );
      return out.toString('base64');
    } catch {
      return false;
    }
  }
  decrypt(b64) {
    if (!this._privKey) return false;
    try {
      const out = crypto.privateDecrypt(
        { key: this._privKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(String(b64 ?? ''), 'base64')
      );
      return out.toString('utf8');
    } catch {
      return false;
    }
  }
}

export function jsonToXml(jsonObj, rootName) {
  let xml = '';
  if (jsonObj && typeof jsonObj === 'object') {
    for (const prop of Object.keys(jsonObj)) {
      const val = jsonObj[prop];
      if (Array.isArray(val)) {
        for (const item of val) {
          xml += jsonToXml(item, prop);
        }
      } else if (val && typeof val === 'object') {
        xml += `<${prop}>${jsonToXml(val)}</${prop}>`;
      } else {
        xml += `<${prop}>${val ?? ''}</${prop}>`;
      }
    }
  }
  return rootName ? `<${rootName}>${xml}</${rootName}>` : xml;
}

export function xmlToJson(xml) {
  const src = String(xml || '').replace(/<\?[\s\S]*?\?>/g, '').trim();
  const parseNode = (str) => {
    const out = {};
    const tagRx = /<([A-Za-z0-9_:-]+)([^>]*)>([\s\S]*?)<\/\1>/g;
    let matched = false;
    for (const m of str.matchAll(tagRx)) {
      matched = true;
      const tag = m[1];
      const inner = m[3].trim();
      const val = /<[A-Za-z0-9_:-]+/.test(inner) ? parseNode(inner) : inner;
      if (out[tag] === undefined) out[tag] = val;
      else if (Array.isArray(out[tag])) out[tag].push(val);
      else out[tag] = [out[tag], val];
    }
    return matched ? out : str;
  };
  return parseNode(src);
}

export function parseXMLExamAndLab(xmlString) {
  const result = { exammaster: [], exam_subitem: [], labmaster: [], lab_subitem: [] };
  const src = String(xmlString || '');
  for (const section of Object.keys(result)) {
    const secRx = new RegExp(`<${section}[^>]*>([\\s\\S]*?)<\\/${section}>`, 'i');
    const secMatch = src.match(secRx);
    if (!secMatch) continue;
    const itemRx = /<item\b([^>]*?)\/?>/gi;
    for (const im of secMatch[1].matchAll(itemRx)) {
      const attrs = {};
      for (const am of im[1].matchAll(/([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g)) {
        attrs[am[1]] = am[2];
      }
      result[section].push(attrs);
    }
  }
  return result;
}

function filterFormatDate(dateInput, fmt = 'yyyy-MM-dd hh:mm:ss') {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (Number.isNaN(d.getTime())) return '';
  const pad2 = (n) => String(n).padStart(2, '0');
  return String(fmt)
    .replace(/yyyy|YYYY/g, String(d.getFullYear()))
    .replace(/MM/g, pad2(d.getMonth() + 1))
    .replace(/dd|DD/g, pad2(d.getDate()))
    .replace(/hh|HH/g, pad2(d.getHours()))
    .replace(/mm/g, pad2(d.getMinutes()))
    .replace(/ss/g, pad2(d.getSeconds()));
}

// IPC live-proxy bridge: parent performs lazy source inspection, Fail-Closed check, and HTTP invocation.
let nextIpcReqId = 1;
const pendingIpcRequests = new Map();

function requestParentLiveHttp(payload) {
  return new Promise((resolve, reject) => {
    if (typeof process.send !== 'function') {
      reject(new Error('IPC 通道不可用，无法执行 live_magic_readonly 代理请求。'));
      return;
    }
    const reqId = `ipc_${nextIpcReqId++}`;
    pendingIpcRequests.set(reqId, { resolve, reject });
    process.send({ type: 'live_http_request', reqId, ...payload });
  });
}

function buildWorkerNetworkHandlers({
  scenario,
  mode,
  mockResponses = {},
  trace,
  simulatedTimeoutDelayMs = 260,
}) {
  const resolveMockForScenario = (url, method, data) => {
    const custom = mockResponses && mockResponses[scenario];
    if (custom !== undefined) return custom;
    if (scenario === 'ok') {
      return {
        status: 200,
        data: {
          returnCode: 1,
          returnData: { pass: true, block: false, hit: false, req: 0, msg: 'ok', echoUrl: url, echoMethod: method },
          returnMessage: '',
        },
      };
    }
    if (scenario === 'block') {
      return {
        status: 200,
        data: {
          returnCode: 1,
          returnData: { pass: false, block: true, hit: true, req: 2, msg: '模拟规则拦截：业务校验不通过' },
          returnMessage: '',
        },
      };
    }
    if (scenario === 'down') {
      return { networkError: 'ECONNREFUSED: simulated downstream unavailable' };
    }
    if (scenario === 'timeout') {
      return {
        delayMs: simulatedTimeoutDelayMs,
        status: 200,
        data: { returnCode: 1, returnData: { pass: true, delayed: true }, returnMessage: '' },
      };
    }
    return {
      status: 200,
      data: { returnCode: 1, returnData: { pass: true, echo: data || {} }, returnMessage: '' },
    };
  };

  async function dispatchHttp(clientName, configOrUrl, extraCfg) {
    const cfg = typeof configOrUrl === 'string'
      ? { url: configOrUrl, ...(extraCfg || {}) }
      : { ...(configOrUrl || {}) };
    const rawUrl = String(cfg.url || '');
    const method = String(cfg.method || (cfg.data !== undefined ? 'POST' : 'GET')).toUpperCase();
    // Strip query/hash only for offline trace preview; pass rawUrl verbatim to parent authoritative guard in live mode
    const rawNoHash = rawUrl.split('#')[0];
    const rawPathPart = rawNoHash.split('?')[0];
    const normPath = joinApiPath(
      rawPathPart
        .replace(/^https?:\/\/[^/]+/i, '')
        .replace(/^\/api\/(?:df-oapi|jd-api)(?=\/|$)/i, '')
        .replace(/^\/(?:df-oapi|jd-api)(?=\/|$)/i, '')
    );

    trace.requests.push({
      client: clientName,
      url: rawUrl,
      normPath,
      method,
      hasData: cfg.data !== undefined,
      hasParams: cfg.params !== undefined,
      mode,
      scenario,
    });

    if (mode === 'live_magic_readonly' && scenario === 'ok') {
      const ipcResp = await requestParentLiveHttp({
        rawUrl,
        normPath,
        method,
        query: cfg.params || null,
        body: cfg.data ?? null,
        headers: cfg.headers || {},
        timeoutMs: Number(cfg.timeout) || 15000,
      });
      if (!ipcResp.ok) {
        const err = new Error(ipcResp.error || 'live_magic_readonly 代理请求被拒绝');
        if (ipcResp.code) err.code = ipcResp.code;
        if (ipcResp.securityBlocked) {
          trace.securityBlocks.push({
            normPath,
            rawUrl,
            method,
            code: ipcResp.code || 'LIVE_MAGIC_BLOCKED',
            message: err.message,
          });
        }
        throw err;
      }
      const res = ipcResp.res;
      trace.liveCalls.push({
        normPath: ipcResp.cleanPath || normPath,
        method,
        httpStatus: res.httpStatus,
        latencyMs: res.latencyMs,
        isJson: res.isJson,
      });
      if (clientName === 'axios' || cfg.noFormat === true) {
        return { status: res.httpStatus, data: res.data ?? res.rawPreview, headers: {}, config: cfg };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.httpStatus}`);
      }
      if (res.data && typeof res.data === 'object' && res.data.returnCode !== undefined) {
        if (res.data.returnCode === 1 || res.data.returnCode === '1') {
          return res.data.returnData;
        }
        throw new Error(res.data.returnMessage || '请求错误');
      }
      if (res.data && typeof res.data === 'object' && res.data.code === 1 && res.data.data !== undefined) {
        return res.data.data;
      }
      return res.data ?? res.rawPreview;
    }

    // Offline mock execution
    const mock = resolveMockForScenario(rawUrl, method, cfg.data ?? cfg.params);
    if (mock.delayMs) {
      await new Promise((r) => setTimeout(r, mock.delayMs));
    }
    if (mock.networkError) {
      throw new Error(mock.networkError);
    }
    const status = mock.status ?? 200;
    const body = mock.data;
    if (clientName === 'axios' || cfg.noFormat === true || cfg.responseType === 'blob') {
      if (status >= 400) {
        const err = new Error(`Request failed with status code ${status}`);
        err.response = { status, data: body };
        throw err;
      }
      return { status, data: body, headers: {}, config: cfg };
    }
    if (status !== 200) {
      throw new Error(`HTTP ${status}`);
    }
    if (body && typeof body === 'object' && body.returnCode !== undefined) {
      if (body.returnCode === 1 || body.returnCode === '1') {
        return body.returnData;
      }
      throw new Error(body.returnMessage || '请求错误');
    }
    return body;
  }

  const requestFn = (cfg) => dispatchHttp('request', cfg);
  requestFn.baseURL = '/api/df-oapi';
  requestFn.get = (url, cfg) => dispatchHttp('request', url, { ...(cfg || {}), method: 'GET' });
  requestFn.post = (url, data, cfg) => dispatchHttp('request', url, { ...(cfg || {}), method: 'POST', data });
  requestFn.put = (url, data, cfg) => dispatchHttp('request', url, { ...(cfg || {}), method: 'PUT', data });
  requestFn.delete = (url, cfg) => dispatchHttp('request', url, { ...(cfg || {}), method: 'DELETE' });

  const axiosFn = (urlOrCfg, cfg) => dispatchHttp('axios', urlOrCfg, cfg);
  axiosFn.get = (url, cfg) => dispatchHttp('axios', url, { ...(cfg || {}), method: 'GET' });
  axiosFn.post = (url, data, cfg) => dispatchHttp('axios', url, { ...(cfg || {}), method: 'POST', data });
  axiosFn.put = (url, data, cfg) => dispatchHttp('axios', url, { ...(cfg || {}), method: 'PUT', data });
  axiosFn.delete = (url, cfg) => dispatchHttp('axios', url, { ...(cfg || {}), method: 'DELETE' });
  axiosFn.request = (cfg) => dispatchHttp('axios', cfg);
  axiosFn.create = () => axiosFn;

  return { request: requestFn, axios: axiosFn };
}

async function executeScenarioInWorker({
  code,
  chaJianPzJson,
  parsedPz,
  maoDianDm,
  inputParams,
  scenario,
  mode,
  mockResponses,
  fuJiaScripts,
  vmSyncTimeoutMs = DEFAULT_VM_SYNC_TIMEOUT_MS,
}) {
  const trace = {
    requests: [],
    liveCalls: [],
    securityBlocks: [],
    messages: [],
    dialogs: [],
    logs: [],
    shellCalls: [],
    events: [],
    prints: [],
    tabs: [],
    urls: [],
    directConfigReads: [],
    contractWarnings: [],
  };

  const CryptoJS = createCryptoJsShim();
  const lodash = createLodashShim();
  const { request, axios } = buildWorkerNetworkHandlers({
    scenario,
    mode,
    mockResponses,
    trace,
    simulatedTimeoutDelayMs: 260,
  });

  // Build faithful DTO_GY_ChaJian pluginConfig with Proxy trap detector (Constraint 4)
  const rawPluginConfig = {
    chaJianId: 'SIM_CJ_001',
    chaJianMc: '沙箱模拟插件',
    banBen: '1.0',
    chaJianLx: 1,
    qiYongBz: 2,
    maoDianDm: String(maoDianDm || '2'),
    chaJianPz: chaJianPzJson,
  };
  const pluginConfigProxy = new Proxy(rawPluginConfig, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && !(prop in target) && parsedPz && Object.prototype.hasOwnProperty.call(parsedPz, prop)) {
        trace.directConfigReads.push(prop);
      }
      return Reflect.get(target, prop, receiver);
    },
  });

  const md5Encryption = (data) => crypto.createHash('md5').update(String(data ?? ''), 'utf8').digest('hex');
  const TripledesCode = (data, key = 'eWorldTomTaw#7=*', iv = 'TomTaw#7', m = 'cbc', p = 'PKCS7') => {
    const encrypted = CryptoJS.TripleDES.encrypt(CryptoJS.enc.Utf8.parse(data), CryptoJS.enc.Utf8.parse(key), {
      iv: CryptoJS.enc.Utf8.parse(iv),
      mode: CryptoJS.mode[String(m || 'cbc').toUpperCase()] || CryptoJS.mode.CBC,
      padding: CryptoJS.pad[p] || CryptoJS.pad.Pkcs7,
    });
    return encrypted.toString();
  };

  const computeFileMD5 = async (blobLike, onProgress) => {
    let buf;
    if (Buffer.isBuffer(blobLike)) buf = blobLike;
    else if (blobLike instanceof Uint8Array) buf = Buffer.from(blobLike);
    else if (blobLike && typeof blobLike.arrayBuffer === 'function') buf = Buffer.from(await blobLike.arrayBuffer());
    else buf = Buffer.from(String(blobLike ?? ''), 'utf8');
    if (typeof onProgress === 'function') onProgress(100);
    return crypto.createHash('md5').update(buf).digest('hex');
  };

  let callbackInvocations = 0;

  // EXACT 44 members matching loadScript.vue:73-80, 277-319, 1130-1132
  const dfAppPlugin = {
    // 3 base members
    inputParams: safeStringify(inputParams),
    performAction: (res) => {
      callbackInvocations += 1;
      return Promise.resolve(res);
    },
    destroy() {
      this.inputParams = null;
      this.performAction = null;
    },
    // 1 config member
    pluginConfig: pluginConfigProxy,
    // 40 extension members
    lodash,
    axios,
    request,
    logInfo: {
      log: (...a) => trace.logs.push({ level: 'log', args: a.map(String) }),
      error: (...a) => trace.logs.push({ level: 'error', args: a.map(String) }),
      warn: (...a) => trace.logs.push({ level: 'warn', args: a.map(String) }),
      info: (...a) => trace.logs.push({ level: 'info', args: a.map(String) }),
      debug: (...a) => trace.logs.push({ level: 'debug', args: a.map(String) }),
      time: (...a) => trace.logs.push({ level: 'time', args: a.map(String) }),
      timeEnd: (...a) => trace.logs.push({ level: 'timeEnd', args: a.map(String) }),
    },
    message: Object.assign(
      (opts) => {
        trace.messages.push(typeof opts === 'string' ? { message: opts, type: 'info' } : opts);
      },
      {
        info: (m) => trace.messages.push({ message: String(m), type: 'info' }),
        success: (m) => trace.messages.push({ message: String(m), type: 'success' }),
        warning: (m) => trace.messages.push({ message: String(m), type: 'warning' }),
        error: (m) => trace.messages.push({ message: String(m), type: 'error' }),
      }
    ),
    pluginUtils: {
      getUuid: () => crypto.randomUUID().replace(/-/g, ''),
      filterFormatDate,
    },
    getUserInfo: () => ({
      yongHuId: 'SIM_DOC_01',
      zhiGongId: 'SIM_DOC_01',
      zhiGongXm: '模拟医师',
      keShiId: 'SIM_KS_01',
      keShiMc: '模拟门诊内科',
      yuanQuId: '1',
    }),
    openDialog: async (data) => {
      if (data && typeof data === 'object' && 'innerText' in data && !('innerTEXT' in data)) {
        trace.contractWarnings.push('openDialog 入参使用了小写 innerText，宿主真实契约为大写 innerTEXT。');
      }
      trace.dialogs.push({ type: 'openDialog', data });
      return { returnCode: 1, returnData: { confirmed: true }, returnMsg: '' };
    },
    dialogResolve: (val) => trace.dialogs.push({ type: 'dialogResolve', val }),
    dialogReject: (val) => trace.dialogs.push({ type: 'dialogReject', val }),
    openRecogDialog: async (cfg) => {
      trace.dialogs.push({ type: 'openRecogDialog', cfg });
      return { confirmed: true };
    },
    openUniversalLabRecognitionDialog: async (cfg) => {
      trace.dialogs.push({ type: 'openUniversalLabRecognitionDialog', cfg });
      return { confirmed: true, items: [] };
    },
    openAiChatDialog: async (cfg) => {
      trace.dialogs.push({ type: 'openAiChatDialog', cfg });
      if (!cfg?.dialogBind?.showDialog) throw new Error('showDialog is false');
    },
    executeAiWorkflow: async (cfg) => {
      trace.dialogs.push({ type: 'executeAiWorkflow', cfg });
      if (!cfg?.dialogBind?.showDialog) throw new Error('showDialog is false, cannot execute workflow');
      return { ok: true, output: {} };
    },
    callShellFunction: async (cfg) => {
      trace.shellCalls.push(cfg);
      return { returnCode: 1, returnData: { mockShell: true } };
    },
    getCanShuList: async (canShuIdList = []) => {
      const m = new Map();
      for (const id of canShuIdList || []) m.set(id, '1');
      return m;
    },
    getDongTaiCxList: async (list) => {
      trace.events.push({ type: 'getDongTaiCxList', count: Array.isArray(list) ? list.length : 0 });
      return [];
    },
    addTab: (route) => trace.tabs.push(route),
    getYingYongInfo: () => ({ yuanQuId: '1', yingYongId: '040101', yingYongMc: '门诊医生站', xiTongId: '04' }),
    getLocalComputerInfo: () => ({ ip: '127.0.0.1', mac: '00-00-00-00-00-00', hostName: 'SIM-HOST' }),
    jsonToXml,
    xmlToJson,
    md5Encryption,
    AESCode: async (data = [], type = 'encode') => ({ type, data }),
    getZhiGongDa: () => ({ zhiGongId: 'SIM_DOC_01', zhiGongXm: '模拟医师', yuanQuId: '1', keShiId: 'SIM_KS_01' }),
    getJiChuZdOptions: async (daiMaLbs = []) => {
      const out = {};
      for (const lb of daiMaLbs || []) out[lb] = [];
      return out;
    },
    TripledesCode,
    parseXMLExamAndLab,
    openNewUrl: (urlString) => trace.urls.push(String(urlString || '')),
    globalEvent: (name, cfg) => trace.events.push({ type: 'globalEvent', name, cfg }),
    openCustomFormDialog: async (cfg) => {
      trace.dialogs.push({ type: 'openCustomFormDialog', cfg });
      return { confirmed: true };
    },
    print: async (data, type = 'print') => {
      if (!['print', 'daYinDz', 'PDFBase64'].includes(type)) {
        throw new Error('打印类型有误,请检查相关参数');
      }
      trace.prints.push({ type, hasData: Boolean(data) });
      return { ok: true };
    },
    getCurrentKeShi: () => ({ keShiId: 'SIM_KS_01', keShiMc: '模拟门诊内科' }),
    getActiveCaiDan: () => ({ caiDanId: 'SIM_CD_01', caiDanMc: '门诊病历' }),
    getConfig: (key) => ({ key, value: null }),
    CryptoJS,
    JSEncrypt: JSEncryptShim,
    computeFileMD5,
    confirmMessage: async (msg, title = '提示', config) => {
      trace.dialogs.push({ type: 'confirmMessage', msg, title, config });
      return 'confirm';
    },
    html2pdfByWjId: async (wenJianId) => ({ wenJianId, pdfUrl: 'about:blank' }),
  };

  // Pre-execute fuJiaScripts on isolated parent context (matching loadScript.vue:956-1007)
  const parentSandbox = {
    console: { log() {}, info() {}, warn() {}, error() {} },
    JSON,
    Math,
    Date,
    RegExp,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Map,
    Set,
    Promise,
  };
  parentSandbox.window = parentSandbox;
  parentSandbox.self = parentSandbox;
  parentSandbox.globalThis = parentSandbox;
  const parentCtx = vm.createContext(parentSandbox, {
    codeGeneration: { strings: false, wasm: false },
  });
  for (let i = 0; i < (fuJiaScripts || []).length; i++) {
    const src = String(fuJiaScripts[i] || '');
    if (!src.trim()) continue;
    new vm.Script(src, { filename: `fujia_${i}.js` }).runInContext(parentCtx, { timeout: vmSyncTimeoutMs });
  }

  // Isolated iframe sandbox (NO process, NO require, NO fs, NO Buffer, NO module)
  const fakeEl = () => ({ style: { cssText: '' }, appendChild() {}, textContent: '', src: '', onclick: null, id: '' });
  const sandbox = {
    DfApp: { plugin: dfAppPlugin },
    parent: parentSandbox,
    console: {
      log: (...a) => trace.logs.push({ level: 'console.log', args: a.map(String) }),
      info: (...a) => trace.logs.push({ level: 'console.info', args: a.map(String) }),
      warn: (...a) => trace.logs.push({ level: 'console.warn', args: a.map(String) }),
      error: (...a) => trace.logs.push({ level: 'console.error', args: a.map(String) }),
    },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: fakeEl,
      body: { appendChild() {} },
    },
    sessionStorage: {
      getItem: (k) => (k === 'userInfo' ? JSON.stringify(dfAppPlugin.getUserInfo()) : null),
      setItem() {},
      removeItem() {},
    },
    setTimeout,
    clearTimeout,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    encodeURIComponent,
    decodeURIComponent,
    btoa: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
    atob: (s) => Buffer.from(String(s), 'base64').toString('latin1'),
    fetch: (url, init) => {
      trace.requests.push({ client: 'fetch', url: String(url), method: (init?.method || 'GET').toUpperCase(), mode, scenario });
      if (scenario === 'down') return Promise.reject(new Error('ECONNREFUSED: simulated fetch down'));
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ returnCode: 1, returnData: { pass: scenario !== 'block', block: scenario === 'block' } }),
        text: async () => JSON.stringify({ returnCode: 1, returnData: { pass: scenario !== 'block', block: scenario === 'block' } }),
      });
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  const t0 = Date.now();
  try {
    new vm.Script(code, { filename: 'main.js' }).runInContext(ctx, { timeout: vmSyncTimeoutMs });
  } catch (err) {
    return {
      scenario,
      ok: false,
      latencyMs: Date.now() - t0,
      error: `脚本加载失败: ${err?.name ? `${err.name}: ` : ''}${err?.message || String(err)}`,
      errorName: err?.name || 'Error',
      trace,
    };
  }

  if (callbackInvocations > 0) {
    return {
      scenario,
      ok: false,
      latencyMs: Date.now() - t0,
      error: '双跑阻断：脚本加载期间主动触发了 DfApp.plugin.performAction（存在自执行 IIFE），宿主 conCatjs 会导致执行两次。',
      trace,
    };
  }

  if (typeof sandbox.performAction !== 'function') {
    return {
      scenario,
      ok: false,
      latencyMs: Date.now() - t0,
      error: '未找到顶层 performAction(inputParams) 入口函数。',
      trace,
    };
  }

  const configuredTimeoutMs = Number(parsedPz?.timeout) > 0 ? Number(parsedPz.timeout) : DEFAULT_PLUGIN_TIMEOUT_MS;
  const effectiveRaceMs = scenario === 'timeout' ? Math.min(configuredTimeoutMs, 100) : Math.min(configuredTimeoutMs, 15000);
  const interruptType = parsedPz?.interruptType;
  const isInterruptMode = interruptType === 0 || interruptType === '0';

  let pluginResult = null;
  let timedOut = false;
  let thrownError = null;

  let timer = null;
  try {
    sandbox.__SIM_INPUT__ = JSON.parse(dfAppPlugin.inputParams);
    const execPromise = Promise.resolve(
      vm.runInContext('performAction(__SIM_INPUT__)', ctx, { timeout: vmSyncTimeoutMs })
    );
    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const e = new Error(`【${rawPluginConfig.chaJianMc}】调用超时无返回，已跳过，业务可继续`);
        e.isPluginTimeout = true;
        reject(e);
      }, effectiveRaceMs);
    });
    pluginResult = await Promise.race([execPromise, timeoutPromise]);
  } catch (err) {
    if (err && err.isPluginTimeout) {
      timedOut = true;
      pluginResult = {
        status: 'timeout',
        isSuccess: true,
        timedOut: true,
        errorMsg: err.message,
        result: null,
      };
    } else {
      thrownError = err;
    }
  } finally {
    if (timer) clearTimeout(timer);
  }

  const latencyMs = Date.now() - t0;
  const failures = [];

  if (trace.securityBlocks.length > 0) {
    for (const blk of trace.securityBlocks) {
      failures.push(`安全拦截 [${blk.code}]: ${blk.message}`);
    }
  }
  if (trace.directConfigReads.length > 0) {
    failures.push(
      `检测到直接读取 pluginConfig.${[...new Set(trace.directConfigReads)].join('/')} 得到 undefined：必须先 JSON.parse(DfApp.plugin.pluginConfig.chaJianPz)。`
    );
  }
  if (thrownError) {
    const prefix = thrownError?.name ? `${thrownError.name}: ` : '';
    failures.push(`performAction 抛出未捕获异常: ${prefix}${thrownError?.message || String(thrownError)}`);
  }

  let hostAction = 'continue';
  if (timedOut) {
    hostAction = 'continue';
  } else if (!pluginResult || typeof pluginResult !== 'object') {
    failures.push('performAction 返回值必须为对象 { result, errorMsg, status }');
    hostAction = isInterruptMode ? 'interrupt' : 'continue';
  } else {
    const hasContractKeys =
      Object.prototype.hasOwnProperty.call(pluginResult, 'result') &&
      Object.prototype.hasOwnProperty.call(pluginResult, 'errorMsg') &&
      Object.prototype.hasOwnProperty.call(pluginResult, 'status');
    if (!hasContractKeys) {
      failures.push(`返回值缺少标准契约键 { result, errorMsg, status }，实际键: ${Object.keys(pluginResult).join(', ')}`);
    }
    if ('returnMsg' in pluginResult && !('errorMsg' in pluginResult)) {
      failures.push('返回值使用了 returnMsg 而非标准字段 errorMsg');
    }
    if (pluginResult.status !== 'success') {
      hostAction = isInterruptMode ? 'interrupt' : 'continue';
    }
  }

  if (scenario === 'ok') {
    if (!pluginResult || pluginResult.status !== 'success') {
      failures.push(`ok 场景预期 status="success"，实际: ${pluginResult?.status}`);
    }
  } else if (scenario === 'block') {
    if (isInterruptMode && trace.requests.length > 0 && pluginResult?.status !== 'error') {
      failures.push(`block 场景（interruptType=${interruptType}）预期插件识别拦截并返回 status="error"，实际: ${pluginResult?.status}`);
    }
  } else if (scenario === 'down') {
    if (parsedPz?.failOpen !== false) {
      if (thrownError || pluginResult?.status !== 'success') {
        failures.push(`down 场景（failOpen!=false）预期故障放行返回 status="success"，实际: ${pluginResult?.status || thrownError?.message}`);
      }
    }
  } else if (scenario === 'timeout') {
    if (hostAction !== 'continue') {
      failures.push('timeout 场景违反 pluginTimeout.js 语义：超时绝不得阻断宿主业务');
    }
  }

  const workerInheritedEnvKeys = Object.keys(process.env).filter((k) => !k.startsWith('NODE_CHANNEL_'));
  return {
    scenario,
    ok: failures.length === 0,
    timedOut,
    hostAction,
    configuredTimeoutMs,
    latencyMs,
    memberCount: Object.keys(dfAppPlugin).length,
    workerEnvKeysCount: workerInheritedEnvKeys.length,
    result: pluginResult,
    failures,
    trace,
  };
}

// IPC entrypoint when spawned as isolated worker process
if (typeof process.send === 'function') {
  process.on('message', async (msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'live_http_response') {
      const pending = pendingIpcRequests.get(msg.reqId);
      if (pending) {
        pendingIpcRequests.delete(msg.reqId);
        pending.resolve(msg);
      }
      return;
    }
    if (msg.type === 'run_scenario') {
      try {
        const res = await executeScenarioInWorker(msg.payload);
        process.send({ type: 'scenario_result', ok: true, result: res }, () => {
          process.exit(0);
        });
      } catch (err) {
        process.send(
          {
            type: 'scenario_result',
            ok: false,
            error: `${err?.name ? `${err.name}: ` : ''}${err?.message || String(err)}`,
          },
          () => {
            process.exit(1);
          }
        );
      }
    }
  });
}
