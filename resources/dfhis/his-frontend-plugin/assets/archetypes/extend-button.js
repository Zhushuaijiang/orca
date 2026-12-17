/**
 * 原型：extend-button —— 宿主页面注入按钮 / 挂右键菜单，点击后调接口或开弹窗
 * 适用锚点：各类「扩展按钮」「右键」锚点（医嘱开立右键、病案编目扩展按钮、检查报告列表右键…）
 *
 * 【待核】按钮注入依赖平台提供的容器/工具：优先 pluginUtils.addButton / pluginUtils.mount，
 * 都不可用时退化为“按 hostSelector 查找 DOM 自行插入”，联调时按现场页面结构调整选择器。
 */

const CFG = Object.assign({
  text: '扩展功能',
  title: '扩展功能',
  icon: '',
  hostSelector: '',          // 按钮插入位置的选择器（容器）        【现场核】
  hostText: '',              // 或：按按钮文案定位容器（如“保存”“打印”）【现场核】
  placement: 'append',       // append | before | after
  mode: 'dialog',            // dialog=打开弹窗  api=调接口  both=先调接口再开窗
  apiBase: '',
  apiPath: '',
  host: '',                   // 弹窗宿主（与 popupTemplate 配套）
  innerTemplate: '',         // 弹窗内层地址模板，含 {patientId}/{visitId}/{token}
  popupTemplate: '/iframe/{encoded}',
  width: 1000,
  height: 680,
  buttonId: 'his-plugin-btn'
}, conFig || {});

const P = {
  request: (typeof request !== 'undefined') ? request : null,
  message: (typeof message !== 'undefined') ? message : null,
  openDialog: (typeof openDialog !== 'undefined') ? openDialog : null,
  logInfo: (typeof logInfo !== 'undefined') ? logInfo : null,
  getUserInfo: (typeof getUserInfo !== 'undefined') ? getUserInfo : null,
  pluginUtils: (typeof pluginUtils !== 'undefined') ? pluginUtils : null
};
function log(level, msg, obj) {
  try { if (P.logInfo && P.logInfo[level]) { P.logInfo[level]('[plugin] ' + msg, obj || ''); return; } } catch (e) {}
  (level === 'error' ? console.error : console.info)('[plugin] ' + msg, obj || '');
}
function toast(text) {
  try { if (P.message && typeof P.message === 'function') { P.message({ message: text, type: 'info' }); return; } } catch (e) {}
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

let LAST_INPUT = null;   // 锚点每次触发都刷新上下文，供按钮点击时使用

function buildVars(ctx) {
  const pat = pick(ctx, ['menZhenBl.bingrenXx', 'bingrenXx', 'patient', 'brxx']) || {};
  const user = (typeof P.getUserInfo === 'function') ? (function () { try { return P.getUserInfo() || {}; } catch (e) { return {}; } })() : (ctx.user || {});
  return {
    patientId: str(pick(ctx, ['bingRenId'])),
    visitId: str(pick(ctx, ['bingRenZyId', 'jiuZhenId'])),
    patientName: str(pick(pat, ['brxm', 'xm', 'name'])),
    deptCode: str(pick(user, ['ksdm', 'deptCode'])),
    doctorCode: str(pick(user, ['yhbh', 'userCode'])),
    anchor: str(pick(ctx, ['anchor', 'maoDianDm']))
  };
}
function fill(tpl, vars) { return String(tpl).replace(/\{(\w+)\}/g, (m, k) => vars[k] === undefined ? m : encodeURIComponent(vars[k])); }

function httpPost(url, body) {
  if (P.request && typeof P.request === 'function') {
    let ret;
    try { ret = P.request({ url, method: 'POST', data: body || {}, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, timeout: 15000 }); }
    catch (e) { return Promise.reject(e); }
    if (ret && typeof ret.then === 'function') return ret.then(r => (r && r.data && r.data.code !== undefined) ? r.data : r);
    return Promise.resolve(ret);
  }
  if (typeof fetch !== 'function') return Promise.reject(new Error('无 request / fetch 可用'));
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body || {}) }).then(r => r.json());
}

function openUrl(url) {
  try { if (P.openDialog) { P.openDialog({ url, title: CFG.title, width: CFG.width, height: CFG.height }); return 'openDialog'; } } catch (e) { log('error', 'openDialog 失败', e); }
  if (typeof window !== 'undefined' && window.open) { window.open(url, '_blank'); return 'window.open'; }
  return 'none';
}

async function onClick() {
  const vars = buildVars(LAST_INPUT || {});
  log('info', '按钮点击，使用上下文', vars);
  if (CFG.mode !== 'dialog' && CFG.apiPath) {
    try {
      const res = await httpPost(CFG.apiBase + CFG.apiPath, vars);
      log('info', '接口返回', res);
      if (CFG.mode === 'api') { toast((res && res.msg) || '操作成功'); return; }
    } catch (e) { log('error', '接口调用失败', e); toast('操作失败，请稍后重试。'); if (CFG.mode === 'api') return; }
  }
  if (CFG.innerTemplate) {
    const inner = fill(CFG.innerTemplate, vars);
    const url = CFG.popupTemplate ? CFG.host + String(CFG.popupTemplate).replace('{encoded}', encodeURIComponent(inner)) : inner;
    openUrl(url);
  }
}

function resolveHost() {
  if (CFG.hostText) {
    const all = document.querySelectorAll('button,a,span,div');
    for (const el of all) { if (str(el.textContent) === CFG.hostText) return el.parentNode; }
  }
  return CFG.hostSelector ? document.querySelector(CFG.hostSelector) : null;
}

function mountButton() {
  if (typeof document === 'undefined') return 'no-document';
  if (document.getElementById(CFG.buttonId)) return 'exists';

  /* 优先用平台工具注入 */
  if (P.pluginUtils) {
    try {
      if (typeof P.pluginUtils.addButton === 'function') { P.pluginUtils.addButton({ id: CFG.buttonId, text: CFG.text, icon: CFG.icon, onClick }); return 'pluginUtils.addButton'; }
      if (typeof P.pluginUtils.mount === 'function') { P.pluginUtils.mount({ id: CFG.buttonId, text: CFG.text, onClick }); return 'pluginUtils.mount'; }
    } catch (e) { log('error', 'pluginUtils 注入失败，降级 DOM', e); }
  }

  /* 降级：自己插 DOM */
  const host = resolveHost();
  if (!host) { log('error', '未找到按钮容器，请配置 hostSelector / hostText'); return 'no-host'; }
  const btn = document.createElement('button');
  btn.id = CFG.buttonId;
  btn.type = 'button';
  btn.textContent = CFG.text;
  btn.style.cssText = 'margin-left:6px;padding:2px 10px;border:1px solid #1f6fb5;background:#fff;color:#1f6fb5;border-radius:4px;cursor:pointer;font-size:12px;';
  btn.onclick = function (e) { if (e && e.stopPropagation) e.stopPropagation(); onClick(); };
  if (CFG.placement === 'before') host.insertBefore(btn, host.firstChild);
  else if (CFG.placement === 'after') host.parentNode.insertBefore(btn, host.nextSibling);
  else host.appendChild(btn);
  return 'dom';
}

async function performAction(rawInputParams) {
  const inputParams = withRecordSet(rawInputParams)
  LAST_INPUT = inputParams || {};
  const how = mountButton();
  log('info', '按钮挂载方式: ' + how);
  return { result: { mounted: how, vars: buildVars(LAST_INPUT) }, errorMsg: '', status: 'success' };
}

