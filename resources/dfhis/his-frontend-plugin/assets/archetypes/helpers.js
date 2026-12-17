/**
 * 多文件插件的共享工具（平台允许一次上传 ≤10 个 JS 文件，按文件名顺序加载）
 * 上传顺序：helpers.js 在前，main.js 在后。
 * 用法：在 main.js 里 const U = window.HIS_PLUGIN_UTILS;
 */
(function (global) {
  'use strict';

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
    let v = obj;
    for (const seg of String(path || '').split('.')) {
      if (v === null || v === undefined) return undefined;
      v = v[seg];
    }
    return v;
  }
  const str = (v) => (v === null || v === undefined) ? '' : String(v).trim();

  /** 统一 HTTP：平台 request 优先（无跨域），fetch 兜底；自动剥 {data:{...}} 一层 */
  function httpJson(url, body, opts) {
    const o = Object.assign({ method: 'POST', timeout: 15000 }, opts || {});
    if (P.request && typeof P.request === 'function') {
      let ret;
      try { ret = P.request({ url, method: o.method, data: body, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, timeout: o.timeout }); }
      catch (e) { return Promise.reject(e); }
      if (ret && typeof ret.then === 'function') return ret.then(r => (r && r.data && r.data.code !== undefined) ? r.data : r);
      return Promise.resolve(ret);
    }
    if (typeof fetch !== 'function') return Promise.reject(new Error('无 request / fetch 可用'));
    const ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    if (ctrl) setTimeout(() => ctrl.abort(), o.timeout);
    return fetch(url, { method: o.method, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body || {}), signal: ctrl ? ctrl.signal : undefined }).then(r => r.json());
  }

  function openUrl(url, opts) {
    const o = Object.assign({ title: '第三方页面', width: 1000, height: 680, newWindow: false }, opts || {});
    if (o.newWindow && global.open) { global.open(url, '_blank'); return 'window.open'; }
    try { if (P.openDialog) { P.openDialog({ url, title: o.title, width: o.width, height: o.height }); return 'openDialog'; } } catch (e) { log('error', 'openDialog 失败', e); }
    return 'failed';
  }

  /** 锚点入参 → 常用身份变量 */
  function contextVars(ctx) {
    ctx = ctx || {};
    const pat = pick(ctx, ['menZhenBl.bingrenXx', 'bingrenXx', 'patient', 'brxx']) || {};
    const user = (typeof P.getUserInfo === 'function') ? (function () { try { return P.getUserInfo() || {}; } catch (e) { return {}; } })() : (ctx.user || {});
    return {
      anchor: str(pick(ctx, ['anchor', 'maoDianDm'])),
      patientId: str(pick(ctx, ['bingRenId'])),
      visitId: str(pick(ctx, ['bingRenZyId', 'jiuZhenId'])),
      patientName: str(pick(pat, ['brxm', 'xm', 'name'])),
      age: Number(pick(pat, ['nl', 'age']) || 0) || 0,
      sex: str(pick(pat, ['xb', 'sex'])),
      deptCode: str(pick(user, ['ksdm', 'deptCode'])),
      deptName: str(pick(user, ['ksmc', 'deptName'])),
      doctorCode: str(pick(user, ['yhbh', 'userCode'])),
      doctorName: str(pick(user, ['yxm', 'userName', 'realName'])),
      orders: pick(ctx, ['menZhenBl.chuFangList', 'chuFangList', 'yiZhu', 'yzList']) || [],
      diagnosis: pick(ctx, ['menZhenBl.zhenDuanList', 'zhenDuanList']) || []
    };
  }

  const ok = (result) => ({ result: result || {}, errorMsg: '', status: 'success' });
  const fail = (msg, result) => ({ result: result || {}, errorMsg: msg, status: 'error' });
  const skip = (reason) => ({ result: { skipped: true, reason }, errorMsg: '', status: 'success' });

  global.HIS_PLUGIN_UTILS = { P, log, toast, pick, getByPath, str, httpJson, openUrl, contextVars, ok, fail, skip };
})(typeof window !== 'undefined' ? window : this);
