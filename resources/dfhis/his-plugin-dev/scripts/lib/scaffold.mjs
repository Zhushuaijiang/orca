import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { joinApiPath } from './magic_client.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REFERENCES_DIR = path.resolve(__dirname, '..', '..', 'references');

export const DFAPP_PLUGIN_44_MEMBERS = [
  // 3 base members (loadScript.vue:73-80)
  { name: 'inputParams', category: 'base', signature: 'string (JSON)', note: '宿主经 safeStringify 序列化的锚点入参字符串；顶层 performAction(inputParams) 接收的是已解析对象。' },
  { name: 'performAction', category: 'base', signature: '(promiseOrResult) => void', note: '宿主内部回调桥（仅由 conCatjs 尾段调用；源码严禁重复调用）。' },
  { name: 'destroy', category: 'base', signature: '() => void', note: '宿主内部清理函数。' },
  // 1 config object (loadScript.vue:1132 & ThirdPartyAnchor/index.vue:501)
  { name: 'pluginConfig', category: 'config', signature: 'DTO_GY_ChaJian ({ chaJianPz: string, ... })', note: '【高频坑】传入的是完整 DTO_GY_ChaJian，自定义 JSON 在 pluginConfig.chaJianPz 字符串里，必须 JSON.parse(pluginConfig.chaJianPz)。' },
  // 40 extensions (loadScript.vue:279-318)
  { name: 'lodash', category: 'utility', signature: 'object', note: 'lodash 工具库。' },
  { name: 'axios', category: 'network', signature: '(config) => Promise<AxiosResponse>', note: '原生 axios 实例，返回 { status, data, headers }，无 returnCode 自动解包。' },
  { name: 'request', category: 'network', signature: '(config) => Promise<any>', note: 'thirdPartyService 实例：baseURL="/api/df-oapi"，自动注入 HIS 头并按 returnCode===1 解包 returnData（传 noFormat:true 返回原始响应）。' },
  { name: 'logInfo', category: 'logging', signature: '{ log, info, warn, error, debug, time, timeEnd }', note: '日志工具（壳内走 Launcher WriteLog，浏览器走 console）。' },
  { name: 'message', category: 'ui', signature: '({ message, type, duration?, showClose? }) => void', note: '宿主轻提示（type: success/warning/info/error）。' },
  { name: 'pluginUtils', category: 'utility', signature: '{ getUuid(), filterFormatDate(date, format) }', note: 'UUID 与日期格式化工具。' },
  { name: 'getUserInfo', category: 'context', signature: '() => object', note: '读取 sessionStorage.userInfo（含 yongHuId/zhiGongXm 等）。' },
  { name: 'openDialog', category: 'ui', signature: '({ title, innerTEXT, ... }) => Promise<any>', note: '打开宿主弹窗；正文 HTML/文本字段为大写 innerTEXT。' },
  { name: 'dialogResolve', category: 'ui', signature: '(val) => void', note: '关闭弹窗并 resolve 结果。' },
  { name: 'dialogReject', category: 'ui', signature: '(err) => void', note: '关闭弹窗并 reject。' },
  { name: 'openRecogDialog', category: 'ui', signature: '(config) => Promise<any>', note: '打开检验检查互认旧版弹窗。' },
  { name: 'openUniversalLabRecognitionDialog', category: 'ui', signature: '(config) => Promise<any>', note: '打开通用检验检查互认弹窗。' },
  { name: 'openAiChatDialog', category: 'ai', signature: '(config) => Promise<void>', note: '打开 AI 对话弹窗（需 dialogBind.showDialog=true）。' },
  { name: 'executeAiWorkflow', category: 'ai', signature: '(config) => Promise<any>', note: '静默执行 AI 工作流（需 dialogBind.showDialog=true）。' },
  { name: 'callShellFunction', category: 'shell', signature: '({ msgDllName, msgDllClassName, msgFunctionName, msgParams }) => Promise<any>', note: '调用客户端壳 DLL 方法（仅专用客户端可用，浏览器环境 reject，须 typeof + catch 降级）。' },
  { name: 'getCanShuList', category: 'his_data', signature: '(canShuIdList: string[]) => Promise<Map>', note: '按当前应用号批量读取系统参数返回 Map。' },
  { name: 'getDongTaiCxList', category: 'his_data', signature: '(list) => Promise<any>', note: '执行动态查询服务列表。' },
  { name: 'addTab', category: 'navigation', signature: '(route) => void', note: '通过 globalEvent("createTab") 在门户新开页签。' },
  { name: 'getYingYongInfo', category: 'context', signature: '() => object', note: '返回 currentYingYongXx（yuanQuId/yingYongId/xiTongId）。' },
  { name: 'getLocalComputerInfo', category: 'shell', signature: '() => object', note: '读取壳注入的本机信息（浏览器为空对象）。' },
  { name: 'jsonToXml', category: 'transform', signature: '(jsonObj, rootName?) => string', note: 'JSON 对象转 XML 字符串。' },
  { name: 'xmlToJson', category: 'transform', signature: '(xml) => object', note: 'XML 字符串转 JSON 对象。' },
  { name: 'md5Encryption', category: 'crypto', signature: '(data: string) => string', note: '计算字符串 MD5。' },
  { name: 'AESCode', category: 'crypto', signature: '(data, type="encode"|"decode", params?) => Promise<any>', note: '调用 jd-api 加解密接口做 AES 编解码。' },
  { name: 'getZhiGongDa', category: 'context', signature: '() => object', note: '读取 Vuex 职工档案 zhiGongDA。' },
  { name: 'getJiChuZdOptions', category: 'his_data', signature: '(daiMaLbs: string[]) => Promise<object>', note: '按代码类别数组查询基础字典项。' },
  { name: 'TripledesCode', category: 'crypto', signature: '(data, key?, iv?, mode?, pad?, format?) => string', note: '3DES 加密输出 Base64。' },
  { name: 'parseXMLExamAndLab', category: 'transform', signature: '(xmlString) => { exammaster, exam_subitem, labmaster, lab_subitem }', note: '解析检查/检验标准 XML。' },
  { name: 'openNewUrl', category: 'navigation', signature: '(urlString) => void', note: '在壳新进程或浏览器新窗口打开 URL。' },
  { name: 'globalEvent', category: 'navigation', signature: '(name, config) => void', note: '触发主应用全局事件总线。' },
  { name: 'openCustomFormDialog', category: 'ui', signature: '(config) => Promise<any>', note: '打开自定义表单弹窗。' },
  { name: 'print', category: 'ui', signature: '(data, type="print"|"daYinDz"|"PDFBase64") => Promise<any>', note: '调用宿主统一打印通道。' },
  { name: 'getCurrentKeShi', category: 'context', signature: '() => object', note: '获取当前登录科室对象。' },
  { name: 'getActiveCaiDan', category: 'context', signature: '() => object', note: '获取当前激活菜单对象。' },
  { name: 'getConfig', category: 'context', signature: '(key) => any', note: '读取主应用 Vuex config 键。' },
  { name: 'CryptoJS', category: 'crypto', signature: 'object', note: 'crypto-js 库（MD5/SHA256/AES/TripleDES/enc/mode/pad）。' },
  { name: 'JSEncrypt', category: 'crypto', signature: 'class JSEncrypt', note: 'RSA 加密构造器。' },
  { name: 'computeFileMD5', category: 'crypto', signature: '(blob, onProgress?) => Promise<string>', note: '流式计算文件/Blob 的 MD5。' },
  { name: 'confirmMessage', category: 'ui', signature: '(message, title?, config?) => Promise<any>', note: '弹出宿主确认框（用户点取消时 reject）。' },
  { name: 'html2pdfByWjId', category: 'his_data', signature: '(wenJianId) => Promise<any>', note: '按文件 ID 调用 df-office 转换 PDF。' },
];

export function loadAnchorFixtures() {
  const fixturePath = path.join(REFERENCES_DIR, 'anchor-fixtures.json');
  try {
    return JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
  } catch {
    return {
      default: {
        maoDianDm: '2',
        xiTongId: '04',
        recordSet: {
          bingRenXx: {
            bingRenId: 'SIM_PAT_001',
            jiuZhenId: 'SIM_VIS_001',
            brxm: '测试患者甲',
            xb: '男',
            nianLing: '35',
          },
          zhenDuanList: [{ zdmc: '上呼吸道感染', icdBm: 'J06.900' }],
          mzChuFangList: [{ chuFangId: 'SIM_CF_001', dtoMzYiZhuKlList: [{ ypmc: '模拟药品A' }] }],
        },
      },
    };
  }
}

export function getPluginContract({ pluginType = 'frontend_js', maoDianDm = '' } = {}) {
  const fixtures = loadAnchorFixtures();
  const matchedFixture =
    (maoDianDm && fixtures.byAnchorCode && fixtures.byAnchorCode[String(maoDianDm)]) ||
    fixtures.menzhen ||
    fixtures.default;

  if (pluginType === 'magic_script') {
    return {
      pluginType: 'magic_script',
      protocol: {
        manageRoot: 'http://<host>:9059/magic/web',
        login: 'POST /login (application/x-www-form-urlencoded: username, password) -> header Magic-Token',
        resourceTree: 'POST /resource',
        getResource: 'GET /resource/file/{id}',
        saveFolder: 'POST /resource/folder/save (JSON)',
        saveApi: 'POST /resource/file/api/save?auto=0 (text/plain;charset=UTF-8, UTF-8 -> Base64 -> ROT13)',
        fakeSuccessWarning:
          '部分旧版 jd-api/MagicAPI 登录返回 code=1 但响应头无 Magic-Token，调用保存也可能返回 code=1 却未落库；必须执行写后整资源 + 规范化换行回读比对，仍等于旧基线时硬判失败。',
      },
      scriptRules: [
        '资源必须声明非空 parameters（name/type/required/description），且与脚本内引用参数名一致。',
        'DF 定制版将请求参数直接注入为脚本顶层变量，禁止写 request.body。',
        '前端通过 DfApp.plugin.request 调用时，推荐返回标准信封 { returnCode: 1, returnData: {...}, returnMessage: "" }。',
        '只读接口或隔离冒烟接口严禁包含 db.insert/update/delete、INSERT/UPDATE/DELETE/TRUNCATE/DROP/ALTER 语句。',
        '严禁硬编码密码、Token、个人路径或打印 df.getToken()。',
      ],
      sampleMeta: {
        name: 'selftest_echo',
        path: '/echo',
        method: 'POST',
        parameters: [
          { name: 'maoDianDm', type: 'String', required: true, description: '锚点代码' },
          { name: 'visitId', type: 'String', required: true, description: '脱敏就诊标识' },
        ],
      },
    };
  }

  return {
    pluginType: 'frontend_js',
    memberCount: DFAPP_PLUGIN_44_MEMBERS.length,
    members: DFAPP_PLUGIN_44_MEMBERS,
    pluginConfigTrap: {
      summary: 'DfApp.plugin.pluginConfig 在运行时接收的是完整 DTO_GY_ChaJian 对象，自定义配置存放在字符串字段 pluginConfig.chaJianPz 中，宿主从未自动 JSON.parse。',
      safeParseSnippet: [
        'function parseBizConfig(rawPluginConfig) {',
        '  if (!rawPluginConfig || typeof rawPluginConfig !== "object") return {};',
        '  if (typeof rawPluginConfig.chaJianPz === "string" && rawPluginConfig.chaJianPz.trim()) {',
        '    try { return JSON.parse(rawPluginConfig.chaJianPz); } catch (e) { return {}; }',
        '  }',
        '  return rawPluginConfig;',
        '}',
      ].join('\n'),
    },
    entryAndReturnContract: {
      entry: 'async function performAction(inputParams)',
      returnShape: '{ result: object | null, errorMsg: string, status: "success" | "error" }',
      forbiddenPatterns: [
        '禁止使用 ESM import/export',
        '禁止在源码末尾写自执行 IIFE 或 DfApp.plugin.performAction(performAction(...))（conCatjs 已自动追加，叠加会双跑）',
        '禁止把 errorMsg 拼错为 returnMsg',
        '禁止直接读取 conFig.xxx 而不先解析 chaJianPz',
      ],
      timeoutAndInterruptRules: {
        defaultTimeoutMs: 60000,
        timeoutBehavior: '超时一律不阻断宿主业务（pluginTimeout.js: decidePluginFailureAction）',
        interruptType0: 'status==="error" 时阻断宿主业务继续',
        interruptType1: 'status==="error" 时仅提示不阻断宿主业务',
        testStateVisibility: 'qiYongBz=2（测试中）对 sessionStorage.devDebug==="test" 与 DBA 账号均可见，普通非 DBA 医生账号不可见',
      },
    },
    anchorFixture: matchedFixture,
    availableFixtureKeys: Object.keys(fixtures).filter((k) => k !== 'byAnchorCode'),
  };
}

const VALID_ARCHETYPES = new Set(['validate', 'sync', 'link', 'reminder', 'extend-button']);

/**
 * Scaffold contract-aligned frontend JS + chaJianPz JSON + paired MagicAPI script & parameters metadata.
 */
export function scaffoldPlugin({
  archetype = 'validate',
  name = 'HIS自定义插件',
  maoDianDm = '2',
  withMagicApi = true,
  magicPath = '/_mcp_selftest/plugin_check',
} = {}) {
  const kind = String(archetype || 'validate').trim().toLowerCase();
  if (!VALID_ARCHETYPES.has(kind)) {
    throw new Error(`不支持的 archetype=${archetype}，可选值: ${[...VALID_ARCHETYPES].join(', ')}`);
  }

  const normalizedMagicPath = joinApiPath(magicPath || '/_mcp_selftest/plugin_check');
  const pathSegments = normalizedMagicPath.split('/').filter(Boolean);
  const apiLeafPath = '/' + (pathSegments[pathSegments.length - 1] || 'plugin_check');
  const groupPath = '/' + (pathSegments.slice(0, -1).join('/') || '_mcp_selftest');

  const isBlockingArchetype = kind === 'validate';
  const defaultConfigObj = {
    timeout: '20000',
    interruptType: isBlockingArchetype ? '0' : '1',
    failOpen: true,
    apiPath: normalizedMagicPath,
    ...(kind === 'link' ? { targetUrlTemplate: 'https://example.invalid/report?visitId={visitId}' } : {}),
    ...(kind === 'reminder' ? { mode: 'warn', title: name } : {}),
    ...(kind === 'extend-button' ? { buttonLabel: name } : {}),
  };
  const chaJianPzJson = JSON.stringify(defaultConfigObj);

  const commonHeader = `// 插件名称：${name}（原型：${kind}，目标锚点：${maoDianDm}）
// 东昉医疗 HIS 锚点插件标准格式：禁止 ESM、禁止末尾自执行 IIFE、安全解析 pluginConfig.chaJianPz
const pluginApi = (typeof DfApp !== 'undefined' && DfApp && DfApp.plugin) ? DfApp.plugin : {};

function parseBizConfig(rawConfig) {
  if (!rawConfig || typeof rawConfig !== 'object') return {};
  if (typeof rawConfig.chaJianPz === 'string' && rawConfig.chaJianPz.trim()) {
    try {
      const parsed = JSON.parse(rawConfig.chaJianPz);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch (e) {
      safeLog('warn', '[plugin] chaJianPz 解析失败，使用默认配置', e && e.message);
    }
  }
  return rawConfig;
}

function safeLog(level, msg, detail) {
  try {
    if (pluginApi.logInfo && typeof pluginApi.logInfo[level] === 'function') {
      pluginApi.logInfo[level](msg, detail || '');
      return;
    }
  } catch (e) {}
}

function safeMessage(text, type) {
  try {
    if (typeof pluginApi.message === 'function') {
      pluginApi.message({ message: text, type: type || 'info' });
    }
  } catch (e) {}
}

function extractBusinessKeys(inputParams) {
  const rs = (inputParams && inputParams.recordSet) ? inputParams.recordSet : {};
  const br = rs.bingRenXx || (inputParams && inputParams.menZhenBl && inputParams.menZhenBl.bingrenXx) || {};
  const visitId = br.jiuZhenId || br.bingRenZyId || (inputParams && (inputParams.jiuZhenId || inputParams.bingRenZyId)) || '';
  const patientId = br.bingRenId || (inputParams && inputParams.bingRenId) || '';
  const anchorCode = String((inputParams && (inputParams.maoDianDm || inputParams.anchor)) || '${maoDianDm}');
  return { visitId, patientId, anchorCode };
}
`;

  let bodyCode = '';
  if (kind === 'validate') {
    bodyCode = `
async function performAction(inputParams) {
  const bizCfg = parseBizConfig(pluginApi.pluginConfig);
  const failOpen = bizCfg.failOpen !== false;
  const apiPath = bizCfg.apiPath || '${normalizedMagicPath}';
  const timeout = Number(bizCfg.timeout) || 20000;
  const keys = extractBusinessKeys(inputParams);

  if (!keys.visitId && !keys.patientId) {
    safeLog('warn', '[${name}] 缺少就诊/患者标识，跳过校验', keys);
    return { result: { skipped: true, reason: 'missing_business_key' }, errorMsg: '', status: 'success' };
  }

  try {
    if (typeof pluginApi.request !== 'function') {
      safeLog('warn', '[${name}] 宿主未注入 DfApp.plugin.request，按 failOpen 放行');
      return { result: { skipped: true, reason: 'request_unavailable' }, errorMsg: '', status: 'success' };
    }
    const resp = await pluginApi.request({
      url: apiPath,
      method: 'POST',
      timeout: timeout,
      params: {
        maoDianDm: keys.anchorCode,
        visitId: keys.visitId,
        patientId: keys.patientId
      }
    });
    const data = (resp && typeof resp === 'object' && resp.data && typeof resp.data === 'object') ? resp.data : (resp || {});
    const shouldBlock = data.block === true || data.pass === false || data.req === 2 || data.hit === true;
    if (shouldBlock) {
      const reason = data.msg || data.message || '校验未通过，请完善后重试';
      safeMessage(reason, 'warning');
      return { result: data, errorMsg: reason, status: 'error' };
    }
    return { result: data, errorMsg: '', status: 'success' };
  } catch (error) {
    const errText = (error && error.message) ? error.message : String(error || '插件调用异常');
    safeLog('error', '[${name}] 远端校验失败', errText);
    if (failOpen) {
      return { result: { degraded: true, failOpen: true, reason: errText }, errorMsg: '', status: 'success' };
    }
    return { result: null, errorMsg: errText, status: 'error' };
  }
}
`;
  } else if (kind === 'sync') {
    bodyCode = `
async function performAction(inputParams) {
  const bizCfg = parseBizConfig(pluginApi.pluginConfig);
  const apiPath = bizCfg.apiPath || '${normalizedMagicPath}';
  const timeout = Number(bizCfg.timeout) || 20000;
  const keys = extractBusinessKeys(inputParams);

  if (!keys.visitId && !keys.patientId) {
    safeLog('warn', '[${name}] 缺少业务主键，跳过上送', keys);
    return { result: { skipped: true }, errorMsg: '', status: 'success' };
  }

  try {
    if (typeof pluginApi.request === 'function') {
      const resp = await pluginApi.request({
        url: apiPath,
        method: 'POST',
        timeout: timeout,
        params: {
          maoDianDm: keys.anchorCode,
          visitId: keys.visitId,
          patientId: keys.patientId
        }
      });
      return { result: { synced: true, remote: resp || {} }, errorMsg: '', status: 'success' };
    }
    return { result: { synced: false, reason: 'request_unavailable' }, errorMsg: '', status: 'success' };
  } catch (error) {
    const errText = (error && error.message) ? error.message : String(error || '上送失败');
    safeLog('error', '[${name}] 同步失败（sync 原型永不阻断业务）', errText);
    return { result: { synced: false, degraded: true, reason: errText }, errorMsg: '', status: 'success' };
  }
}
`;
  } else if (kind === 'link') {
    bodyCode = `
async function performAction(inputParams) {
  const bizCfg = parseBizConfig(pluginApi.pluginConfig);
  const keys = extractBusinessKeys(inputParams);
  const tpl = bizCfg.targetUrlTemplate || 'https://example.invalid/report?visitId={visitId}';
  const targetUrl = tpl
    .replace('{visitId}', encodeURIComponent(keys.visitId))
    .replace('{patientId}', encodeURIComponent(keys.patientId));

  try {
    if (typeof pluginApi.openNewUrl === 'function') {
      pluginApi.openNewUrl(targetUrl);
    } else if (typeof pluginApi.openDialog === 'function') {
      await pluginApi.openDialog({ title: '${name}', innerTEXT: '<iframe src="' + targetUrl + '" style="width:100%;height:70vh;border:0"></iframe>' });
    }
    return { result: { opened: true, url: targetUrl }, errorMsg: '', status: 'success' };
  } catch (error) {
    const errText = (error && error.message) ? error.message : String(error || '打开链接失败');
    safeLog('error', '[${name}] 打开链接异常', errText);
    return { result: { opened: false, reason: errText }, errorMsg: '', status: 'success' };
  }
}
`;
  } else if (kind === 'reminder') {
    bodyCode = `
async function performAction(inputParams) {
  const bizCfg = parseBizConfig(pluginApi.pluginConfig);
  const failOpen = bizCfg.failOpen !== false;
  const apiPath = bizCfg.apiPath || '${normalizedMagicPath}';
  const timeout = Number(bizCfg.timeout) || 20000;
  const keys = extractBusinessKeys(inputParams);

  if (!keys.visitId && !keys.patientId) {
    return { result: { reminded: false, reason: 'missing_business_key' }, errorMsg: '', status: 'success' };
  }

  try {
    const resp = typeof pluginApi.request === 'function'
      ? await pluginApi.request({
          url: apiPath,
          method: 'POST',
          timeout: timeout,
          params: {
            maoDianDm: keys.anchorCode,
            visitId: keys.visitId,
            patientId: keys.patientId
          }
        })
      : { hit: false };
    const data = (resp && typeof resp === 'object' && resp.data && typeof resp.data === 'object') ? resp.data : (resp || {});
    if (data.hit === true || data.block === true) {
      const tip = data.msg || '检测到规则提醒，请核对诊疗记录';
      if (typeof pluginApi.openDialog === 'function') {
        await pluginApi.openDialog({ title: bizCfg.title || '${name}', innerTEXT: tip });
      } else {
        safeMessage(tip, 'warning');
      }
      if (bizCfg.mode === 'block') {
        return { result: data, errorMsg: tip, status: 'error' };
      }
    }
    return { result: data, errorMsg: '', status: 'success' };
  } catch (error) {
    const errText = (error && error.message) ? error.message : String(error || '提醒查询异常');
    safeLog('error', '[${name}] 规则查询失败', errText);
    if (failOpen) {
      return { result: { degraded: true, reason: errText }, errorMsg: '', status: 'success' };
    }
    return { result: null, errorMsg: errText, status: 'error' };
  }
}
`;
  } else {
    // extend-button
    bodyCode = `
async function performAction(inputParams) {
  const bizCfg = parseBizConfig(pluginApi.pluginConfig);
  const label = bizCfg.buttonLabel || '${name}';
  const keys = extractBusinessKeys(inputParams);

  try {
    if (typeof pluginApi.globalEvent === 'function') {
      pluginApi.globalEvent('pluginExtendButtonReady', { label: label, anchorCode: keys.anchorCode });
    }
    safeLog('info', '[${name}] 扩展按钮上下文就绪', keys);
    return { result: { registered: true, label: label }, errorMsg: '', status: 'success' };
  } catch (error) {
    const errText = (error && error.message) ? error.message : String(error || '扩展按钮初始化异常');
    safeLog('error', '[${name}] 扩展按钮失败', errText);
    return { result: { registered: false, reason: errText }, errorMsg: '', status: 'success' };
  }
}
`;
  }

  const mainJs = `${commonHeader.trim()}\n\n${bodyCode.trim()}\n`;

  let magicBundle = null;
  if (withMagicApi && ['validate', 'sync', 'reminder'].includes(kind)) {
    const magicScript = [
      `// 东昉医疗 MagicAPI 配套只读校验/回显接口（${name}）`,
      '// 参数由 MagicAPI parameters 声明自动注入，禁止使用 request.body',
      'var code = maoDianDm != null ? maoDianDm : "";',
      'var vid = visitId != null ? visitId : "";',
      'var pid = patientId != null ? patientId : "";',
      'if (vid == "" && pid == "") {',
      '    return {',
      '        returnCode: 1,',
      '        returnData: { pass: true, block: false, hit: false, skipped: true, maoDianDm: code, msg: "参数不足已跳过" },',
      '        returnMessage: ""',
      '    };',
      '}',
      'return {',
      '    returnCode: 1,',
      '    returnData: {',
      '        pass: true,',
      '        block: false,',
      '        hit: false,',
      '        maoDianDm: code,',
      '        visitId: vid,',
      '        patientId: pid,',
      '        msg: "ok"',
      '    },',
      '    returnMessage: ""',
      '};',
    ].join('\n');

    const magicResourceMeta = {
      name: pathSegments[pathSegments.length - 1] || 'plugin_check',
      groupPath,
      path: apiLeafPath,
      fullPath: normalizedMagicPath,
      method: 'POST',
      description: `${name} 配套 MagicAPI 接口（只读校验骨架）`,
      parameters: [
        { name: 'maoDianDm', type: 'String', required: true, description: '锚点代码' },
        { name: 'visitId', type: 'String', required: true, description: '脱敏就诊ID' },
        { name: 'patientId', type: 'String', required: false, description: '脱敏患者ID' },
      ],
      options: [],
      headers: [],
      paths: [],
    };
    magicBundle = { magicScript, magicResourceMeta };
  }

  return {
    archetype: kind,
    name,
    maoDianDm: String(maoDianDm),
    frontend: {
      mainJs,
      chaJianPzJson,
      chaJianPzObject: defaultConfigObj,
    },
    magicApi: magicBundle,
  };
}
