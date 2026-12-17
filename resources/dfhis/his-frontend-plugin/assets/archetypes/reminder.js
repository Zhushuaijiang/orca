/**
 * 原型：reminder —— 规则型提醒 / 校验（不依赖第三方接口也能用）
 * 场景：年龄>16 不能挂儿科、限价提醒、再入院提醒、贫困患者提示、重复开单提醒。
 * 规则在 CFG.rules 里声明，命中后按 CFG.mode 决定“只提示”还是“拦截”。
 */

const CFG = Object.assign({
  mode: 'remind',            // remind=只提示（success）  block=拦截（error，需 interruptType=0）
  title: '业务提醒',
  rules: [
    // { field: 'patient.age', op: 'gt', value: 16, message: '患者年龄 {patient.age} 岁，超过 16 岁不能挂儿科。' }
  ],
  apiBase: '',               // 可选：规则也可以在服务端判断
  checkPath: '',
  blockPath: 'data.hit',
  timeoutMs: 10000,
  failOpen: true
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
const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();

function buildVars(inputParams) {
  const ctx = inputParams || {};
  const bl = pick(ctx, ['menZhenBl', 'zhuYuanBl', 'bingLi', 'zyBl']) || {};
  const pat = pick(ctx, ['menZhenBl.bingrenXx', 'bingrenXx', 'patient', 'brxx']) || {};
  const user = (typeof P.getUserInfo === 'function') ? (function () { try { return P.getUserInfo() || {}; } catch (e) { return {}; } })() : (ctx.user || {});
  const dept = bl.tiZhenXx || ctx.tiZhenXx || {};
  return {
    anchor: str(pick(ctx, ['anchor', 'maoDianDm'])),
    patientId: str(pick(ctx, ['bingRenId'])),
    visitId: str(pick(ctx, ['bingRenZyId', 'jiuZhenId'])),
    'patient.name': str(pick(pat, ['brxm', 'xm', 'name'])),
    'patient.age': Number(pick(pat, ['nl', 'age']) || 0) || 0,
    'patient.sex': str(pick(pat, ['xb', 'sex'])),
    'dept.code': str(pick(user, ['ksdm', 'deptCode'])) || str(pick(dept, ['ksdm', 'deptCode'])),
    'dept.name': str(pick(user, ['ksmc', 'deptName'])) || str(pick(dept, ['ksmc', 'deptName'])),
    'doctor.code': str(pick(user, ['yhbh', 'userCode'])),
    'doctor.name': str(pick(user, ['yxm', 'userName', 'realName']))
  };
}
function getVar(vars, path) {
  if (vars[path] !== undefined) return vars[path];
  let v = vars;
  for (const seg of String(path).split('.')) { if (v === null || v === undefined) return ''; v = v[seg]; }
  return v === undefined ? '' : v;
}
function fmt(msg, vars) { return String(msg).replace(/\{([\w.]+)\}/g, (m, k) => String(getVar(vars, k))); }

function hitRule(rule, vars) {
  const left = getVar(vars, rule.field);
  const right = rule.value;
  const num = (x) => (typeof x === 'number') ? x : parseFloat(String(x).replace(/[^\d.-]/g, ''));
  switch (rule.op) {
    case 'eq': return str(left) === str(right);
    case 'ne': return str(left) !== str(right);
    case 'gt': return num(left) > num(right);
    case 'gte': return num(left) >= num(right);
    case 'lt': return num(left) < num(right);
    case 'lte': return num(left) <= num(right);
    case 'in': return String(right).split(',').map(s => s.trim()).indexOf(str(left)) >= 0;
    case 'notin': return String(right).split(',').map(s => s.trim()).indexOf(str(left)) < 0;
    case 'contains': return str(left).indexOf(str(right)) >= 0;
    case 'regex': try { return new RegExp(right).test(str(left)); } catch (e) { return false; }
    default: return false;
  }
}

function httpJson(url, body) {
  if (P.request && typeof P.request === 'function') {
    let ret;
    try { ret = P.request({ url, method: 'POST', data: body, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, timeout: CFG.timeoutMs }); }
    catch (e) { return Promise.reject(e); }
    if (ret && typeof ret.then === 'function') return ret.then(r => (r && r.data && r.data.code !== undefined) ? r.data : r);
    return Promise.resolve(ret);
  }
  if (typeof fetch !== 'function') return Promise.reject(new Error('无 request / fetch 可用'));
  return fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body) }).then(r => r.json());
}
function getByPath(obj, path) {
  let v = obj;
  for (const seg of String(path).split('.')) { if (v === null || v === undefined) return undefined; v = v[seg]; }
  return v;
}

async function performAction(rawInputParams) {
  const inputParams = withRecordSet(rawInputParams)
  const vars = buildVars(inputParams);
  log('info', '锚点入参', inputParams);
  log('info', '规则变量', vars);

  const hits = [];
  (CFG.rules || []).forEach((r, i) => {
    try { if (hitRule(r, vars)) hits.push({ index: i, message: fmt(r.message || '', vars) }); }
    catch (e) { log('error', '规则执行异常 #' + i, e); }
  });

  if (CFG.checkPath && CFG.apiBase) {
    try {
      const res = await httpJson(CFG.apiBase + CFG.checkPath, vars);
      if (getByPath(res, CFG.blockPath)) hits.push({ source: 'remote', message: (res && res.msg) || '服务端规则命中' });
    } catch (e) {
      log('error', '远端规则调用失败', e);
      if (!CFG.failOpen) return { result: { hits }, errorMsg: '规则服务不可用', status: 'error' };
    }
  }

  if (!hits.length) return { result: { hit: false }, errorMsg: '', status: 'success' };

  const text = hits.map(h => h.message).filter(Boolean).join('\n') || CFG.title;
  if (CFG.mode === 'block') return { result: { hit: true, hits }, errorMsg: text, status: 'error' };
  toast(text);
  return { result: { hit: true, hits }, errorMsg: '', status: 'success' };
}

