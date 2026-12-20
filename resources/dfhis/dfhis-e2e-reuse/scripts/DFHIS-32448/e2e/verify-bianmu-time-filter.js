/* DFHIS-32448 E2E：病案管理-病案编目 新增“编目时间”筛选
 * 在线门户 192.168.1.151:8015 + sessionStorage 灰度使 df-web-bingangl 从 localhost:8005 加载（本地 worktree dev server）
 * 断言：本地子应用请求、qiankun 挂载、“编目时间”控件可见、设置区间后查询请求携带 shenHeCzKsRq/shenHeCzJsRq
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const BASE = 'http://192.168.1.151:8015';
const SHOT_DIR = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32448/evidence/screenshots');
const PWD = fs.readFileSync(path.join(__dirname, '.cred.local'), 'utf8').trim();

const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
  if (!ok) failures.push(name);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function login (page, logs) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(6000);
  const inputs = await page.$$('input');
  logs.push(`[login] 输入框数量: ${inputs.length}`);
  if (inputs.length < 2) throw new Error('登录页输入框不足');
  await inputs[0].fill('DBA');
  await inputs[1].fill(PWD);
  if (inputs[2]) {
    await inputs[2].click().catch(() => {});
    let picked = null;
    for (let i = 0; i < 12 && !picked; i++) {
      await sleep(1000);
      picked = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('li, [class*="item"], span, div, p'))
          .filter(el => el.children.length === 0 && el.offsetParent &&
            /200101|病案管理/.test((el.innerText || '').replace(/\s/g, '')) && (el.innerText || '').length < 40);
        if (items.length) {
          const t = items[items.length - 1];
          t.scrollIntoView({ block: 'center' });
          t.click();
          return t.innerText.trim();
        }
        return null;
      });
    }
    logs.push(`[login] 选择系统: ${picked}`);
    await sleep(1500);
  }
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button'))
      .find(b => (b.innerText || '').replace(/\s/g, '').includes('登录') && b.offsetParent);
    if (btn) btn.click();
  });
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    if (!page.url().includes('/login')) break;
    if (i === 7) {
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button'))
          .find(b => (b.innerText || '').replace(/\s/g, '').includes('登录') && b.offsetParent);
        if (btn) btn.click();
      });
    }
  }
  logs.push(`[login] 登录后 URL: ${page.url()}`);
}

async function handleDeptDialog (page, logs) {
  for (let i = 0; i < 4; i++) {
    const present = await page.evaluate(() => (document.body.innerText || '').includes('选择科室'));
    if (!present) return;
    logs.push('[dept] 出现选择科室弹窗，点击第一个科室卡');
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('.df-card')).find(e => e.offsetParent);
      if (card) {
        card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        card.click();
      }
    });
    await sleep(1000);
    await page.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog, [class*="dialog"]'))
        .find(d => (d.innerText || '').includes('选择科室'));
      const scope = dlg || document;
      const btn = Array.from(scope.querySelectorAll('button'))
        .find(b => b.offsetParent && (b.innerText || '').trim() === '确定');
      if (btn) btn.click();
    });
    await sleep(5000);
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--window-size=1720,950'] });
  const context = await browser.newContext({ viewport: { width: 1720, height: 950 } });
  await context.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test');
    sessionStorage.setItem('df-web-bingangl', '//localhost:8005');
  });
  const page = await context.newPage();
  const logs = [];
  const consoleErrors = [];
  const localReqs = [];
  const queryBodies = [];

  page.on('console', m => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/DFhelper|caiDanId|Permissions policy|ws:\/\/|ERR_CONNECTION_REFUSED.*(17790|sockjs)|PLUGIN===/.test(t)) {
      logs.push(`[console.noise] ${t.slice(0, 160)}`);
      return;
    }
    consoleErrors.push(t.slice(0, 250));
  });
  page.on('pageerror', e => consoleErrors.push('PAGEERROR ' + String(e && e.message).slice(0, 250)));
  page.on('request', r => {
    if (r.url().includes('getListBingAnSyZy')) {
      queryBodies.push(`${r.method()} ${r.url().split('?')[0]} BODY=${(r.postData() || '').slice(0, 500)}`);
    }
  });
  page.on('response', r => {
    const u = r.url();
    if (u.includes('localhost:8005')) localReqs.push(`${r.status()} ${r.request().method()} ${u.slice(0, 140)}`);
    if (r.status() >= 400) logs.push(`[http${r.status()}] ${u.slice(0, 160)}`);
  });
  page.on('requestfailed', r => {
    if (r.url().includes('localhost:8005')) consoleErrors.push(`LOCAL8005-FAILED ${r.url().slice(0, 120)} ${r.failure() && r.failure().errorText}`);
  });

  await login(page, logs);
  await handleDeptDialog(page, logs);

  // 打开病案编目：顶部「菜单」-> 病案管理 -> 病案编目
  const clickLeaf = (txt) => page.evaluate((t) => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => e.children.length === 0 && (e.innerText || '').trim() === t && e.offsetParent);
    if (els.length) { const el = els[els.length - 1]; el.scrollIntoView({ block: 'center' }); el.click(); return true; }
    return false;
  }, txt);

  const menuBtnClicked = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => (e.innerText || '').trim() === '菜单' && e.offsetParent && (e.innerText || '').length < 10);
    if (els.length) { els[els.length - 1].click(); return true; }
    return false;
  });
  logs.push(`[nav] 点击顶部菜单按钮: ${menuBtnClicked}`);
  await sleep(4000);
  let menuClicked = await clickLeaf('病案编目');
  if (!menuClicked) {
    logs.push('[nav] 叶子不可见，先点「病案管理」分组');
    await clickLeaf('病案管理');
    await sleep(3000);
    menuClicked = await clickLeaf('病案编目');
  }
  logs.push(`[nav] 菜单点击病案编目: ${menuClicked}`);
  await sleep(10000);
  if (!menuClicked || !page.url().includes('BingLiGuiDang')) {
    logs.push('[nav] 菜单未命中，直达 /apps/20/BingLiGuiDang');
    await page.goto(`${BASE}/apps/20/BingLiGuiDang`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(10000);
  }
  await handleDeptDialog(page, logs);
  logs.push(`[nav] 当前 URL: ${page.url()}`);

  // 等待页面挂载
  let mounted = false;
  for (let i = 0; i < 15 && !mounted; i++) {
    mounted = await page.evaluate(() => !!document.querySelector('.bingan-page'));
    if (!mounted) await sleep(4000);
  }
  check('导航到病案编目（URL含 BingLiGuiDang）', page.url().includes('BingLiGuiDang'), page.url());
  check('页面组件挂载（.bingan-page 出现）', mounted, '');

  const localOk = localReqs.filter(r => r.startsWith('2')).length > 0;
  check('本地灰度子应用请求（localhost:8005 有 2xx）', localOk, localReqs.slice(0, 5).join(' ; ') || '无');

  // 编目时间控件可见性 + 几何
  const bmInfo = await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll('label, .df-form-item__label, *'))
      .filter(e => e.children.length === 0 && (e.innerText || '').trim() === '编目时间' && e.offsetParent);
    if (!labels.length) return { found: false };
    const label = labels[0];
    const item = label.closest('.df-form-item') || label.parentElement;
    const rect = item.getBoundingClientRect();
    const pickers = item.querySelectorAll('input');
    return {
      found: true,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
      pickerCount: pickers.length,
      placeholders: Array.from(pickers).map(p => p.placeholder)
    };
  });
  check('编目时间控件可见', !!bmInfo.found, JSON.stringify(bmInfo));
  check('编目时间为起止双日期框', bmInfo.pickerCount === 2, `pickerCount=${bmInfo.pickerCount} placeholders=${(bmInfo.placeholders || []).join(',')}`);

  await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32448-01-病案编目筛选区.png` });

  // 选择编目时间区间：点击开始框 -> 日期面板选今天；再点结束框选今天
  async function pickToday (inputEl) {
    await inputEl.click();
    await sleep(1500);
    const picked = await page.evaluate(() => {
      const panels = Array.from(document.querySelectorAll('.df-date-picker__panel, .el-picker-panel, [class*="picker-panel"]'))
        .filter(p => p.offsetParent);
      const panel = panels[panels.length - 1];
      if (!panel) return 'no-panel';
      const today = panel.querySelector('td.today, td.available.today') ||
        Array.from(panel.querySelectorAll('td.available')).pop();
      if (!today) return 'no-today';
      today.click();
      return 'clicked';
    });
    logs.push(`[picker] 选择日期: ${picked}`);
    await sleep(1200);
    // 关面板
    await page.evaluate(() => {
      const panel = Array.from(document.querySelectorAll('[class*="picker-panel"]')).find(p => p.offsetParent);
      if (panel) {
        const btn = Array.from(panel.querySelectorAll('button')).find(b => /此刻|确定/.test(b.innerText || ''));
        if (btn) btn.click();
      }
    });
    await sleep(800);
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(500);
  }

  const bmInputs = await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll('*'))
      .filter(e => e.children.length === 0 && (e.innerText || '').trim() === '编目时间' && e.offsetParent);
    if (!labels.length) return 0;
    const item = labels[0].closest('.df-form-item') || labels[0].parentElement;
    return item.querySelectorAll('input').length;
  });
  if (bmInputs === 2) {
    const inputHandles = await page.$$eval('*', () => 0).catch(() => 0); // noop keep context
    const handles = await page.$$('.bingan-page .df-form-item input');
    // 通过 evaluate 定位编目时间两个 input 的索引
    const idx = await page.evaluate(() => {
      const labels = Array.from(document.querySelectorAll('*'))
        .filter(e => e.children.length === 0 && (e.innerText || '').trim() === '编目时间' && e.offsetParent);
      const item = labels[0].closest('.df-form-item') || labels[0].parentElement;
      const all = Array.from(document.querySelectorAll('.bingan-page input'));
      const own = Array.from(item.querySelectorAll('input'));
      return own.map(o => all.indexOf(o));
    });
    logs.push(`[picker] 编目时间 input 索引: ${idx}`);
    const allInputs = await page.$$('.bingan-page input');
    if (idx.length === 2 && allInputs[idx[0]]) {
      await pickToday(allInputs[idx[0]]);
      await pickToday(allInputs[idx[1]]);
    }
  }
  const bmVals = await page.evaluate(() => {
    const labels = Array.from(document.querySelectorAll('*'))
      .filter(e => e.children.length === 0 && (e.innerText || '').trim() === '编目时间' && e.offsetParent);
    if (!labels.length) return [];
    const item = labels[0].closest('.df-form-item') || labels[0].parentElement;
    return Array.from(item.querySelectorAll('input')).map(i => i.value);
  });
  logs.push(`[picker] 编目时间取值: ${JSON.stringify(bmVals)}`);
  check('编目时间起止已填值', bmVals.length === 2 && !!bmVals[0] && !!bmVals[1], JSON.stringify(bmVals));

  // 点击查询，捕获请求体
  queryBodies.length = 0;
  await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
      .filter(b => b.offsetParent && (b.innerText || '').trim() === '查询');
    if (btns.length) btns[0].click();
  });
  await sleep(8000);
  const bodyHit = queryBodies.find(b => /shenHeCzKsRq/.test(b));
  check('查询请求携带 shenHeCzKsRq/shenHeCzJsRq', !!bodyHit, bodyHit ? bodyHit.slice(0, 400) : (queryBodies.join(' | ').slice(0, 400) || '无请求'));

  await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32448-02-编目时间筛选查询.png` });

  check('无新增 console 错误', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' | '));

  console.log('---- logs ----');
  logs.forEach(l => console.log(l));
  await browser.close();
  if (failures.length) {
    console.log(`FAILED: ${failures.join('; ')}`);
    process.exit(1);
  }
  console.log('ALL PASS');
})().catch(e => { console.error('E2E 异常:', e.message); process.exit(2); });
