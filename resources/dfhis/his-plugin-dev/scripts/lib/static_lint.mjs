import vm from 'node:vm';
import { detectDangerousMagicWrite, joinApiPath, stripScriptComments, validateMagicParameters } from './magic_client.mjs';

const STANDARD_DTO_CHAJIAN_KEYS = new Set([
  'chaJianId',
  'chaJianMc',
  'chaJianMs',
  'banBen',
  'chaJianDz',
  'chaJianPz',
  'chaJianLx',
  'neiZhiBz',
  'wenJianId',
  'wenJianId2',
  'qiYongBz',
  'yiLai',
  'faBuBb',
  'faBuSj',
  'shunXuHao',
  'duiZhaoQyBz',
  'duiZhaoId',
  'xiTongId',
  'maoDianId',
  'maoDianDm',
  'maoDianCjDzList',
  'chaJianSyFwList',
  'fuJiaWj',
  'fuJiaUrlList',
  'chuangJianRen',
  'chuangJianSj',
  'xiuGaiRen',
  'xiuGaiSj',
  'dtoState',
]);

const SECRET_LITERAL_PATTERNS = [
  { code: 'HARDCODED_BEARER', rx: /['"`]Bearer\s+[A-Za-z0-9._\-+/=]{16,}['"`]/i, msg: '检测到疑似硬编码 Bearer Token' },
  { code: 'HARDCODED_PASSWORD', rx: /\b(?:password|passwd|pwd|secret|apiKey|api_key)\s*[:=]\s*['"`][^'"`\s]{4,}['"`]/i, msg: '检测到疑似硬编码密码或密钥' },
  { code: 'PERSONAL_ABS_PATH', rx: /(?:\/Users\/[A-Za-z0-9._-]+\/|[A-Za-z]:\\Users\\[A-Za-z0-9._-]+\\)/, msg: '检测到个人主机绝对路径' },
];

/**
 * Validate `chaJianPzJson` strictly as a non-empty JSON Object string (Gate 1 Constraint 4).
 */
export function validateChaJianPzJson(chaJianPzJson) {
  const errors = [];
  const warnings = [];
  if (typeof chaJianPzJson !== 'string' || !chaJianPzJson.trim()) {
    errors.push({
      code: 'CHAJIAN_PZ_EMPTY',
      message: 'chaJianPzJson 必须为合法非空 JSON Object 字符串（如 {"timeout":"20000","interruptType":"0","failOpen":true}）。',
    });
    return { ok: false, parsed: null, errors, warnings };
  }

  let parsed;
  try {
    parsed = JSON.parse(chaJianPzJson);
  } catch (err) {
    errors.push({
      code: 'CHAJIAN_PZ_INVALID_JSON',
      message: `chaJianPzJson JSON 解析失败: ${err.message}`,
    });
    return { ok: false, parsed: null, errors, warnings };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
    errors.push({
      code: 'CHAJIAN_PZ_NOT_NONEMPTY_OBJECT',
      message: 'chaJianPzJson 必须是非空 JSON 对象（禁止空对象 {}、数组或基本类型）。',
    });
    return { ok: false, parsed: null, errors, warnings };
  }

  if (parsed.timeout === undefined || parsed.timeout === null || parsed.timeout === '') {
    warnings.push({
      code: 'CHAJIAN_PZ_MISSING_TIMEOUT',
      message: '建议在 chaJianPzJson 显式配置 timeout（毫秒，例如 "20000"）；缺省将回落宿主 60000ms。',
    });
  } else {
    const n = Number(parsed.timeout);
    if (!Number.isFinite(n) || n <= 0) {
      errors.push({
        code: 'CHAJIAN_PZ_INVALID_TIMEOUT',
        message: `chaJianPzJson.timeout 必须为正数毫秒值，当前值: ${JSON.stringify(parsed.timeout)}`,
      });
    }
  }

  if (parsed.interruptType === undefined || parsed.interruptType === null || parsed.interruptType === '') {
    warnings.push({
      code: 'CHAJIAN_PZ_MISSING_INTERRUPT_TYPE',
      message: '建议在 chaJianPzJson 显式配置 interruptType（"0"=报错阻断，"1"=报错放行）。',
    });
  } else if (![0, 1, '0', '1'].includes(parsed.interruptType)) {
    errors.push({
      code: 'CHAJIAN_PZ_INVALID_INTERRUPT_TYPE',
      message: `chaJianPzJson.interruptType 仅允许 0/"0" 或 1/"1"，当前值: ${JSON.stringify(parsed.interruptType)}`,
    });
  }

  if (parsed.failOpen === undefined) {
    warnings.push({
      code: 'CHAJIAN_PZ_MISSING_FAIL_OPEN',
      message: '建议显式声明 failOpen: true（第三方/网络异常时默认放行，避免阻断临床业务）。',
    });
  } else if (typeof parsed.failOpen !== 'boolean') {
    errors.push({
      code: 'CHAJIAN_PZ_INVALID_FAIL_OPEN',
      message: 'chaJianPzJson.failOpen 必须为布尔值（true/false）。',
    });
  }

  return { ok: errors.length === 0, parsed, errors, warnings };
}

/**
 * Extract frontend HTTP call intents (request / axios) for cross-end contract verification.
 */
export function extractFrontendHttpCalls(code, parsedConfig = null) {
  const cleaned = stripScriptComments(code || '');
  const calls = [];

  // Collect string variable bindings like `const apiPath = '/_mcp_selftest/echo'` or `const apiPath = bizCfg.apiPath || '/_mcp_selftest/echo'`
  const stringVars = {};
  if (parsedConfig && typeof parsedConfig === 'object') {
    for (const [k, v] of Object.entries(parsedConfig)) {
      if (typeof v === 'string') {
        stringVars[`cfg.${k}`] = v;
        stringVars[`config.${k}`] = v;
        stringVars[`bizCfg.${k}`] = v;
      }
    }
  }
  for (const m of cleaned.matchAll(/(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*([^;\n]+)/g)) {
    const varName = m[1];
    const rhs = m[2].trim();
    const directLit = rhs.match(/^['"`]([^'"`\n]+)['"`]$/);
    if (directLit) {
      stringVars[varName] = directLit[1];
      continue;
    }
    const fallbackMatch = rhs.match(/^([A-Za-z_$][A-Za-z0-9_$.]*)\s*\|\|\s*['"`]([^'"`\n]+)['"`]$/);
    if (fallbackMatch) {
      stringVars[varName] = stringVars[fallbackMatch[1]] || fallbackMatch[2];
    }
  }

  const resolveExpr = (expr) => {
    const t = String(expr || '').trim();
    const lit = t.match(/^['"`]([^'"`]+)['"`]$/);
    if (lit) return lit[1];
    if (stringVars[t]) return stringVars[t];
    // Handle `cfg.apiPath || '/foo/bar'`
    const fallbackLit = t.match(/\|\|\s*['"`]([^'"`]+)['"`]/);
    if (fallbackLit) {
      const lhs = t.split('||')[0].trim();
      return stringVars[lhs] || fallbackLit[1];
    }
    return null;
  };

  // Pattern 1: request({ url: ..., method: ..., data: { ... }, params: { ... } }) or axios({...})
  const objCallRx = /\b(request|axios)\s*\(\s*\{([\s\S]{0,1200}?)\}\s*\)/g;
  for (const m of cleaned.matchAll(objCallRx)) {
    const client = m[1];
    const body = m[2];
    const urlM = body.match(/\burl\s*:\s*([^,\n}]+)/);
    const methodM = body.match(/\bmethod\s*:\s*['"`]([A-Za-z]+)['"`]/);
    const url = urlM ? resolveExpr(urlM[1]) : null;
    const method = (methodM ? methodM[1] : 'POST').toUpperCase();
    const payloadKeys = extractPayloadObjectKeys(body, 'data').concat(extractPayloadObjectKeys(body, 'params'));
    calls.push({ client, url, method, payloadKeys: [...new Set(payloadKeys)] });
  }

  // Pattern 2: request.post(url, { ... }) / axios.get(url, { params: { ... } })
  const methodCallRx = /\b(request|axios)\.(get|post|put|delete)\s*\(\s*([^,\n)]+)(?:\s*,\s*(\{[\s\S]{0,800}?\}))?/gi;
  for (const m of cleaned.matchAll(methodCallRx)) {
    const client = m[1];
    const method = m[2].toUpperCase();
    const url = resolveExpr(m[3]);
    const arg2 = m[4] || '';
    const keys = method === 'GET' ? extractPayloadObjectKeys(arg2, 'params') : extractTopLevelObjectKeys(arg2);
    calls.push({ client, url, method, payloadKeys: [...new Set(keys)] });
  }

  return calls;
}

function extractTopLevelObjectKeys(objLiteral) {
  if (!objLiteral) return [];
  const inner = objLiteral.trim().replace(/^\{/, '').replace(/\}$/, '');
  const keys = [];
  for (const m of inner.matchAll(/(?:^|[,{]\s*)(?:['"`]([A-Za-z_$][A-Za-z0-9_$]*)['"`]|([A-Za-z_$][A-Za-z0-9_$]*))\s*(?::|,|$)/g)) {
    const k = m[1] || m[2];
    if (k && !['params', 'headers', 'timeout', 'method', 'url', 'data'].includes(k)) {
      keys.push(k);
    }
  }
  return keys;
}

function extractPayloadObjectKeys(body, propName) {
  const rx = new RegExp(`\\b${propName}\\s*:\\s*\\{([\\s\\S]{0,600}?)\\}`);
  const m = body.match(rx);
  if (!m) return [];
  const keys = [];
  for (const km of m[1].matchAll(/(?:^\s*|,\s*)(?:['"`]([A-Za-z_$][A-Za-z0-9_$]*)['"`]|([A-Za-z_$][A-Za-z0-9_$]*))\s*(?::|,|$)/g)) {
    const k = km[1] || km[2];
    if (k) keys.push(k);
  }
  return keys;
}

function normalizeMagicApiPath(rawUrl) {
  if (!rawUrl) return '';
  let p = String(rawUrl).trim();
  p = p.replace(/^https?:\/\/[^/]+/i, '');
  p = p.split('?')[0];
  p = p.replace(/^\/api\/(?:df-oapi|jd-api)/i, '');
  p = p.replace(/^\/(?:df-oapi|jd-api)/i, '');
  return joinApiPath(p);
}

/**
 * Full zero-side-effect static lint gate:
 * 1) Frontend JS 7 checks
 * 2) MagicScript & parameters checks
 * 3) Cross-end contract verification
 */
export function runStaticLint({ code, chaJianPzJson, magicScript, magicResourceMeta } = {}) {
  const errors = [];
  const warnings = [];
  const checks = [];

  const record = (name, ok, detail = '') => {
    checks.push({ name, ok, detail });
  };

  // --- Part 1: Frontend JS Checks ---
  let parsedPz = null;
  if (typeof code === 'string' && code.trim().length > 0) {
    const cleaned = stripScriptComments(code);

    // Check 1: JS Syntax via node:vm Script compilation
    let syntaxOk = true;
    try {
      new vm.Script(code, { filename: 'main.js' });
      record('frontend_js_syntax', true, 'JS 语法编译通过');
    } catch (err) {
      syntaxOk = false;
      errors.push({ code: 'FRONTEND_SYNTAX_ERROR', message: `前端 JS 语法错误: ${err.message}` });
      record('frontend_js_syntax', false, err.message);
    }

    // Check 2: No ESM import/export
    const hasEsm = /(?:^|\n)\s*(?:import\s+(?:[\w*{}\s,]+\s+from\s+)?['"][^'"]+['"]|export\s+(?:default|async|function|const|let|var|class|\{))/.test(cleaned);
    if (hasEsm) {
      errors.push({
        code: 'FRONTEND_FORBIDDEN_ESM',
        message: '前端插件禁止使用 ESM（import/export），HIS 运行时以普通 <script> 加载 iframe 脚本。',
      });
    }
    record('frontend_no_esm', !hasEsm, hasEsm ? '检测到 ESM import/export' : '无 ESM 语法');

    // Check 3: No trailing double-run IIFE / DfApp.plugin.performAction(...)
    const hasDoubleRunIife =
      /DfApp\.plugin\.performAction\s*\(\s*performAction\s*\(/.test(cleaned) ||
      /\(\s*(?:async\s+)?function\s*\(\s*\)\s*\{[\s\S]{0,400}?performAction\s*\([\s\S]{0,200}?\}\s*\)\s*\(\s*\)/.test(cleaned) ||
      /\(\s*(?:async\s+)?\(\s*\)\s*=>\s*\{[\s\S]{0,400}?performAction\s*\([\s\S]{0,200}?\}\s*\)\s*\(\s*\)/.test(cleaned);
    if (hasDoubleRunIife) {
      errors.push({
        code: 'FRONTEND_DOUBLE_RUN_IIFE',
        message: '检测到源码自带末尾自执行 IIFE 或 DfApp.plugin.performAction(performAction(...))，与宿主 conCatjs 叠加会导致插件双跑！请移除末尾自执行胶水。',
      });
    }
    record('frontend_no_double_run_iife', !hasDoubleRunIife, hasDoubleRunIife ? '存在双跑 IIFE' : '无双跑 IIFE');

    // Check 4: Forbidden `returnMsg` typo in return object
    const hasReturnMsgTypo = /return\s*\{[\s\S]{0,300}?\breturnMsg\s*:/.test(cleaned);
    if (hasReturnMsgTypo) {
      errors.push({
        code: 'FRONTEND_RETURN_MSG_TYPO',
        message: '插件返回契约字段为 errorMsg（{ result, errorMsg, status }），禁止拼错为 returnMsg。',
      });
    }
    record('frontend_return_contract_keys', !hasReturnMsgTypo, hasReturnMsgTypo ? '检测到 returnMsg 拼写错误' : '返回键无 returnMsg 拼错');

    // Check 5: Warn/flag direct `conFig.xxx` read without JSON.parse(chaJianPz)
    const cfgAliasMatch = cleaned.match(/(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*DfApp\.plugin\.pluginConfig\b/);
    const cfgVar = cfgAliasMatch ? cfgAliasMatch[1] : 'conFig';
    const directPropMatches = [];
    const propRx = new RegExp(`\\b${cfgVar}\\s*(?:\\?\\.)?\\.\\s*([A-Za-z_$][A-Za-z0-9_$]*)`, 'g');
    for (const pm of cleaned.matchAll(propRx)) {
      const prop = pm[1];
      if (!STANDARD_DTO_CHAJIAN_KEYS.has(prop)) {
        directPropMatches.push(prop);
      }
    }
    const parsesChaJianPz = /JSON\.parse\s*\([\s\S]{0,120}?chaJianPz/.test(cleaned);
    if (directPropMatches.length > 0 && !parsesChaJianPz) {
      warnings.push({
        code: 'FRONTEND_DIRECT_CONFIG_READ_TRAP',
        message: `检测到直接读取 ${cfgVar}.${[...new Set(directPropMatches)].join('/')} 且未解析 chaJianPz：生产运行时 DfApp.plugin.pluginConfig 是完整 DTO_GY_ChaJian，自定义配置位于 JSON 字符串 pluginConfig.chaJianPz 中，直接读取会得到 undefined！`,
      });
    }
    record(
      'frontend_plugin_config_parse',
      directPropMatches.length === 0 || parsesChaJianPz,
      directPropMatches.length > 0 && !parsesChaJianPz
        ? `直读未解析属性: ${[...new Set(directPropMatches)].join(', ')}`
        : '配置读取安全'
    );

    // Check 6: `chaJianPzJson` non-empty valid JSON Object (Gate 1 Constraint 4)
    if (chaJianPzJson !== undefined) {
      const pzRes = validateChaJianPzJson(chaJianPzJson);
      parsedPz = pzRes.parsed;
      errors.push(...pzRes.errors);
      warnings.push(...pzRes.warnings);
      record('frontend_chajian_pz_json', pzRes.ok, pzRes.ok ? 'chaJianPzJson 合法非空 JSON 对象' : pzRes.errors.map((e) => e.message).join('; '));
    } else {
      warnings.push({
        code: 'CHAJIAN_PZ_NOT_PROVIDED',
        message: '未传入 chaJianPzJson，发布前必须校验非空 JSON Object 配置字符串。',
      });
      record('frontend_chajian_pz_json', true, '未提供（已告警）');
    }

    // Check 7: performAction entry + `{ result, errorMsg, status }` return contract + typeof guards
    const hasPerformAction =
      /\b(?:async\s+)?function\s+performAction\s*\(/.test(cleaned) ||
      /\b(?:const|let|var)\s+performAction\s*=\s*(?:async\s*)?(?:\(|[A-Za-z_$])/.test(cleaned);
    if (!hasPerformAction) {
      errors.push({
        code: 'FRONTEND_MISSING_PERFORM_ACTION',
        message: '缺少顶层入口函数 async function performAction(inputParams)。',
      });
    }
    const hasStatusReturn = /return\s*\{[\s\S]{0,4000}?\bstatus\s*:/.test(cleaned);
    const hasResultReturn = /return\s*\{[\s\S]{0,4000}?\bresult\s*:/.test(cleaned);
    const hasErrorMsgReturn = /return\s*\{[\s\S]{0,4000}?\berrorMsg\s*:/.test(cleaned);
    if (hasPerformAction && (!hasStatusReturn || !hasResultReturn || !hasErrorMsgReturn)) {
      errors.push({
        code: 'FRONTEND_INCOMPLETE_RETURN_CONTRACT',
        message: 'performAction 返回对象必须完整包含 { result, errorMsg, status } 三个契约字段。',
      });
    }
    record(
      'frontend_perform_action_contract',
      hasPerformAction && hasStatusReturn && hasResultReturn && hasErrorMsgReturn,
      hasPerformAction ? '入口与返回契约检查完成' : '缺少 performAction'
    );

    // Check openDialog uppercase innerTEXT pitfall
    if (/\bopenDialog\s*\(\s*\{[\s\S]{0,300}?\binnerText\s*:/.test(cleaned)) {
      warnings.push({
        code: 'FRONTEND_OPENDIALOG_INNERTEXT_CASE',
        message: 'openDialog 契约字段为大写 innerTEXT（非 innerText），请核对。',
      });
    }

    // Check secrets / personal paths in frontend code
    for (const sp of SECRET_LITERAL_PATTERNS) {
      if (sp.rx.test(code)) {
        errors.push({ code: sp.code, message: `前端源码安全拦截: ${sp.msg}` });
      }
    }

    // Check typeof defensive guard on DfApp.plugin methods (advisory)
    if (syntaxOk && /\bDfApp\.plugin\b/.test(cleaned) && !/\btypeof\b/.test(cleaned)) {
      warnings.push({
        code: 'FRONTEND_NO_TYPEOF_GUARD',
        message: '建议对 DfApp.plugin 内置方法（request/message/openDialog/logInfo 等）使用 typeof 探测并降级，避免低版本宿主崩溃。',
      });
    }
  } else if (chaJianPzJson !== undefined) {
    const pzRes = validateChaJianPzJson(chaJianPzJson);
    parsedPz = pzRes.parsed;
    errors.push(...pzRes.errors);
    warnings.push(...pzRes.warnings);
    record('frontend_chajian_pz_json', pzRes.ok, pzRes.ok ? 'chaJianPzJson 合法非空 JSON 对象' : pzRes.errors.map((e) => e.message).join('; '));
  }

  // --- Part 2: MagicScript & Metadata Checks ---
  if (typeof magicScript === 'string' && magicScript.trim().length > 0) {
    const meta = magicResourceMeta || {};
    const paramRes = validateMagicParameters(magicScript, meta.parameters);
    errors.push(...paramRes.errors);
    warnings.push(...paramRes.warnings);
    record('magic_parameters_consistency', paramRes.ok, paramRes.ok ? `已声明参数: ${paramRes.declaredNames.join(', ')}` : paramRes.errors.map((e) => e.message).join('; '));

    const dangerRes = detectDangerousMagicWrite({
      script: magicScript,
      apiPath: joinApiPath(meta.groupPath || '', meta.path || ''),
      name: meta.name || '',
    });
    if (dangerRes.blocked) {
      errors.push(...dangerRes.hits);
    }
    record('magic_no_dangerous_write', !dangerRes.blocked, dangerRes.blocked ? dangerRes.hits.map((h) => h.message).join('; ') : '无高危生产写语句');

    // Bracket balance check
    const cleanedMagic = stripScriptComments(magicScript);
    const balanceOk = checkBalancedBraces(cleanedMagic);
    if (!balanceOk) {
      errors.push({ code: 'MAGIC_UNBALANCED_BRACES', message: 'MagicScript 括号/大括号不匹配，请检查语法完整性。' });
    }
    record('magic_syntax_balance', balanceOk, balanceOk ? '括号匹配正常' : '括号不匹配');

    for (const sp of SECRET_LITERAL_PATTERNS) {
      if (sp.rx.test(magicScript)) {
        errors.push({ code: `MAGIC_${sp.code}`, message: `MagicScript 安全拦截: ${sp.msg}` });
      }
    }
    if (/\bdf\.getToken\b[\s\S]{0,60}(?:log|print|console)/i.test(cleanedMagic)) {
      errors.push({ code: 'MAGIC_LOG_TOKEN_FORBIDDEN', message: '禁止打印 df.getToken 返回值。' });
    }
  }

  // --- Part 3: Cross-End Contract Verification (Frontend <-> MagicAPI) ---
  if (typeof code === 'string' && code.trim() && magicResourceMeta && typeof magicResourceMeta === 'object') {
    const calls = extractFrontendHttpCalls(code, parsedPz);
    const expectedPath = joinApiPath(magicResourceMeta.groupPath || '', magicResourceMeta.path || '');
    const expectedMethod = String(magicResourceMeta.method || 'POST').toUpperCase();
    const expectedParams = (Array.isArray(magicResourceMeta.parameters) ? magicResourceMeta.parameters : [])
      .map((p) => p?.name)
      .filter(Boolean);

    if (calls.length === 0) {
      errors.push({
        code: 'CROSS_END_NO_FRONTEND_HTTP_CALL',
        message: `双端契约核验失败：提供了 MagicAPI 元数据 (${expectedMethod} ${expectedPath})，但前端源码中未发现对应的 request/axios 调用。`,
      });
      record('cross_end_contract', false, '前端未调用后端接口');
    } else {
      const normalizedCalls = calls.map((c) => ({ ...c, normPath: normalizeMagicApiPath(c.url) }));
      const matched = normalizedCalls.find((c) => c.normPath && c.normPath === expectedPath);
      if (!matched) {
        errors.push({
          code: 'CROSS_END_PATH_MISMATCH',
          message: `双端路径不匹配：前端调用 [${normalizedCalls.map((c) => c.normPath || c.url || '<dynamic>').join(', ')}]，后端 MagicAPI 路径为 ${expectedPath}。`,
        });
        record('cross_end_contract', false, '前后端路径不一致');
      } else {
        let crossOk = true;
        if (matched.method !== expectedMethod) {
          crossOk = false;
          errors.push({
            code: 'CROSS_END_METHOD_MISMATCH',
            message: `双端 HTTP 方法不匹配：前端为 ${matched.method}，后端 MagicAPI 为 ${expectedMethod} (${expectedPath})。`,
          });
        }
        // Check required parameters alignment when frontend sends an object literal
        if (matched.payloadKeys.length > 0 && expectedParams.length > 0) {
          const requiredBackendParams = (magicResourceMeta.parameters || [])
            .filter((p) => p && p.name && p.required !== false)
            .map((p) => p.name);
          const missingReq = requiredBackendParams.filter((k) => !matched.payloadKeys.includes(k));
          if (missingReq.length > 0) {
            crossOk = false;
            errors.push({
              code: 'CROSS_END_MISSING_REQUIRED_PARAMS',
              message: `双端入参缺失：后端必填参数 [${missingReq.join(', ')}] 未出现在前端调用入参 [${matched.payloadKeys.join(', ')}] 中。`,
            });
          }
        }
        // Check frontend `request` expects `returnCode === 1` / `returnData` envelope
        if (matched.client === 'request' && typeof magicScript === 'string' && !/\breturnCode\b/.test(magicScript)) {
          warnings.push({
            code: 'CROSS_END_ENVELOPE_WARNING',
            message: '前端使用 DfApp.plugin.request（thirdPartyService 自动按 returnCode===1 解包 returnData），但 MagicScript 中未见 returnCode 字段，请确认运行态是否由外层统一封装或改用 axios/noFormat:true。',
          });
        }
        record('cross_end_contract', crossOk, crossOk ? `${expectedMethod} ${expectedPath} 双端对齐` : '存在方法或入参不对齐');
      }
    }
  }

  return {
    ok: errors.length === 0,
    errorCount: errors.length,
    warningCount: warnings.length,
    errors,
    warnings,
    checks,
  };
}

function checkBalancedBraces(src) {
  const stack = [];
  const pairs = { '(': ')', '[': ']', '{': '}' };
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  let escaped = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && (inSingle || inDouble || inBacktick)) {
      escaped = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inBacktick) {
      if (ch === '`') inBacktick = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inBacktick = true; continue; }
    if (pairs[ch]) {
      stack.push(pairs[ch]);
    } else if (ch === ')' || ch === ']' || ch === '}') {
      if (stack.pop() !== ch) return false;
    }
  }
  return stack.length === 0 && !inSingle && !inDouble && !inBacktick;
}
