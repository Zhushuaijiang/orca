/**
 * 原型：sync —— 数据上送 / 事件同步（上报、日志、指标、三方同步）
 * 特点：永不拦截业务（永远 status:'success'），失败重试 1 次 + 日志留痕。
 * 适用锚点：住院/门诊各类“提交后”“保存后”“收费后”锚点。
 */

const CFG = Object.assign({
  apiBase: '',
  syncPath: '/api/sync',
  timeoutMs: 15000,
  retry: 1,
  toastOnFail: false,        // 上送失败是否提示医生（一般 false，只留日志）
  extra: {}                  // 固定附加字段（医院代码/来源系统等）
}, conFig || {});

const P = {
  request: (typeof request !== 'undefined') ? request : null,
  message: (typeof message !== 'undefined') ? message : null,
  logInfo: (typeof logInfo !== 'undefined') ? logInfo : null,
  getUserInfo: (typeof getUserInfo !== 'undefined') ? getUserInfo : null
};
function log(level, msg, obj) {
  try { if (P.logInfo && P.logInfo[level]) { P.logInfo[level]('[plugin] ' + msg, obj || ''); return; } } catch (e) {}
  (level === 'error' ? console.error : console.info)('[plugin] ' + msg, obj || '');
}
function toast(text) {
  try { if (P.message && typeof P.message === 'function') { P.message({ message: text, type: 'warning' }); return; } } catch (e) {}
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
const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();

function httpJson(url, body) {
  if (P.request && typeof P.request === 'function') {
    let ret;
    try { ret = P.request({ url, method: 'POST', data: body, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, timeout: CFG.timeoutMs }); }
    catch (e) { return Promise.reject(e); }
    if (ret && typeof ret.then === 'function') return ret.then(r => (r && r.data && r.data.code !== undefined) ? r.data : r);
    return Promise.resolve(ret);
  }
  if (typeof fetch !== 'function') return Promise.reject(new Error('无 request / fetch 可用'));
  const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  if (ctrl) setTimeout(() => ctrl.abort(), CFG.timeoutMs);
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body), signal: ctrl ? ctrl.signal : undefined }).then(r => r.json());
}

/* >>> 按接口文档改这里：把锚点入参映射成第三方要求的报文 */
function buildPayload(inputParams) {
  const ctx = inputParams || {};
  const bl = pick(ctx, ['menZhenBl', 'zhuYuanBl', 'bingLi', 'zyBl']) || {};
  const pat = pick(ctx, ['menZhenBl.bingrenXx', 'bingrenXx', 'patient', 'brxx']) || {};
  const user = (typeof P.getUserInfo === 'function') ? (function () { try { return P.getUserInfo() || {}; } catch (e) { return {}; } })() : (ctx.user || {});
  /* >>> EDIT 上送报文开始：按第三方接口文档重写本段（保留必传键 visitId/patientId）*/
  return Object.assign({
    eventId: str(pick(ctx, ['eventId', 'liuShuiHao'])) || (Date.now() + '-' + Math.random().toString(36).slice(2, 8)),
    anchor: str(pick(ctx, ['anchor', 'maoDianDm'])),
    patientId: str(pick(ctx, ['bingRenId'])),
    visitId: str(pick(ctx, ['bingRenZyId', 'jiuZhenId'])),
    patientName: str(pick(pat, ['brxm', 'xm', 'name'])),
    deptCode: str(pick(user, ['ksdm', 'deptCode'])),
    doctorCode: str(pick(user, ['yhbh', 'userCode'])),
    orders: pick(ctx, ['menZhenBl.chuFangList', 'chuFangList', 'yiZhu', 'yzList']) || [],
    diagnosis: pick(ctx, ['menZhenBl.zhenDuanList', 'zhenDuanList']) || [],
    occurTime: new Date().toISOString()
  }, CFG.extra || {});
  /* <<< EDIT 上送报文结束（CFG.extra 里配置的静态字段会追加到本对象）*/

}

async function performAction(rawInputParams) {
  const inputParams = withRecordSet(rawInputParams)
  let payload;
  try { payload = buildPayload(inputParams); } catch (e) { log('error', '报文构造失败', e); return { result: { skipped: true }, errorMsg: '', status: 'success' }; }
  log('info', '上送报文', payload);
  if (!payload.visitId && !payload.patientId) return { result: { skipped: true, reason: 'no-id' }, errorMsg: '', status: 'success' };

  const url = CFG.apiBase + CFG.syncPath;
  const maxTry = Math.max(0, Number(CFG.retry) || 0) + 1;
  let lastErr = null;
  for (let i = 0; i < maxTry; i++) {
    try {
      const res = await httpJson(url, payload);
      log('info', '上送成功', res);
      return { result: { ok: true, attempt: i + 1, response: res }, errorMsg: '', status: 'success' };
    } catch (e) { lastErr = e; log('error', '上送失败(第' + (i + 1) + '次)', e); }
  }
  if (CFG.toastOnFail) toast('数据同步失败，已记录日志，不影响本次操作。');
  return { result: { ok: false, error: String(lastErr) }, errorMsg: '', status: 'success' };  // 永不拦截
}

