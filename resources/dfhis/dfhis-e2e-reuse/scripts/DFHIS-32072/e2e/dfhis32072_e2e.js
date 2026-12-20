// DFHIS-32072 差分 E2E: 病区医生站-医嘱开立-频次设置弹窗 执行日期保存后重开回显
// 模式A: 152 在线壳子 + 部署旧包(不注入灰度) —— 预期复现缺陷(回显旧值 第一天+第四天)
// 模式B: 152 在线壳子 + devDebug 灰度指向本地 dev server(localhost:8031, 含修复) —— 预期回显 第三天+第七天
// 密码仅运行时从 .e2e_pw 读入内存, 不入日志/截图/字面量
const { chromium } = require('playwright-core');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REQ = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32072');
const SHOTS = path.join(REQ, 'evidence/screenshots');
const SHELL = 'http://192.168.1.151:8015';
const PW = fs.readFileSync(path.join(REQ, '.e2e_pw'), 'utf8').trim();
const HEADLESS = process.env.E2E_HEADLESS !== '0';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);

fs.mkdirSync(SHOTS, { recursive: true });

// ---- 全 DOM 扫描收集所有 Vue 组件实例(兼容 qiankun 多根: 子应用根不在壳子 #app 树内) ----
// predicate 序列化为字符串注入 frame
const SCAN_PREDICATE = `(function (kind, preferId) {
  try {
    const vms = [];
    const seen = new Set();
    const appEl = document.querySelector('#app');
    if (appEl && appEl.__vue__ && !seen.has(appEl.__vue__)) { seen.add(appEl.__vue__); vms.push(appEl.__vue__); }
    for (const el of document.querySelectorAll('*')) {
      const vm = el.__vue__;
      if (vm && !seen.has(vm)) { seen.add(vm); vms.push(vm); }
    }
    const isPage = vm => typeof vm.buttonClick_kaiZhu === 'function' && vm.asyncComponentConfig && vm.asyncComponentConfig.KaiZhu;
    const isKaiZhu = vm => typeof vm.openPinCiSetting === 'function' && vm.formData && vm.formData.pinCi !== undefined && Array.isArray(vm.pinCiList);
    if (kind === 'page') return { hit: vms.some(isPage), vmCount: vms.length, names: vms.slice(0, 15).map(v => (v.$options && v.$options.name) || '?') };
    if (kind === 'kaizhu') {
      const pv = vms.find(isPage) || null;
      return { hit: vms.some(isKaiZhu), kaiZhuShow: pv ? !!pv.kaiZhuShow : null, mounted: pv ? !!pv.asyncComponentConfig.KaiZhu.visible : null, vmCount: vms.length };
    }
    if (kind === 'fields') {
      const kz = vms.find(isKaiZhu) || null;
      if (!kz) return null;
      return {
        pinCiId: (kz.formData.pinCi || {}).PINCIID || (kz.formData.pinCi || {}).pinCiId || null,
        pinCiZhiXingRq: kz.formData.pinCiZhiXingRq === undefined ? 'undefined' : kz.formData.pinCiZhiXingRq,
        pinCiZhiXingSjd: kz.formData.pinCiZhiXingSjd === undefined ? 'undefined' : kz.formData.pinCiZhiXingSjd,
        newZhiXingRq: kz.newZhiXingRq === undefined ? 'undefined' : kz.newZhiXingRq
      };
    }
    return { hit: false, vmCount: vms.length };
  } catch (e) { return { hit: false, err: String(e).slice(0, 120) }; }
})`;

// ---- 找医嘱开立工作 frame: URL 含 yiZhuKaiLi 的候选中选"活跃"的(F1按钮栏或 kaiZhu vm 存在) ----
// 注意: 导航重进后可能残留同 URL 的陈尸 iframe(无 footer 按钮栏), 必须按活跃度甄别
async function findWorkFrame(page, timeoutMs = 90000) {
  const t0 = Date.now();
  const diag = [];
  while (Date.now() - t0 < timeoutMs) {
    const cands = page.frames().filter(f => f.url().includes('yiZhuKaiLi'));
    for (const f of cands) {
      try {
        const live = await Promise.race([
          f.evaluate(() => {
            const footerF1 = Array.from(document.querySelectorAll('.footer-button')).some(x => /^F1/.test(x.textContent.trim()));
            let hasKz = false;
            try {
              const vms = []; const seen = new Set();
              for (const el of document.querySelectorAll('*')) { const vm = el.__vue__; if (vm && !seen.has(vm)) { seen.add(vm); vms.push(vm); } }
              hasKz = vms.some(v => typeof v.openPinCiSetting === 'function' && v.formData && v.formData.pinCi !== undefined);
            } catch (e) {}
            return footerF1 || hasKz;
          }),
          sleep(1500).then(() => false)
        ]);
        if (live) return f;
        diag.push('stale?:' + f.url().slice(0, 70));
      } catch (e) { /* 忽略 */ }
    }
    // 兜底: vm 标记扫描
    for (const f of page.frames()) {
      try {
        const hit = await Promise.race([
          f.evaluate(new Function('return ' + SCAN_PREDICATE)(), 'page'),
          sleep(1200).then(() => null)
        ]);
        if (hit && hit.hit) return f;
      } catch (e) { /* 忽略 */ }
    }
    await sleep(1500);
  }
  global.__dfhis_diag = diag;
  return null;
}

// ---- 通用: 在主页面+所有 frame 里按文本找元素并点击(优先真实点击, 失败退回 el.click) ----
async function clickTextAnywhere(page, text, { exact = false, timeout = 5000 } = {}) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    for (const f of page.frames()) {
      try {
        const sel = exact ? `text="${text}"` : `text=${text}`;
        const loc = f.locator(sel).first();
        if (await loc.count()) {
          try {
            await loc.click({ timeout: 2500 });
            return { where: f.url().slice(0, 80), how: 'real' };
          } catch (e) {
            const ok = await Promise.race([
              f.evaluate(t => {
                const els = Array.from(document.querySelectorAll('div,span,li,td,button,a,label'))
                  .filter(x => x.offsetParent !== null && (x.children.length === 0 || ['BUTTON', 'LI', 'A'].includes(x.tagName)));
                const el = els.find(x => (exact ? x.textContent.trim() === t : x.textContent.includes(t)));
                if (el) { el.click(); return true; }
                return false;
              }, text),
              sleep(1200).then(() => false)
            ]);
            if (ok) return { where: f.url().slice(0, 80), how: 'eval' };
          }
        }
      } catch (e) { /* 忽略 */ }
    }
    await sleep(800);
  }
  return null;
}

// ---- 读取弹窗勾选状态 JSON ----
function readDialogScript() {
  const vis = el => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
  const wraps = Array.from(document.querySelectorAll('.df-dialog__wrapper')).filter(vis);
  if (!wraps.length) return null;
  const w = wraps[wraps.length - 1];
  const title = (w.querySelector('.df-dialog__title') || {}).textContent || '';
  const boxes = Array.from(w.querySelectorAll('label.df-checkbox')).map(l => ({
    label: ((l.querySelector('.df-checkbox__label') || {}).textContent || '').trim(),
    checked: !!((l.querySelector('input.df-checkbox__original') || {}).checked),
    clsChecked: (l.className || '').includes('is-checked')
  }));
  return {
    title: title.trim(),
    days: boxes.filter(b => /^第.+天$/.test(b.label)),
    weeks: boxes.filter(b => /^星期/.test(b.label)),
    checkedHourMins: boxes.filter(b => /^\d{2}:\d{2}$/.test(b.label) && b.checked).map(b => b.label)
  };
}

async function waitDialogReady(frame, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const st = await Promise.race([
        frame.evaluate(readDialogScript),
        sleep(4000).then(() => null)
      ]);
      if (st && /用药频次/.test(st.title) && st.days.length > 0 && (st.days.some(d => d.checked) || st.checkedHourMins.length > 0)) return st;
    } catch (e) { /* frame 可能被替换, 外层负责重解析 */ }
    await sleep(700);
  }
  return null;
}

async function clickPinCiIcon(frame) {
  return Promise.race([
    frame.evaluate(() => {
      const icons = Array.from(document.querySelectorAll('i.df-icon-setting-line, i.df-iconsetting-line'));
      const el = icons.find(i => (i.textContent || '').includes('频次'));
      if (!el) return false;
      el.scrollIntoView({ block: 'center' });
      el.click();
      return true;
    }),
    sleep(2000).then(() => false)
  ]);
}

async function readVmFields(frame) {
  return Promise.race([
    frame.evaluate(new Function('return ' + SCAN_PREDICATE)(), 'fields'),
    sleep(2000).then(() => null)
  ]);
}

async function runMode(mode) {
  const tag = mode === 'A' ? '模式A旧包' : '模式B修复包';
  const res = { mode, tag, consoleErrors: [], shots: {}, notes: [], ok: false, failedAt: null, error: null };
  const t0 = Date.now();
  const fail = async (stage, err) => {
    res.failedAt = stage;
    res.error = String(err && err.message || err).slice(0, 500);
    try {
      const p = path.join(SHOTS, `DFHIS-32072_${tag}_FAILED_${stage}.png`);
      await res._page.screenshot({ path: p });
      res.shots[`FAILED_${stage}`] = p;
    } catch (e) {}
  };
  let browser = null;
  try {
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `dfhis32072_m${mode}_`));
    browser = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chrome',
      headless: HEADLESS,
      viewport: { width: 1680, height: 950 },
      args: ['--disable-web-security', '--disable-site-isolation-trials']
    });
    const page = browser.pages()[0] || await browser.newPage();
    res._page = page;
    // 原生 alert/confirm/prompt: 自动接受并记录(公告/重登录提示等), 吞掉竞态异常
    page.on('dialog', async d => {
      try { res.notes.push(`dialog[${d.type()}]: ${d.message().slice(0, 100)}`); await d.accept(); } catch (e) { /* 已被其他处理器关闭 */ }
    });
    page.on('console', m => { if (m.type() === 'error') res.consoleErrors.push(m.text().slice(0, 300)); });
    page.on('pageerror', e => res.consoleErrors.push('pageerror: ' + String(e).slice(0, 300)));

    // ============ 1. 壳子 + 灰度注入(必须早于壳子 app.js 执行: 模块加载时读 devDebug 决定子应用 entry) ============
    res.stage = '1_shell_inject';
    if (mode === 'B') {
      // addInitScript 在页面任何脚本运行前执行, 保证 sessionStorage 在壳子模块求值前就位
      await page.addInitScript(() => {
        try {
          if (location.origin === 'http://192.168.1.151:8015') {
            sessionStorage.setItem('devDebug', 'test');
            sessionStorage.setItem('df-web-zhuyuanysz', '//localhost:8031');
          }
        } catch (e) {}
      });
      res.notes.push('已通过 addInitScript 预注入灰度: devDebug=test, df-web-zhuyuanysz=//localhost:8031');
    } else {
      res.notes.push('未注入灰度(部署旧包)');
    }
    await page.goto(SHELL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(4000);
    if (mode === 'B') {
      const injected = await page.evaluate(() => sessionStorage.getItem('devDebug') + '|' + sessionStorage.getItem('df-web-zhuyuanysz'));
      res.notes.push(`注入自检: ${injected}`);
    }

    // ============ 2. 登录 ============
    res.stage = '2_login';
    await page.fill('input[placeholder="请输入账户/账号"]', 'DBA');
    await page.keyboard.press('Tab'); // 真实 blur → 加载系统列表
    await page.waitForTimeout(2500);
    // 系统抽屉: 真实点击含"病区医生站"的 li
    let sysClicked = null;
    try {
      const li = page.locator('.applicationPop li:has-text("病区医生站")').first();
      await li.click({ timeout: 4000 });
      sysClicked = 'real';
    } catch (e) {
      sysClicked = await page.evaluate(() => {
        const cands = document.querySelectorAll('.applicationPop li, .applicationPop .app-item, li');
        for (const el of cands) {
          if (el.textContent.includes('病区医生站')) { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return 'dispatch'; }
        }
        return null;
      });
      if (!sysClicked) { // 抽屉没弹出则点开"请选择系统"再找
        try { await page.click('input[placeholder="请选择系统"]', { timeout: 3000 }); } catch (e2) {}
        await page.waitForTimeout(1500);
        sysClicked = await page.evaluate(() => {
          const cands = document.querySelectorAll('.applicationPop li, .applicationPop .app-item, li');
          for (const el of cands) {
            if (el.textContent.includes('病区医生站')) { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); return 'dispatch2'; }
          }
          return null;
        });
      }
    }
    if (!sysClicked) throw new Error('系统抽屉未找到病区医生站');
    res.notes.push(`系统选择点击方式: ${sysClicked}`);
    await page.waitForTimeout(800);
    await page.fill('input[placeholder="请输入您的密码"]', PW);
    await page.click('button:has-text("登 录")', { timeout: 5000 });
    log(`${tag}: 登录已提交 (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

    // ============ 3. 选科室(点科室项后, 在同一弹窗 wrapper 内点确定并校验弹窗关闭) ============
    res.stage = '3_dept';
    const deptClicked = await clickTextAnywhere(page, '测试住院科室', { timeout: 15000 }) ||
      await clickTextAnywhere(page, '测试', { timeout: 8000 });
    res.notes.push(`科室点击: ${deptClicked ? JSON.stringify(deptClicked) : '未找到(可能无科室弹窗)'}`);
    if (deptClicked) {
      // 在含"选择科室/测试住院科室"的可见弹窗 wrapper 内点确定/确认, 避免误点其他弹窗按钮
      const confirmInDeptDialog = async () => {
        for (const f of page.frames()) {
          try {
            const r = await Promise.race([
              f.evaluate(() => {
                const vis = el => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
                const wraps = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog')).filter(vis);
                const wrap = wraps.find(w => w.textContent.includes('选择科室') || w.textContent.includes('测试住院科室'));
                if (!wrap) return 'no-wrap';
                const btns = Array.from(wrap.querySelectorAll('button')).filter(vis);
                const okBtn = btns.find(b => /^确\s*定$|^确认$/.test(b.textContent.trim())) || btns.find(b => /确\s*定|确认/.test(b.textContent));
                if (!okBtn) return 'no-btn:' + btns.map(b => b.textContent.trim().slice(0, 6)).join(',').slice(0, 60);
                okBtn.click();
                return 'ok';
              }),
              sleep(1500).then(() => 'timeout')
            ]);
            if (r === 'ok') return f.url().slice(0, 60);
          } catch (e) { /* 忽略 */ }
        }
        return null;
      };
      let confirmedAt = await confirmInDeptDialog();
      // 校验弹窗已关, 未关则重试一次
      await sleep(1500);
      let deptStillOpen = false;
      for (const f of page.frames()) {
        try {
          deptStillOpen = deptStillOpen || await Promise.race([
            f.evaluate(() => Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog')).some(w => w.getClientRects().length > 0 && getComputedStyle(w).display !== 'none' && w.textContent.includes('选择科室'))),
            sleep(1200).then(() => false)
          ]);
        } catch (e) {}
      }
      if (deptStillOpen) {
        confirmedAt = await confirmInDeptDialog() || confirmedAt;
        res.notes.push('科室弹窗未关, 已重试确定');
      }
      res.notes.push(`科室确定按钮(弹窗内): ${confirmedAt || 'failed'}`);
    }
    await page.waitForTimeout(6000);

    // ============ 4. 病人卡片双击进入 ============
    res.stage = '4_patient';
    const enterPatient = async () => {
      return page.evaluate(() => {
        const all = Array.from(document.querySelectorAll('*'));
        const leafs = all.filter(x => x.children.length === 0 && x.textContent.includes('测试病人22') && x.offsetParent !== null);
        if (!leafs.length) return false;
        let target = leafs[0];
        let cur = target;
        for (let i = 0; i < 8 && cur; i++) {
          if ((cur.className || '').toString().includes('card-item')) { target = cur; break; }
          cur = cur.parentElement;
        }
        target.scrollIntoView({ block: 'center' });
        target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
        return true;
      });
    };
    let entered = false;
    for (let i = 0; i < 18 && !entered; i++) {
      entered = await enterPatient();
      if (!entered) {
        if (i === 7) { // 中途仍未出卡片: 整页刷新一次再等(病人列表偶发不加载)
          try { await page.reload({ waitUntil: 'domcontentloaded', timeout: 30000 }); await sleep(10000); } catch (e) {}
        } else {
          await sleep(3000);
        }
      }
    }
    if (!entered) throw new Error('未找到测试病人22卡片(等待+刷新后仍无卡片)');
    log(`${tag}: 病人卡片已双击, 等待详情页 (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
    await page.waitForTimeout(6000);

    // ============ 4b. 等待病人详情 frame 出现(URL 含 zy_) ============
    // 注: 不做 activePatient 空值检查/回退重进 —— 该检查历史上误判导致 goBack 把页面带偏(陈尸iframe)
    let detailSeen = false;
    for (let i = 0; i < 20 && !detailSeen; i++) {
      detailSeen = page.frames().some(f => f.url().includes('/zy_'));
      if (!detailSeen) await sleep(2000);
    }
    res.notes.push(`病人详情frame出现: ${detailSeen}`);
    if (!detailSeen) throw new Error('等待病人详情frame(zy_)超时40s');

    // ============ 5. 医嘱开立 tab ============
    res.stage = '5_tab';
    const tabClicked = await clickTextAnywhere(page, '医嘱开立', { exact: false, timeout: 20000 });
    if (!tabClicked) throw new Error('未找到医嘱开立tab');
    res.notes.push(`医嘱开立tab: ${JSON.stringify(tabClicked)}`);
    log(`${tag}: 医嘱开立tab已点击, 找工作frame (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

    let frame = await findWorkFrame(page, 90000);
    if (!frame) throw new Error('未找到医嘱开立工作frame(URL/vm双路), 诊断: ' + JSON.stringify(global.__dfhis_diag || []).slice(0, 600));
    res.workFrameUrl = frame.url().slice(0, 120);
    log(`${tag}: work frame = ${res.workFrameUrl}`);
    // 灰度生效探针: frame URL 或资源加载记录是否指向本地 dev server
    res.grayActive = frame.url().includes('localhost:8031') ? 'frame-url' : await Promise.race([
      frame.evaluate(() => {
        try {
          return performance.getEntriesByType('resource').some(r => r.name.includes('localhost:8031')) ? 'resource' : null;
        } catch (e) { return 'err'; }
      }),
      sleep(2000).then(() => null)
    ]);
    if (mode === 'B' && !res.grayActive) throw new Error('灰度未生效: work frame 及其资源均不来自 localhost:8031');
    if (mode === 'A' && res.grayActive) throw new Error('模式A不应加载localhost:8031资源');
    res.notes.push(`灰度生效探针: ${res.grayActive || 'none(模式A预期)'}`);

    // ============ 6. 点 F1开嘱 挂载开嘱组件 → 直驱设频次 W2D ============
    res.stage = '6_f1_drive';
    // KaiZhu 为 v-if 懒挂载, 需走 F1开嘱 路径挂载(部署旧版与修复版均支持: 底部按钮/键盘F1)
    // iframe 文档启动早期按钮可能未渲染, 采用重试触发直到 kaiZhu vm 挂载且频次图标可见
    const waitKaiZhu = async (timeout = 20000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        try {
          const st = await Promise.race([
            frame.evaluate(new Function('return ' + SCAN_PREDICATE)(), 'kaizhu'),
            sleep(1500).then(() => null)
          ]);
          if (st && st.hit) return st;
        } catch (e) { /* 忽略 */ }
        await sleep(1000);
      }
      return null;
    };
    const iconVisible = () => Promise.race([
      frame.evaluate(() => {
        const icons = Array.from(document.querySelectorAll('i.df-icon-setting-line, i.df-iconsetting-line'));
        return icons.some(i => { const r = i.getBoundingClientRect(); return (i.textContent || '').includes('频次') && r.width > 0 && r.height > 0; });
      }),
      sleep(1500).then(() => false)
    ]);
    const tryF1 = async () => {
      try {
        const btn = frame.locator('div.footer-button', { hasText: /F1(开嘱|费用)/ }).first();
        await btn.click({ timeout: 2000 });
        return 'real-click';
      } catch (e) { /* 继续兜底 */ }
      try {
        return await Promise.race([
          frame.evaluate(() => {
            const btns = Array.from(document.querySelectorAll('.footer-button'));
            const b = btns.find(x => /^F1/.test(x.textContent.trim()));
            if (b) { b.click(); return 'eval-click'; }
            const texts = btns.slice(0, 20).map(x => x.textContent.trim().slice(0, 12));
            const anyF1 = Array.from(document.querySelectorAll('div,span')).filter(x => x.children.length === 0 && /^F1/.test(x.textContent.trim()) && x.offsetParent !== null);
            if (anyF1.length) { anyF1[0].closest('div[class]') ? anyF1[0].closest('div[class]').click() : anyF1[0].click(); return 'f1-text-click:' + JSON.stringify(texts).slice(0, 120); }
            return null;
          }),
          sleep(1500).then(() => null)
        ]);
      } catch (e) { /* 继续兜底 */ }
      try {
        return await Promise.race([
          frame.evaluate(() => {
            try {
              const ev = new KeyboardEvent('keydown', { key: 'F1', keyCode: 112, which: 112, bubbles: true, cancelable: true });
              document.dispatchEvent(ev);
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F1', keyCode: 112, which: 112, bubbles: true, cancelable: true }));
              return 'keyboard-f1';
            } catch (e) { return null; }
          }),
          sleep(1200).then(() => null)
        ]);
      } catch (e) { /* 继续兜底 */ }
      return null;
    };
    let f1How = null, mounted = await waitKaiZhu(4000);
    if (!(await iconVisible())) {
      const t0f1 = Date.now();
      while (Date.now() - t0f1 < 60000 && !(mounted && (await iconVisible()))) {
        const how = await tryF1();
        if (how && !f1How) f1How = how;
        await sleep(2500);
        mounted = await waitKaiZhu(4000);
      }
    }
    if (!mounted) throw new Error('F1开嘱触发后 KaiZhu 组件未挂载(60s), 首次触发方式: ' + f1How);
    res.notes.push(`F1开嘱触发方式: ${f1How || '无需触发(已挂载且图标可见)'}`);
    // 表单可见性: 若折叠(切换奇偶态)再触发一次 F1 使其展开
    if (!(await iconVisible())) {
      await tryF1();
      await sleep(1500);
      if (!(await iconVisible())) {
        // 最后兜底: 页面vm直挂(仅新版存在该方法)
        await frame.evaluate(() => {
          const vms = []; const seen = new Set();
          for (const el of document.querySelectorAll('*')) { const vm = el.__vue__; if (vm && !seen.has(vm)) { seen.add(vm); vms.push(vm); } }
          const pv = vms.find(vm => typeof vm.buttonClick_kaiZhu === 'function' && vm.asyncComponentConfig);
          if (pv) { if (!pv.asyncComponentConfig.KaiZhu.visible) pv.asyncComponentConfig.KaiZhu.visible = true; if (!pv.kaiZhuShow) pv.toggleComponent('kaiZhu', true); }
        });
        await sleep(1500);
      }
    }
    res.notes.push(`KaiZhu挂载: ${JSON.stringify(mounted)}, 图标可见: ${await iconVisible()}`);

    const drive = await frame.evaluate((preferId) => {
      const vms = [];
      const seen = new Set();
      const appEl = document.querySelector('#app');
      if (appEl && appEl.__vue__ && !seen.has(appEl.__vue__)) { seen.add(appEl.__vue__); vms.push(appEl.__vue__); }
      for (const el of document.querySelectorAll('*')) { const vm = el.__vue__; if (vm && !seen.has(vm)) { seen.add(vm); vms.push(vm); } }
      const kz = vms.find(vm => typeof vm.openPinCiSetting === 'function' && vm.formData && vm.formData.pinCi !== undefined && Array.isArray(vm.pinCiList));
      if (!kz) return { ok: false, why: 'kaiZhu not found', vmCount: vms.length };
      let p = kz.$parent, shown = 'none';
      while (p && typeof p.toggleComponent !== 'function') p = p.$parent;
      if (p && !p.kaiZhuShow) { try { p.toggleComponent('kaiZhu', true); shown = 'toggleComponent'; } catch (e) { shown = 'err:' + e.message; } }
      else if (p) shown = 'already-shown';
      // 选频次: 优先 W2D, 否则 zhouQi=7&&xingQiBz=0, 否则 zhouQi>1&&xingQiBz=0
      const g = (x, k) => (x[k] !== undefined ? x[k] : (x[k.toLowerCase()] !== undefined ? x[k.toLowerCase()] : x[k.toUpperCase()]));
      let target = kz.pinCiList.find(x => String(g(x, 'PINCIID')) === preferId && g(x, 'PINCILX') !== 2);
      let how = 'preferred:' + preferId;
      if (!target) {
        target = kz.pinCiList.find(x => Number(g(x, 'ZHOUQI')) === 7 && !Number(g(x, 'XINGQIBZ')) && g(x, 'PINCILX') !== 2);
        how = 'fallback:zhouQi7';
      }
      if (!target) {
        target = kz.pinCiList.find(x => Number(g(x, 'ZHOUQI')) > 1 && !Number(g(x, 'XINGQIBZ')) && g(x, 'PINCILX') !== 2);
        how = 'fallback:zhouQi>1';
      }
      if (!target) return { ok: false, why: 'no long-term freq', count: kz.pinCiList.length, ids: kz.pinCiList.slice(0, 80).map(x => g(x, 'PINCIID')) };
      kz.formData.yiZhuXiangMuLx = '1';
      kz.currentYaoPin = { JIAGEID: 'E2E-DRIVE', XIANGMUMC: 'E2E直驱占位' };
      kz.formData.pinCi = JSON.parse(JSON.stringify(target));
      return {
        ok: true, how, shown,
        pinciid: String(g(target, 'PINCIID')),
        zhouQi: g(target, 'ZHOUQI'), xingQiBz: g(target, 'XINGQIBZ'), zhouQinCs: g(target, 'ZHOUQINCS'),
        yiRiCs: g(target, 'YIRICS'), pinciLx: g(target, 'PINCILX'),
        dictZhiXingRq: g(target, 'ZHIXINGRQ'), dictZhiXingSjd: g(target, 'ZHIXINGSJD')
      };
    }, 'W2D');
    if (!drive || !drive.ok) throw new Error('直驱失败: ' + JSON.stringify(drive).slice(0, 400));
    res.drive = drive;
    log(`${tag}: 频次已设 ${drive.pinciid} (${drive.how}), 等待watcher`);
    await sleep(3500); // watcher: initPinCiData API + 计算首日次数/执行日期

    // ============ 7. 打开频次设置弹窗 → shot1(iframe 偶发被替换: 失败时重解析活帧重试) ============
    res.stage = '7_shot1';
    let st1 = null;
    for (let attempt = 0; attempt < 2 && !st1; attempt++) {
      if (attempt > 0) {
        const nf = await findWorkFrame(page, 15000);
        if (nf) frame = nf;
        res.notes.push(`shot1重试${attempt}: frame重解析=${frame.url().slice(0, 70)}`);
      }
      if (!(await clickPinCiIcon(frame))) { await sleep(1000); continue; }
      st1 = await waitDialogReady(frame, 15000);
    }
    if (!st1) throw new Error('频次设置弹窗未就绪(shot1阶段, 已重试)');
    await sleep(1200);
    const dialog1 = await frame.evaluate(readDialogScript);
    res.dialogDefault = dialog1;
    res.shots.shot1 = path.join(SHOTS, `DFHIS-32072_${tag}_shot1_dialog_default.png`);
    await page.screenshot({ path: res.shots.shot1 });
    res.vmBeforeSave = await readVmFields(frame);
    log(`${tag}: shot1 完成 默认勾选=${JSON.stringify(dialog1.days.filter(d => d.checked).map(d => d.label))}`);

    // ============ 8. 勾选第三/七天, 取消第一/四天 → 保存 → shot2 ============
    res.stage = '8_save_shot2';
    // 逐项独立点击: 同一 evaluate 内连点会因 Vue 重渲染替换 input 节点导致部分点击失联
    const setDay = (day, wantChecked) => Promise.race([
      frame.evaluate(([d, w]) => {
        const vis = el => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
        const wrap = Array.from(document.querySelectorAll('.df-dialog__wrapper')).filter(vis).pop();
        if (!wrap) return 'no-wrap';
        const lab = Array.from(wrap.querySelectorAll('label.df-checkbox')).find(l => ((l.querySelector('.df-checkbox__label') || {}).textContent || '').trim() === d);
        if (!lab) return 'no-label';
        const inp = lab.querySelector('input.df-checkbox__original');
        if (!inp) return 'no-input';
        if (inp.checked !== w) inp.click();
        return inp.checked === w ? 'ok' : 'clicked-but-' + inp.checked;
      }, [day, wantChecked]),
      sleep(2000).then(() => 'timeout')
    ]);
    const wantDays = { '第一天': false, '第四天': false, '第三天': true, '第七天': true };
    const toggleLog = [];
    for (const day of Object.keys(wantDays)) {
      const r = await setDay(day, wantDays[day]);
      toggleLog.push(day + ':' + r);
      await sleep(450);
    }
    // 回读校验, 未达目标的天数单项重试一次
    let curState = await frame.evaluate(readDialogScript);
    const checkedDays = () => (curState && curState.days.filter(d => d.checked).map(d => d.label)) || [];
    for (const day of Object.keys(wantDays)) {
      const nowChecked = checkedDays().includes(day);
      if (nowChecked !== wantDays[day]) {
        const r2 = await setDay(day, wantDays[day]);
        toggleLog.push(day + ':retry:' + r2);
        await sleep(450);
        curState = await frame.evaluate(readDialogScript);
      }
    }
    res.toggled = { log: toggleLog, finalChecked: checkedDays() };
    if (JSON.stringify(checkedDays().sort()) !== JSON.stringify(['第三天', '第七天'].sort())) {
      throw new Error('勾选切换未达预期, 当前=' + JSON.stringify(checkedDays()) + ' log=' + toggleLog.join('|'));
    }
    const saved = await frame.evaluate(() => {
      const wrap = Array.from(document.querySelectorAll('.df-dialog__wrapper')).filter(w => w.getClientRects().length > 0 && getComputedStyle(w).display !== 'none').pop();
      if (!wrap) return false;
      const btn = Array.from(wrap.querySelectorAll('button')).find(b => b.textContent.trim() === '保存' && b.getClientRects().length > 0);
      if (btn) { btn.click(); return true; }
      return false;
    });
    if (!saved) throw new Error('保存按钮未找到');
    await sleep(2500);
    // 弹窗是否已关(校验失败会保留弹窗并出警告)
    const stillOpen = await frame.evaluate(() => Array.from(document.querySelectorAll('.df-dialog__wrapper')).some(w => w.getClientRects().length > 0 && getComputedStyle(w).display !== 'none'));
    const warnMsg = await frame.evaluate(() => {
      const m = (document.body.innerText.match(/该频次要求[^\n]*/) || [])[0];
      return m || null;
    });
    res.saveDialogClosed = !stillOpen;
    res.saveWarnMsg = warnMsg;
    res.vmAfterSave = await readVmFields(frame);
    res.shots.shot2 = path.join(SHOTS, `DFHIS-32072_${tag}_shot2_after_save.png`);
    await page.screenshot({ path: res.shots.shot2 });
    if (stillOpen) throw new Error('保存后弹窗未关闭(校验被拦?): ' + (warnMsg || '无警告文本'));
    log(`${tag}: shot2 完成 保存后pinCiZhiXingRq=${JSON.stringify(res.vmAfterSave)}`);

    // ============ 9. 重开弹窗 → shot3 + 勾选JSON ============
    res.stage = '9_reopen_shot3';
    if (!(await clickPinCiIcon(frame))) throw new Error('重开: 频次设置图标点击失败');
    const st3 = await waitDialogReady(frame, 15000);
    if (!st3) throw new Error('重开: 弹窗未就绪(shot3阶段)');
    await sleep(1500); // initPinCiData 回包后再读, 防读旧DOM
    const dialog3 = await frame.evaluate(readDialogScript);
    res.dialogReopen = dialog3;
    res.shots.shot3 = path.join(SHOTS, `DFHIS-32072_${tag}_shot3_dialog_reopen.png`);
    await page.screenshot({ path: res.shots.shot3 });
    res.vmAfterReopen = await readVmFields(frame);
    log(`${tag}: shot3 完成 重开勾选=${JSON.stringify(dialog3.days.filter(d => d.checked).map(d => d.label))}`);

    res.ok = true;
    res.totalSec = ((Date.now() - t0) / 1000).toFixed(0);
  } catch (e) {
    await fail(res.stage || 'unknown', e);
    log(`${tag}: 失败 @${res.failedAt}: ${res.error}`);
  } finally {
    if (browser) try { await browser.close(); } catch (e) {}
  }
  delete res._page;
  return res;
}

(async () => {
  process.on('unhandledRejection', e => log('unhandledRejection(已忽略):', String(e).slice(0, 150)));
  const out = { headless: HEADLESS, devServer: 'http://localhost:8031', A: null, B: null };
  out.A = await runMode('A');
  out.B = await runMode('B');
  fs.writeFileSync(path.join(REQ, 'e2e', 'results.json'), JSON.stringify(out, null, 2));
  // ===== 差分判读 =====
  const pick = r => r && r.dialogReopen ? r.dialogReopen.days.filter(d => d.checked).map(d => d.label) : null;
  const summary = {
    modeA_reopenChecked: pick(out.A),
    modeA_reopenEqualsDefault: out.A && out.A.dialogDefault && out.A.dialogReopen
      ? JSON.stringify(out.A.dialogDefault.days.filter(d => d.checked).map(d => d.label)) === JSON.stringify(pick(out.A)) : null,
    modeB_reopenChecked: pick(out.B),
    modeB_pinCiZhiXingRq: out.B && out.B.vmAfterSave ? out.B.vmAfterSave.pinCiZhiXingRq : null,
    modeB_newZhiXingRq: out.B && out.B.vmAfterSave ? out.B.vmAfterSave.newZhiXingRq : null,
    A_ok: out.A && out.A.ok, B_ok: out.B && out.B.ok
  };
  fs.writeFileSync(path.join(REQ, 'e2e', 'summary.json'), JSON.stringify(summary, null, 2));
  console.log('=====SUMMARY=====');
  console.log(JSON.stringify(summary, null, 2));
})().catch(e => { console.error('FATAL', e); process.exit(1); });
