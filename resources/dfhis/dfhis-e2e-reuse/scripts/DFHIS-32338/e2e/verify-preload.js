const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const params = {};
for (const l of fs.readFileSync(path.join(__dirname, '.152params.txt'), 'utf8').split('\n')) {
  const i = l.indexOf('|');
  if (i > 0) params[l.slice(0, i).trim()] = l.slice(i + 1).trim();
}
const cred = params['公用_万能密码'];
if (!cred) { console.error('缺少万能密码参数'); process.exit(1); }

const isApp10 = u => /localhost:8028|\/apps\/10\//.test(u);
const isDoubleSlash = u => u.includes('//static/');
const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
  if (!ok) failures.push(name);
};
const dumpIframes = page => page.evaluate(() => [...document.querySelectorAll('iframe')].map(f => { const r = f.getBoundingClientRect(); return { id: f.id, src: (f.src || '').slice(0, 50), w: Math.round(r.width), h: Math.round(r.height) }; }));

async function pickSystem (page) {
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => document.querySelector('input[placeholder="请选择系统"]').click());
    try {
      await page.waitForFunction(() => {
        const d = [...document.querySelectorAll('div')].find(d => d.innerText && d.innerText.includes('门诊医生站') && d.offsetParent && d.innerText.includes('请选择系统'));
        return !!d;
      }, { timeout: 12000 });
    } catch (e) { /* 下轮重试 */ }
    const clicked = await page.evaluate(() => {
      const drawer = [...document.querySelectorAll('div')].find(d => d.innerText && d.innerText.includes('请选择系统') && d.offsetParent && d.innerText.length < 3000);
      const items = [...(drawer || document).querySelectorAll('li,span,div,p')];
      const t = items.find(e => e.children.length === 0 && e.innerText && /040101|门诊医生站/.test(e.innerText.trim()) && e.offsetParent);
      if (t) { t.click(); return true; }
      return false;
    });
    await page.waitForTimeout(2000);
    const val = await page.evaluate(() => {
      const inp = document.querySelector('input[placeholder="请选择系统"]');
      return (inp && (inp.value || '')) || '';
    });
    console.log(`  第${i + 1}次尝试: clicked=${clicked} 值="${val}"`);
    if (val.includes('门诊医生站') || clicked) return val || '(已点击)';
  }
  return null;
}

async function login (page) {
  await page.goto('http://localhost:9000/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 });
  await page.waitForTimeout(3000);
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA');
  await page.fill('input[placeholder="请输入您的密码"]', cred);
  console.log('选择系统: ' + (await pickSystem(page)));
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button,span,div')];
    const b = btns.find(e => e.children.length === 0 && e.innerText && e.innerText.trim().replace(/\s/g, '') === '登录' && e.offsetParent);
    if (b) b.click();
  });
  await page.waitForTimeout(25000);
  console.log('登录后 URL: ' + page.url());
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--window-size=1720,950'] });
  const context = await browser.newContext({ viewport: { width: 1720, height: 950 } });
  await context.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test');
    sessionStorage.setItem('df-web-zhuyuanysz', '//192.168.1.152:8015/apps/10/');
    sessionStorage.setItem('df-web-zhuyuanhsz', '/apps-152/apps/12/');
    sessionStorage.setItem('df-web-menzhenysz', '//localhost:8022');
  });
  const page = await context.newPage();
  const requests = [];
  const consoleErrors = [];
  page.on('request', r => requests.push(r.url()));
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)); });
  page.on('pageerror', e => consoleErrors.push('PAGEERROR ' + e.message.slice(0, 300)));

  // ===== 场景A：门诊系统登录 + 常驻=0（模拟东昉门诊场景）=====
  await page.route('**/gy-jichufw/canShuXxWh/getList*', async route => {
    const body = route.request().postData() || '';
    if (!body.includes('公用_住院医生站常驻')) return route.continue();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ businessStackTraces: null, exceptionContent: null, exceptionPosition: null, returnCode: 1, returnData: [{ canShuId: '公用_住院医生站常驻', canShuZhi: '0', defaultValue: '0', dtoState: 'UnChange', openTrack: false, originalValues: {}, yingYongId: '00' }], returnMessage: '请求成功' })
    });
  });
  await login(page);
  await page.screenshot({ path: 'v03-after-login.png' });
  await page.waitForTimeout(8000); // 空闲窗口 > idleDelay 3s
  const a1 = requests.filter(isApp10);
  check('A1 门诊会话空闲 8s 后 /apps/10 及 :8028 请求数=0（AC-001）', a1.length === 0, `n=${a1.length}`);
  a1.slice(0, 8).forEach(u => console.log('      ' + u));
  check('A2 无 //static/ 双斜杠请求（AC-002）', requests.filter(isDoubleSlash).length === 0, `n=${requests.filter(isDoubleSlash).length}`);
  console.log('A 期 iframe: ' + JSON.stringify(await dumpIframes(page)));
  await page.screenshot({ path: 'v04-idle-no-preload.png' });

  // ===== 场景B：logo 弹层悬停意图预加载 + 点击进入住院挂载 =====
  for (let i = 0; i < 3; i++) {
    const has = await page.evaluate(() => !!document.querySelector('.df-dialog__wrapper') && [...document.querySelectorAll('.df-dialog__wrapper')].some(d => d.offsetParent));
    if (!has) break;
    await page.evaluate(() => {
      const dw = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.offsetParent);
      if (!dw) return;
      const cancel = [...dw.querySelectorAll('button,span,div')].find(e => e.children.length === 0 && e.innerText && (e.innerText.trim() === '取消' || e.innerText.trim() === '×') && e.offsetParent);
      if (cancel) cancel.click();
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    await page.waitForTimeout(1500);
  }
  await page.evaluate(() => { const l = document.querySelector('.portal-header .logo'); if (l) l.click(); });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: 'v05-app-popover.png' });
  const appItem = await page.evaluateHandle(() => {
    const pop = document.querySelector('.app-list-popper');
    if (!pop) return null;
    return [...pop.querySelectorAll('p')].find(p => p.title === '病区医生站' || (p.innerText || '').includes('病区医生站')) || null;
  });
  if (appItem && appItem.asElement()) {
    const el = appItem.asElement();
    await el.evaluate(node => node.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    await page.waitForTimeout(6000);
    const b1 = requests.filter(isApp10);
    const framesB = await dumpIframes(page);
    check('B1 悬停病区医生站触发意图预加载（FR-003/AC-005）', b1.length > 0, `请求数=${b1.length}`);
    b1.slice(0, 4).forEach(u => console.log('      ' + u));
    console.log('B1 iframe: ' + JSON.stringify(framesB));
    const popupPromise = page.waitForEvent('popup', { timeout: 20000 }).catch(() => null);
    await el.evaluate(node => node.click());
    const popup = await popupPromise;
    if (popup) {
      await popup.waitForTimeout(25000);
      console.log('住院窗口 URL: ' + popup.url());
      // 等待 app12 qiankun 容器渲染
      let mounted = false;
      for (let i = 0; i < 8 && !mounted; i++) {
        mounted = await popup.evaluate(() => {
          const c = document.querySelector('#apps-12, [id^="apps-"]');
          return !!(c && c.children.length > 0 && !document.body.innerText.includes('died in status'));
        });
        if (!mounted) await popup.waitForTimeout(5000);
      }
      // 科室弹窗（出现则选择并确认）
      for (let i = 0; i < 6; i++) {
        const dept = await popup.evaluate(() => {
          const dw = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.offsetParent);
          if (!dw) return null;
          const items = [...dw.querySelectorAll('li,span,div,p')];
          const t = items.find(e => e.children.length === 0 && e.innerText && /科室|病区/.test(e.innerText.trim()) && e.innerText.trim().length < 12 && e.offsetParent);
          if (t) { t.click(); return t.innerText.trim(); }
          return 'dialog-no-item';
        });
        if (dept === null) break;
        if (dept && dept !== 'dialog-no-item') {
          console.log('选择科室: ' + dept);
          await popup.waitForTimeout(800);
          await popup.evaluate(() => {
            const dw = [...document.querySelectorAll('.df-dialog__wrapper')].find(d => d.offsetParent);
            if (!dw) return;
            const b = [...dw.querySelectorAll('button,span,div')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '确定' && e.offsetParent);
            if (b) b.click();
          });
          await popup.waitForTimeout(6000);
        } else {
          await popup.waitForTimeout(4000);
        }
      }
      await popup.waitForTimeout(8000);
      const b2 = await popup.evaluate(() => {
        const c = document.querySelector('#apps-12, [id^="apps-"]');
        return {
          container: !!c,
          children: c ? c.children.length : 0,
          hasDied: document.body.innerText.includes('died in status'),
          header: (document.querySelector('.portal-header') || {}).innerText ? document.querySelector('.portal-header').innerText.slice(0, 60) : ''
        };
      });
      await popup.screenshot({ path: 'v06-zyysz-mounted.png' });
      check('B2 住院医生站（app12 医生站模式）挂载（AC-003）', b2.container && b2.children > 0 && !b2.hasDied, JSON.stringify(b2));
      } else {
      await page.waitForTimeout(15000);
      const framesC = await dumpIframes(page);
      const visible10 = framesC.find(f => /8028/.test(f.src) && f.w > 300 && f.h > 300);
      await page.screenshot({ path: 'v06-zyysz-mounted.png' });
      check('B2 住院医生站 iframe 挂载且可见（AC-003，当前页）', !!visible10, JSON.stringify(framesC));
    }
  } else {
    console.log('SKIP B（应用弹层未找到病区医生站）');
    check('B0 应用弹层包含病区医生站入口', false, '未找到');
  }

  // ===== 场景C：152 真实参数（常驻=1）常驻渲染保留且只加载一次 =====
  const context2 = await browser.newContext({ viewport: { width: 1720, height: 950 } });
  await context2.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test');
    sessionStorage.setItem('df-web-zhuyuanysz', '//192.168.1.152:8015/apps/10/');
    sessionStorage.setItem('df-web-zhuyuanhsz', '/apps-152/apps/12/');
    sessionStorage.setItem('df-web-menzhenysz', '//localhost:8022');
  });
  const page2 = await context2.newPage();
  const reqC = [];
  page2.on('request', r => reqC.push(r.url()));
  await login(page2);
  await page2.waitForTimeout(12000);
  const cEntry = reqC.filter(isApp10).filter(u => /8028\/?(\?|$)|apps\/10\/?(\?|$)/.test(u));
  const framesD = await dumpIframes(page2);
  const hiddenC = framesD.some(f => (f.id || '').includes('preload'));
  await page2.screenshot({ path: 'v07-changzhu-real.png' });
  check('C1 常驻=1 时住院 entry 文档仅加载 1 次（常驻渲染保留）', cEntry.length === 1, `entry n=${cEntry.length}`);
  check('C2 常驻=1 无隐藏预加载 iframe（FR-002）', hiddenC === false, JSON.stringify(framesD));
  check('C3 常驻=1 无 //static/ 双斜杠请求（AC-002）', reqC.filter(isDoubleSlash).length === 0, `n=${reqC.filter(isDoubleSlash).length}`);

  fs.writeFileSync('console-errors.txt', consoleErrors.slice(0, 20).join('\n'));
  await browser.close();
  console.log(failures.length === 0 ? '\n== 全部断言通过 ==' : '\n== 失败断言: ' + failures.join(' | '));
  process.exit(failures.length === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(1); });
