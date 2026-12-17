/**
 * 原型：validate —— 提交前校验并拦截（合理用药 / CDSS / 限额 / 互认 / 诊断校验 等）
 * 契约：入口 performAction(inputParams)；返回 { result, errorMsg, status }；status:'error' 配合
 *       插件配置 interruptType=0 时真正中断业务。
 * 改这里：buildPayload() 的字段映射 + CFG 的接口地址/返回码路径。
 */

const CFG = Object.assign({
  apiBase: '',                 // 第三方服务地址（走平台 request，无跨域问题）
  checkPath: '/api/check',     // 校验接口
  timeoutMs: 15000,
  codePath: 'code',            // 返回体里的业务码路径
  codeOk: 0,                   // 业务码正常值（设为 null 则不校验）
  blockPath: 'data.req',       // 拦截标志所在路径
  blockGt: 0,                  // 大于该值即拦截
  blockMessage: '校验发现 {n} 项问题，请修改后再提交。',
  failOpen: true,              // 服务异常时放行（强烈建议 true）
  popupTemplate: '',           // 可选：拦截时弹出结果页的地址模板，含 {encoded}
  popupWidth: 960,
  popupHeight: 640
}, conFig || {});

/* ---------- 平台内置方法（运行时注入，缺失自动降级） ---------- */
const P = {
  request: (typeof request !== 'undefined') ? request : null,
  message: (typeof message !== 'undefined') ? message : null,
  openDialog: (typeof openDialog !== 'undefined') ? openDialog : null,
  logInfo: (typeof logInfo !== 'undefined') ? logInfo : null,
  getUserInfo: (typeof getUserInfo !== 'undefined') ? getUserInfo : null
};
function log(level, msg, obj) {
  try { if (P.logInfo && P.logInfo[level]) { P.logInfo[level]('[plugin] ' + msg, obj || ''); return; } } catch (e) {}
  (level === 'error' ? console.error : console.info)('[plugin] ' + msg, obj || '');
}
function toast(text, type) {
  try { if (P.message && typeof P.message === 'function') { P.message({ message: text, type: type || 'warning' }); return; } } catch (e) {}
  console.warn('[plugin]', text);
}
function pick(obj) {
  for (let gi = 1; gi < arguments.length; gi++) {
    const paths = Array.isArray(arguments[gi]) ? arguments[gi] : [arguments[gi]];
    for (const path of paths) {
      let val = obj, hit = true;
      for (const seg of String(path).split('.')) {
        if (val === null || val === undefined) { hit = false; break; }
        val = val[seg];
      }
      if (hit && val !== undefined && val !== null && val !== '') return val;
    }
  }
  return '';
}
function getByPath(obj, path) {
  if (!path) return undefined;
  let v = obj;
  for (const seg of String(path).split('.')) {
    if (v === null || v === undefined) return undefined;
    v = v[seg];
  }
  return v;
}
const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();

/* ---------- HTTP：平台 request 优先，fetch 兜底 ---------- */
function httpJson(path, body) {
  const url = /^https?:/.test(path) ? path : (CFG.apiBase + path);
  if (P.request && typeof P.request === 'function') {
    let ret;
    try { ret = P.request({ url, method: 'POST', data: body, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, timeout: CFG.timeoutMs }); }
    catch (e) { return Promise.reject(e); }
    if (ret && typeof ret.then === 'function') return ret.then(r => (r && r.data && r.data.code !== undefined) ? r.data : r);
    if (ret && ret.code !== undefined) return Promise.resolve(ret);
  }
  if (typeof fetch !== 'function') return Promise.reject(new Error('无 request / fetch 可用'));
  const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  if (ctrl) setTimeout(() => ctrl.abort(), CFG.timeoutMs);
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined }).then(r => r.json());
}

/* ---------- 上下文 → 上送报文  >>> 按接口文档改这里 ---------- */
function buildPayload(inputParams) {
  const ctx = inputParams || {};
  const bl = pick(ctx, ['menZhenBl', 'zhuYuanBl', 'bingLi', 'zyBl']) || {};
  const pat = pick(ctx, ['menZhenBl.bingrenXx', 'bingrenXx', 'patient', 'brxx']) || {};
  const user = (typeof P.getUserInfo === 'function') ? (safe(() => P.getUserInfo()) || {}) : (ctx.user || {});
  /* >>> EDIT 上送报文开始：按第三方接口文档重写本段（保留 bizId/visitId/patientId）*/
  return {
    bizId: str(pick(ctx, ['bingRenZyId', 'jiuZhenId', 'bingRenId'])),
    patientId: str(pick(ctx, ['bingRenId', 'brId'])),
    visitId: str(pick(ctx, ['jiuZhenId', 'bingRenZyId'])),
    anchor: str(pick(ctx, ['anchor', 'maoDianDm'])),
    patient: {
      name: str(pick(pat, ['brxm', 'xm', 'name'])),
      sex: str(pick(pat, ['xb', 'sex'])),
      age: str(pick(pat, ['nl', 'age']))
    },
    doctor: { name: str(pick(user, ['yxm', 'userName', 'realName'])), code: str(pick(user, ['yhbh', 'userCode'])), dept: str(pick(user, ['ksdm', 'deptCode'])) },
    orders: pick(ctx, ['menZhenBl.chuFangList', 'chuFangList', 'yiZhu', 'yzList', 'orders']) || [],
    diagnosis: pick(ctx, ['menZhenBl.zhenDuanList', 'zhenDuanList']) || []
  };
  /* <<< EDIT 上送报文结束 */

}
function safe(fn) { try { return fn(); } catch (e) { log('error', '内置方法异常', e); return null; } }

/* ---------- 弹窗（可选） ---------- */
function showPopup(payload, res) {
  if (!CFG.popupTemplate) return;
  const inner = CFG.popupTemplate.replace('{bizId}', encodeURIComponent(payload.bizId)).replace('{apiBase}', CFG.apiBase);
  const url = /^https?:/.test(inner) ? inner : CFG.apiBase + inner;
  try { if (P.openDialog) { P.openDialog({ url, title: '校验结果', width: CFG.popupWidth, height: CFG.popupHeight }); return; } } catch (e) { log('error', 'openDialog 失败', e); }
  log('info', '结果页地址', url);
}

/* ---------- 契约返回 ---------- */
const okSkip = (reason, extra) => ({ result: Object.assign({ skipped: true, reason }, extra || {}), errorMsg: '', status: 'success' });
const okPass = (result) => ({ result: result || {}, errorMsg: '', status: 'success' });
const fail = (msg, result) => ({ result: result || {}, errorMsg: msg, status: 'error' });

/* ---------- 平台入口 ---------- */
async function performAction(rawInputParams) {
  const inputParams = withRecordSet(rawInputParams)
  let payload;
  try { payload = buildPayload(inputParams); } catch (e) { log('error', '上下文解析失败', e); return okSkip('ctx-parse'); }
  log('info', '锚点入参', inputParams);
  log('info', '上送报文', payload);
  if (!payload.bizId) return okSkip('no-bizId');

  let res;
  try { res = await httpJson(CFG.checkPath, payload); }
  catch (e) {
    log('error', '校验接口异常', e);
    if (CFG.failOpen) { toast('校验服务不可用，本次未校验，请联系管理员。'); return okSkip('service-down'); }
    return fail('校验服务不可用：' + e);
  }

  if (CFG.codeOk !== null && getByPath(res, CFG.codePath) !== CFG.codeOk) {
    log('error', '校验接口返回失败', res);
    if (CFG.failOpen) { toast('校验接口返回失败（' + (res && res.msg || '未知') + '），本次不拦截。'); return okSkip('code-not-ok', { response: res }); }
    return fail((res && res.msg) || '校验接口返回失败');
  }

  const blockValue = Number(getByPath(res, CFG.blockPath) || 0);
  if (blockValue > CFG.blockGt) {
    showPopup(payload, res);
    return fail(CFG.blockMessage.replace('{n}', blockValue), { blockValue, bizId: payload.bizId, response: res });
  }
  return okPass({ blockValue, bizId: payload.bizId, response: res });
}

