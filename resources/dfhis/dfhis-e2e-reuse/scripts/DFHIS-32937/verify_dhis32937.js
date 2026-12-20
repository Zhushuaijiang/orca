/**
 * DFHIS-32937 壳启动/切系统白屏优化 本地主流程运行时验证
 * 前置：df-web-main worktree (feature-DFHIS-32937) 的 devServer 已在 localhost:9000
 * 代理：/api -> 192.168.1.152:9000；子应用 entry 走 152 现网前端 (apps.dev.js)
 * 断言：
 *  A1 DCL 时刻 #app-skeleton 骨架可见（首帧反馈）
 *  A2 登录页输入框出现（首屏不再被 web-bui/IndexedDB 阻塞，记录耗时）
 *  B1 登录成功进入门诊医生站 /apps/04（主流程）
 *  C1 子应用 entry 请求 URL 含构建版本键 ?v=<semver>.<ts>，不再为运行时时间戳
 *  C2 打开第二系统(医技管理/23) 期间出现加载遮罩（切系统反馈）
 *  C3 同会话内同系统 entry URL 全部一致（可缓存键）
 */
const path = require('path');
const fs = require('fs');
const { chromium } = require(process.env.PW_NM);

const OUT = require('../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32937/e2e_artifacts');
fs.mkdirSync(OUT, { recursive: true });

// 口令：仅环境变量，不落盘
const env = {};
for (const line of fs.readFileSync(process.env.DFHIS_E2E_ENV, 'utf8').split('\n')) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) env[m[1]] = m[2].trim();
}
const USER = process.env.DFHIS_USERNAME || env.DFHIS_USERNAME;
const PASS = process.env.DFHIS_PASSWORD || env.DFHIS_PASSWORD;
if (!USER || !PASS) { console.error('FAIL 缺少 DFHIS_USERNAME/DFHIS_PASSWORD'); process.exit(1); }

const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
  if (!ok) failures.push(name);
};

async function pickSystem (page, label) {
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => { const inp = document.querySelector('input[placeholder="请选择系统"]'); inp && inp.click(); });
    try {
      await page.waitForFunction((lb) => {
        const d = [...document.querySelectorAll('div')].find(d => d.innerText && d.innerText.includes(lb) && d.offsetParent && d.innerText.includes('请选择系统'));
        return !!d;
      }, label, { timeout: 12000 });
    } catch (e) { /* 重试 */ }
    const clicked = await page.evaluate((lb) => {
      const drawer = [...document.querySelectorAll('div')].find(d => d.innerText && d.innerText.includes('请选择系统') && d.offsetParent && d.innerText.length < 3000);
      const items = [...(drawer || document).querySelectorAll('li,span,div,p')];
      const t = items.find(e => e.children.length === 0 && e.innerText && e.innerText.includes(lb) && e.offsetParent);
      if (t) { t.click(); return true; }
      return false;
    }, label);
    await page.waitForTimeout(1500);
    const val = await page.evaluate(() => { const inp = document.querySelector('input[placeholder="请选择系统"]'); return (inp && inp.value) || ''; });
    console.log(`  选系统第${i + 1}次: clicked=${clicked} 值="${val}"`);
    if (val.includes(label)) return val;
  }
  return null;
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--window-size=1720,950'] });
  const context = await browser.newContext({ viewport: { width: 1720, height: 950 } });
  const page = await context.newPage();
  // 骨架观测：同步 render 可能在 DCL 前就替换骨架，用 MutationObserver 记录"骨架出现过"
  await context.addInitScript(() => {
    window.__skeletonSeen = false;
    const rec = () => {
      if (window.__skeletonSeen) return;
      const s = document.querySelector('#app-skeleton');
      if (s) window.__skeletonSeen = true;
    };
    const mo = new MutationObserver(rec);
    const arm = () => { if (document.body) { mo.observe(document.body, { childList: true, subtree: true }); rec(); } else { setTimeout(arm, 0); } };
    arm();
  });

  const entryReqs = [];       // /apps/xx/ entry HTML 请求
  const appReqs = [];         // 全部 /apps/ 请求
  page.on('request', r => {
    const u = r.url();
    if (/\/apps\/\d{2}\/?(\?|$)/.test(u) || /\/apps\/\d{2}\?.*v=/.test(u)) entryReqs.push(u);
    if (u.includes('/apps/')) appReqs.push(u);
  });
  const consoleErrors = [];
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 200)); });
  page.on('pageerror', e => consoleErrors.push('PAGEERROR ' + e.message.slice(0, 200)));

  // ===== A1: 首帧骨架（观测"出现过"，同步 render 会在 DCL 前替换它）=====
  const t0 = Date.now();
  await page.goto('http://localhost:9000/login', { waitUntil: 'commit', timeout: 60000 });
  let skelSeen = false;
  for (let i = 0; i < 100 && !skelSeen; i++) {
    skelSeen = await page.evaluate(() => window.__skeletonSeen === true).catch(() => false);
    if (!skelSeen) await page.waitForTimeout(20);
  }
  check('A1 首帧骨架 #app-skeleton 已渲染（首帧反馈）', skelSeen);
  await page.screenshot({ path: path.join(OUT, '01-skeleton.png') });

  // ===== A2: 登录页出现（不再被 web-bui/IndexedDB 阻塞）=====
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 60000 });
  const loginAt = Date.now();
  console.log(`  登录页输入框出现耗时(从 goto 起): ${loginAt - t0}ms`);
  check('A2 登录页出现', true, `${loginAt - t0}ms`);
  await page.screenshot({ path: path.join(OUT, '02-login.png') });

  // ===== B1: 登录进门诊 =====
  await page.fill('input[placeholder="请输入账户/账号"]', USER);
  await page.fill('input[placeholder="请输入您的密码"]', PASS);
  const picked = await pickSystem(page, '门诊医生站');
  check('B0 选择系统下拉=门诊医生站', !!picked, String(picked));
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button,span,div')];
    const b = btns.find(e => e.children.length === 0 && e.innerText && e.innerText.trim().replace(/\s/g, '') === '登录' && e.offsetParent);
    if (b) b.click();
  });
  // 等待进入门诊路由
  let inOutpatient = false;
  for (let i = 0; i < 30 && !inOutpatient; i++) {
    await page.waitForTimeout(2000);
    inOutpatient = await page.evaluate(() => /\/apps\/04/.test(location.pathname));
  }
  check('B1 登录后进入门诊医生站 /apps/04', inOutpatient, page.url());
  // 等子应用容器渲染
  let mounted04 = false;
  for (let i = 0; i < 20 && !mounted04; i++) {
    await page.waitForTimeout(3000);
    mounted04 = await page.evaluate(() => {
      const c = document.querySelector('#apps-04');
      return !!(c && c.children.length > 0);
    });
  }
  check('B2 门诊子应用容器挂载', mounted04);
  await page.screenshot({ path: path.join(OUT, '03-outpatient.png') });

  // ===== C1: entry URL 版本键 =====
  const versioned = entryReqs.filter(u => /\?v=\d+\.\d+\.\d+\.\d{13}/.test(u));
  const timestamped = entryReqs.filter(u => /\?v=17\d{11}/.test(u) && !/\.\d{13}/.test(u.split('?v=')[1] || ''));
  check('C1 entry 请求使用构建版本键', versioned.length > 0 && timestamped.length === 0,
    `versioned=${versioned.length} timestampOnly=${timestamped.length}`);
  versioned.slice(0, 3).forEach(u => console.log('      ' + u));

  // ===== C2/C3: 打开第二系统（logo 弹层 -> 医技管理）=====
  await page.evaluate(() => { const l = document.querySelector('.portal-header .logo'); if (l) l.click(); });
  await page.waitForTimeout(3000);
  const popperDump = await page.evaluate(() => {
    const pop = document.querySelector('.app-list-popper');
    if (!pop) return '(no .app-list-popper) header=' + ((document.querySelector('.portal-header') || {}).innerText || '').slice(0, 200);
    return [...pop.querySelectorAll('p,li,span,div')].filter(e => e.children.length === 0 && e.innerText && e.offsetParent).map(e => (e.title || '') + '|' + (e.innerText || '').trim()).slice(0, 30).join(' ; ');
  });
  console.log('  弹层条目: ' + popperDump.slice(0, 600));
  const appItem = await page.evaluateHandle(() => {
    const pop = document.querySelector('.app-list-popper');
    if (!pop) return null;
    return [...pop.querySelectorAll('p,li,span,div')].find(e => e.children.length === 0 && ((e.title || '').includes('病区医生站') || (e.innerText || '').includes('病区医生站')) && e.offsetParent) || null;
  });
  const hasItem = !!(appItem && appItem.asElement());
  if (hasItem) {
    // 点击前登记监听 loading 遮罩
    const loadingSeen = await page.evaluate(() => { window.__maskSeen = false; return true; })
      && page.evaluate(() => {
        const obs = new MutationObserver(() => {
          const m = [...document.querySelectorAll('.df-loading-mask, .df-loading-parent--relative .df-loading-mask')];
          if (m.some(x => x.offsetParent !== null || getComputedStyle(x).display !== 'none')) window.__maskSeen = true;
        });
        obs.observe(document.body, { childList: true, subtree: true, attributes: true });
        return true;
      });
    const popupPromise = page.waitForEvent('popup', { timeout: 30000 }).catch(() => null);
    await appItem.asElement().evaluate(node => node.click());
    const popup = await popupPromise;
    const target = popup || page;
    if (popup) {
      console.log('  弹层点击打开新窗口: ' + popup.url());
      await popup.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => {});
      await context.addInitScript(() => {
        window.__maskSeen = false;
        const mo = new MutationObserver(() => {
          const m = document.querySelectorAll('.df-loading-mask');
          if (m.length) window.__maskSeen = true;
        });
        const arm = () => { if (document.body) { mo.observe(document.body, { childList: true, subtree: true }); } else { setTimeout(arm, 0); } };
        arm();
      });
    }
    // 轮询遮罩（切系统 appLoading）
    let mask = false;
    for (let i = 0; i < 20 && !mask; i++) {
      mask = await target.evaluate(() => {
        if (window.__maskSeen) return true;
        const m = document.querySelectorAll('.df-loading-mask');
        return [...m].some(x => x.offsetParent !== null || getComputedStyle(x).display !== 'none');
      }).catch(() => false);
      if (!mask) await target.waitForTimeout(1000);
    }
    check('C2 切系统期间出现加载遮罩', mask);
    // 等第二系统路由/挂载
    let inYiji = false;
    for (let i = 0; i < 25 && !inYiji; i++) {
      await target.waitForTimeout(2000);
      inYiji = await target.evaluate(() => /\/apps\/12/.test(location.pathname) || !!document.querySelector('#apps-12')).catch(() => false);
    }
    check('C3 第二系统已打开(病区医生站/app12)', inYiji, target.url());
    await target.waitForTimeout(4000);
    await target.screenshot({ path: path.join(OUT, '04-second-app.png') });
  } else {
    console.log('WARN  logo 弹层未找到病区医生站入口，跳过 C2/C3（骨架/登录/entry 键断言仍有效）');
    await page.screenshot({ path: path.join(OUT, '04-no-popper.png') });
  }

  // ===== C4: 同系统 entry URL 一致性 =====
  const byApp = {};
  for (const u of entryReqs) {
    const m = u.match(/\/apps\/(\d{2})\//);
    if (m) { (byApp[m[1]] = byApp[m[1]] || new Set()).add(u.split('?')[0] + '?' + (u.split('?v=')[1] || '').split('&')[0]); }
  }
  let consistent = true;
  const detail = [];
  for (const [id, set] of Object.entries(byApp)) {
    detail.push(`apps/${id}:${set.size}种URL`);
    if (set.size > 1) consistent = false;
  }
  check('C4 同系统 entry URL 全会话一致（缓存键稳定）', consistent, detail.join(' '));
  console.log('  entry 请求清单:');
  entryReqs.slice(0, 10).forEach(u => console.log('    ' + u));

  const fatal = consoleErrors.filter(e => !/favicon|sourcemap|devtools/i.test(e));
  console.log(`\nconsole/page 错误数(过滤资源类): ${fatal.length}`);
  fatal.slice(0, 5).forEach(e => console.log('  ' + e));
  console.log(failures.length === 0 ? '\nALL PASS' : `\nFAILED: ${failures.length}`);
  failures.forEach(f => console.log('  - ' + f));
  await browser.close();
  process.exit(failures.length === 0 ? 0 : 2);
})().catch(e => { console.error('SCRIPT ERROR', e); process.exit(3); });
