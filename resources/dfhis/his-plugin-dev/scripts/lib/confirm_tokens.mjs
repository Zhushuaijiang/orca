import crypto from 'node:crypto';
import { canonicalJson, sha256Hex } from './env_config.mjs';

const DEFAULT_CONFIRM_TTL_MS = 5 * 60 * 1000; // 5 minutes
const DEFAULT_VERIFY_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_STORED_ENTRIES = 512;

export class SecurityTokenStore {
  constructor(options = {}) {
    // Process-local unforgeable HMAC secret (never persisted or serialized)
    this._hmacSecret = crypto.randomBytes(32);
    this._confirmTokens = new Map();
    this._verifications = new Map();
    this._nowFn = options.nowFn || (() => Date.now());
  }

  _prune(map) {
    const now = this._nowFn();
    for (const [k, v] of map.entries()) {
      if (v.expiresAt <= now || v.used) {
        map.delete(k);
      }
    }
    while (map.size > MAX_STORED_ENTRIES) {
      const oldestKey = map.keys().next().value;
      map.delete(oldestKey);
    }
  }

  _hmac(message) {
    return crypto.createHmac('sha256', this._hmacSecret).update(message, 'utf8').digest('hex');
  }

  _safeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) {
      return false;
    }
    try {
      return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
    } catch {
      return false;
    }
  }

  /**
   * Issue a one-time short-lived confirmToken bound to tool name + full canonicalized arguments hash.
   */
  issueConfirmToken({ tool, payload, ttlMs = DEFAULT_CONFIRM_TTL_MS }) {
    this._prune(this._confirmTokens);
    const now = this._nowFn();
    const expiresAt = now + ttlMs;
    const nonce = crypto.randomBytes(12).toString('hex');
    const payloadHash = sha256Hex(canonicalJson(payload));
    const sig = this._hmac(`confirm|v1|${tool}|${payloadHash}|${nonce}|${expiresAt}`);
    const confirmToken = `ct1.${nonce}.${expiresAt}.${sig}`;

    this._confirmTokens.set(confirmToken, {
      tool,
      payloadHash,
      nonce,
      issuedAt: now,
      expiresAt,
      used: false,
    });

    return {
      confirmToken,
      payloadHash,
      expiresAt: new Date(expiresAt).toISOString(),
      ttlSeconds: Math.round(ttlMs / 1000),
    };
  }

  /**
   * Consume a one-time confirmToken, verifying signature, expiry, single-use, tool name, and exact payload hash.
   */
  consumeConfirmToken({ confirmToken, tool, payload }) {
    if (!confirmToken || typeof confirmToken !== 'string') {
      throw Object.assign(new Error('缺少 confirmToken，必须先执行阶段一 dry-run 计划获取确认令牌。'), {
        code: 'CONFIRM_TOKEN_MISSING',
      });
    }
    const entry = this._confirmTokens.get(confirmToken);
    if (!entry) {
      throw Object.assign(new Error('无效或非本进程签发的 confirmToken（严禁伪造或跨进程复用）。'), {
        code: 'CONFIRM_TOKEN_INVALID',
      });
    }
    if (entry.used) {
      throw Object.assign(new Error('confirmToken 已被消费（一次性令牌禁止重放），请重新执行 dry-run 获取新令牌。'), {
        code: 'CONFIRM_TOKEN_REPLAYED',
      });
    }
    const now = this._nowFn();
    if (now > entry.expiresAt) {
      this._confirmTokens.delete(confirmToken);
      throw Object.assign(new Error('confirmToken 已过期，请重新执行 dry-run 获取新令牌。'), {
        code: 'CONFIRM_TOKEN_EXPIRED',
      });
    }
    if (entry.tool !== tool) {
      throw Object.assign(new Error(`confirmToken 工具不匹配：预期 ${entry.tool}，实际 ${tool}。`), {
        code: 'CONFIRM_TOKEN_TOOL_MISMATCH',
      });
    }
    const actualPayloadHash = sha256Hex(canonicalJson(payload));
    const expectedSig = this._hmac(`confirm|v1|${tool}|${actualPayloadHash}|${entry.nonce}|${entry.expiresAt}`);
    const parts = confirmToken.split('.');
    if (parts.length !== 4 || !this._safeEqualHex(parts[3], expectedSig) || !this._safeEqualHex(entry.payloadHash, actualPayloadHash)) {
      throw Object.assign(new Error('confirmToken 绑定的参数哈希与当前请求不一致（检测到写前参数漂移，已拒绝执行）。'), {
        code: 'CONFIRM_TOKEN_PAYLOAD_MISMATCH',
      });
    }
    // Single-use atomic burn
    entry.used = true;
    this._confirmTokens.delete(confirmToken);
    return { verified: true, payloadHash: actualPayloadHash };
  }

  /**
   * Normalize chaJianPzJson to canonical string for stable binding.
   */
  static normalizeChaJianPzJson(chaJianPzJson) {
    if (typeof chaJianPzJson !== 'string' || !chaJianPzJson.trim()) {
      throw Object.assign(new Error('chaJianPzJson 必须为合法非空 JSON Object 字符串。'), {
        code: 'INVALID_CHAJIAN_PZ',
      });
    }
    let parsed;
    try {
      parsed = JSON.parse(chaJianPzJson);
    } catch (err) {
      throw Object.assign(new Error(`chaJianPzJson JSON 解析失败: ${err.message}`), {
        code: 'INVALID_CHAJIAN_PZ',
      });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
      throw Object.assign(new Error('chaJianPzJson 必须为非空 JSON Object（至少包含 timeout/interruptType 等配置项）。'), {
        code: 'INVALID_CHAJIAN_PZ',
      });
    }
    return canonicalJson(parsed);
  }

  /**
   * Issue an unforgeable HMAC-SHA256 verification_hash after static_lint + simulate pass.
   */
  issueVerificationHash({ code, chaJianPzJson, passedScenarios, mode = 'mock', ttlMs = DEFAULT_VERIFY_TTL_MS }) {
    this._prune(this._verifications);
    const now = this._nowFn();
    const expiresAt = now + ttlMs;
    const codeSha256 = sha256Hex(String(code || ''));
    const normalizedPz = SecurityTokenStore.normalizeChaJianPzJson(chaJianPzJson);
    const pzSha256 = sha256Hex(normalizedPz);
    const sortedScenarios = [...new Set((passedScenarios || []).map(String))].sort();
    const nonce = crypto.randomBytes(8).toString('hex');
    const body = `vh1|${codeSha256}|${pzSha256}|${sortedScenarios.join(',')}|${mode}|${now}|${expiresAt}|${nonce}`;
    const mac = this._hmac(body);
    const verificationHash = `vh1.${nonce}.${expiresAt}.${mac}`;

    this._verifications.set(verificationHash, {
      codeSha256,
      pzSha256,
      passedScenarios: sortedScenarios,
      mode,
      issuedAt: now,
      expiresAt,
      nonce,
      used: false,
    });

    return {
      verification_hash: verificationHash,
      codeSha256,
      chaJianPzSha256: pzSha256,
      passedScenarios: sortedScenarios,
      mode,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
    };
  }

  /**
   * Verify HMAC-SHA256 verification_hash against current code + chaJianPzJson + TTL + passed scenarios.
   */
  verifyVerificationHash({ verificationHash, code, chaJianPzJson, requiredScenarios = ['ok', 'down', 'timeout'] }) {
    if (!verificationHash || typeof verificationHash !== 'string') {
      throw Object.assign(new Error('缺少 verification_hash：必须先通过 his_plugin_simulate 全绿门禁签发验证哈希。'), {
        code: 'VERIFICATION_HASH_MISSING',
      });
    }
    const entry = this._verifications.get(verificationHash);
    if (!entry) {
      throw Object.assign(new Error('无效的 verification_hash：非本进程沙箱签发（拒绝伪造哈希）。'), {
        code: 'VERIFICATION_HASH_INVALID',
      });
    }
    const now = this._nowFn();
    if (now > entry.expiresAt) {
      this._verifications.delete(verificationHash);
      throw Object.assign(new Error('verification_hash 已过期，请重新执行 his_plugin_simulate 签发。'), {
        code: 'VERIFICATION_HASH_EXPIRED',
      });
    }
    const codeSha256 = sha256Hex(String(code || ''));
    const normalizedPz = SecurityTokenStore.normalizeChaJianPzJson(chaJianPzJson);
    const pzSha256 = sha256Hex(normalizedPz);
    if (!this._safeEqualHex(entry.codeSha256, codeSha256)) {
      throw Object.assign(new Error('verification_hash 与当前插件源码 SHA-256 不匹配：改过代码后必须重跑沙箱。'), {
        code: 'VERIFICATION_HASH_CODE_MISMATCH',
      });
    }
    if (!this._safeEqualHex(entry.pzSha256, pzSha256)) {
      throw Object.assign(new Error('verification_hash 与当前 chaJianPzJson 哈希不匹配：改过插件配置后必须重跑沙箱。'), {
        code: 'VERIFICATION_HASH_CONFIG_MISMATCH',
      });
    }
    const expectedBody = `vh1|${codeSha256}|${pzSha256}|${entry.passedScenarios.join(',')}|${entry.mode}|${entry.issuedAt}|${entry.expiresAt}|${entry.nonce}`;
    const expectedMac = this._hmac(expectedBody);
    const parts = verificationHash.split('.');
    if (parts.length !== 4 || !this._safeEqualHex(parts[3], expectedMac)) {
      throw Object.assign(new Error('verification_hash HMAC 校验失败（签名不合法）。'), {
        code: 'VERIFICATION_HASH_TAMPERED',
      });
    }
    const missing = (requiredScenarios || []).filter((s) => !entry.passedScenarios.includes(s));
    if (missing.length > 0) {
      throw Object.assign(new Error(`verification_hash 缺少必过场景: ${missing.join(', ')}`), {
        code: 'VERIFICATION_HASH_SCENARIOS_INCOMPLETE',
      });
    }
    return {
      verified: true,
      codeSha256,
      chaJianPzSha256: pzSha256,
      passedScenarios: entry.passedScenarios,
      mode: entry.mode,
    };
  }
}

export const defaultTokenStore = new SecurityTokenStore();
