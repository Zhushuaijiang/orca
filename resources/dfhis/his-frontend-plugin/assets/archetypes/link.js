/**
 * 原型：link —— 打开第三方页面 / 调阅弹窗（患者360、报告调阅、知识库、SPD、心电、签名 等）
 * 两种开窗方式都用：
 *   A. 直接 iframe 宿主：host + /iframe/{URL编码后的内层地址}
 *   B. 先取 token 再拼地址（很多第三方要求带 token）
 * 返回永远 success（不阻断业务）。
 */

const CFG = Object.assign({
  host: '',                       // 弹窗宿主，如 http://x.x.x.x:3003
  popupTemplate: '/iframe/{encoded}',
  innerTemplate: '',              // 内层地址模板，如 {apiBase}/#/Pages?TCJD=1&ZYH={visitId}
  apiBase: '',
  tokenPath: '',                  // 需要 token 时填，如 /api/token；留空则跳过
  tokenField: 'data.token',
  timeoutMs: 10000,
  width: 1000,
  height: 680,
  title: '第三方页面',
  newWindow: false                // true 用 window.open
}, conFig || {});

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
function getByPath(obj, path) {
  if (!path) return '';
  let v = obj;
  for (const seg of String(path).split('.')) { if (v === null || v === undefined) return ''; v = v[seg]; }
  return v;
}
const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();

function httpPost(url, body) {
  if (P.request && typeof P.request === 'function') {
    let ret;
    try { ret = P.request({ url, method: 'POST', data: body || {}, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, timeout: CFG.timeoutMs }); }
    catch (e) { return Promise.reject(e); }
    if (ret && typeof ret.then === 'function') return ret.then(r => (r && r.data && r.data.code !== undefined) ? r.data : r);
    return Promise.resolve(ret);
  }
  if (typeof fetch !== 'function') return Promise.reject(new Error('无 request / fetch 可用'));
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body || {}) }).then(r => r.json());
}

/** 由锚点入参拼出业务身份参数 */
function buildVars(inputParams) {
  const ctx = inputParams || {};
  const pat = pick(ctx, ['menZhenBl.bingrenXx', 'bingrenXx', 'patient', 'brxx']) || {};
  const user = (typeof P.getUserInfo === 'function') ? (function () { try { return P.getUserInfo() || {}; } catch (e) { return {}; } })() : (ctx.user || {});
  return {
    apiBase: CFG.apiBase,
    patientId: str(pick(ctx, ['bingRenId'])),
    visitId: str(pick(ctx, ['bingRenZyId', 'jiuZhenId'])),
    anchor: str(pick(ctx, ['anchor', 'maoDianDm'])),
    url: str(pick(ctx, ['url', 'linkUrl'])),          // 部分“链接类”锚点直接把原 url 传进来
    deptCode: str(pick(user, ['ksdm', 'deptCode'])),
    doctorCode: str(pick(user, ['yhbh', 'userCode'])),
    doctorName: str(pick(user, ['yxm', 'userName', 'realName'])),
    patientName: str(pick(pat, ['brxm', 'xm', 'name']))
  };
}

function fillTemplate(tpl, vars) {
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : encodeURIComponent(vars[k])));
}

function openUrl(url) {
  if (CFG.newWindow && typeof window !== 'undefined' && window.open) { window.open(url, '_blank'); return 'window.open'; }
  try { if (P.openDialog && typeof P.openDialog === 'function') { P.openDialog({ url, title: CFG.title, width: CFG.width, height: CFG.height }); return 'openDialog'; } }
  catch (e) { log('error', 'openDialog 失败，降级自建弹窗', e); }
  try {
    const old = document.getElementById('plugin-link-modal');
    if (old) old.parentNode.removeChild(old);
    const mask = document.createElement('div');
    mask.id = 'plugin-link-modal';
    mask.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:center;justify-content:center;';
    const box = document.createElement('div');
    box.style.cssText = 'background:#fff;border-radius:8px;overflow:hidden;width:' + CFG.width + 'px;height:' + CFG.height + 'px;display:flex;flex-direction:column;';
    const bar = document.createElement('div');
    bar.style.cssText = 'height:40px;line-height:40px;padding:0 12px;background:#1f6fb5;color:#fff;display:flex;justify-content:space-between;';
    const t = document.createElement('span'); t.textContent = CFG.title;
    const c = document.createElement('span'); c.textContent = '✕ 关闭'; c.style.cssText = 'cursor:pointer;';
    c.onclick = () => mask.parentNode && mask.parentNode.removeChild(mask);
    bar.appendChild(t); bar.appendChild(c);
    const f = document.createElement('iframe'); f.style.cssText = 'flex:1;width:100%;border:0;'; f.src = url;
    box.appendChild(bar); box.appendChild(f); mask.appendChild(box); document.body.appendChild(mask);
    return 'dom-modal';
  } catch (e) { log('error', '弹窗失败', e); if (typeof window !== 'undefined' && window.open) window.open(url, '_blank'); return 'window.open-fallback'; }
}

async function performAction(rawInputParams) {
  const inputParams = withRecordSet(rawInputParams)
  const vars = buildVars(inputParams);
  log('info', '锚点入参', inputParams);
  log('info', '模板变量', vars);

  /* A. 锚点本身就是“链接类”，且第三方给了 url：直接开 */
  if (vars.url && !CFG.innerTemplate) {
    const how = openUrl(vars.url);
    return { result: { opened: vars.url, via: how }, errorMsg: '', status: 'success' };
  }
  if (!CFG.innerTemplate) return { result: { skipped: true, reason: 'no-innerTemplate' }, errorMsg: '', status: 'success' };

  /* B. 先取 token（可选），再拼地址开窗 */
  let token = '';
  if (CFG.tokenPath) {
    try {
      const res = await httpPost((CFG.apiBase || CFG.host) + CFG.tokenPath, { patientId: vars.patientId, visitId: vars.visitId });
      token = str(getByPath(res, CFG.tokenField)) || str(getByPath(res, 'data'));
    } catch (e) { log('error', '取 token 失败', e); toast('无法获取第三方访问凭证，请稍后重试。'); }
  }
  const withToken = Object.assign({ token }, vars);
  const inner = fillTemplate(CFG.innerTemplate, withToken);
  const url = /^https?:/.test(inner) ? inner : (CFG.apiBase + inner);
  const wrapped = CFG.popupTemplate ? CFG.host + String(CFG.popupTemplate).replace('{encoded}', encodeURIComponent(url)) : url;
  const how = openUrl(wrapped);
  return { result: { opened: wrapped, via: how, hasToken: !!token }, errorMsg: '', status: 'success' };
}

