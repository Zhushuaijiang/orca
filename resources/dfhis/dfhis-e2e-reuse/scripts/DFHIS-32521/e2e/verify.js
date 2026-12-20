const { chromium } = require('playwright-core');
const fs = require('fs');

const SHOT_DIR = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32521/evidence/screenshots');
const pwdLine = fs.readFileSync('/tmp/dfhis32521_pwd.txt', 'utf8').trim().split('\n')[0];
const PASSWORD = pwdLine.split('|')[2];

const consoleErrors = [];
const pageListRequests = [];

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  page.on('console', m => {
    if (m.type() === 'error') {
      const loc = m.location() || {};
      consoleErrors.push({ text: m.text().slice(0, 500), url: loc.url || '', line: loc.lineNumber });
    }
  });
  page.on('pageerror', e => consoleErrors.push({ text: 'PAGEERROR ' + String(e).slice(0, 500), url: '' }));
  page.on('request', req => {
    if (req.url().includes('yiZhuXm/pageList')) {
      pageListRequests.push({ url: req.url(), postData: req.postData() });
      console.log('[pageList request] url=' + decodeURIComponent(req.url()) + ' body=' + req.postData());
    }
  });
  page.on('response', async res => {
    if (res.url().includes('yiZhuXm/pageList')) {
      try {
        const j = await res.json();
        const rd = j.returnData || j.data || j.result || j;
        const total = rd && (rd.total !== undefined ? rd.total : (rd.pageTotal || (rd.list && rd.list.length)));
        console.log('[pageList response] status=%s total=%s returnCode=%s', res.status(), total, j.returnCode);
      } catch (e) { console.log('[pageList response] status=%s (non-json)', res.status()); }
    }
  });

  // 1. login
  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(5000);
  await page.locator('input[placeholder*="账户"]').first().fill('DBA');
  await page.locator('input[placeholder*="密码"]').first().fill(PASSWORD);
  await page.locator('input[placeholder*="请选择系统"]').first().click();
  await page.waitForTimeout(2000);
  await page.locator('text=模拟医院（分院）').first().click();
  await page.waitForTimeout(1500);
  await page.locator('text=主数据管理系统').first().click();
  await page.waitForTimeout(1000);
  await page.locator('button:has-text("登")').first().click();
  console.log('login clicked');
  await page.waitForTimeout(15000);
  console.log('url after login:', page.url());
  await page.screenshot({ path: SHOT_DIR + '/step-after-login.png' });

  // open the menu panel first
  await page.locator('text=菜单').first().click();
  await page.waitForTimeout(3000);
  await page.screenshot({ path: SHOT_DIR + '/step-menu-panel.png' });
  // 2. navigate menu 基础字典 -> 医嘱项目管理
  const jc = page.locator('text=医嘱项目管理').first();
  if (await jc.count() === 0) {
    console.log('MENU 基础字典 not found, dumping menu texts');
    const menuTexts = await page.evaluate(`(() => {
      const out = [];
      document.querySelectorAll('*').forEach(el => {
        if (el.children.length === 0 && el.offsetParent !== null) {
          const t = (el.textContent || '').trim();
          if (t && t.length < 20) out.push(t);
        }
      });
      return [...new Set(out)].slice(0, 120);
    })()`);
    console.log(JSON.stringify(menuTexts));
    await page.screenshot({ path: SHOT_DIR + '/step-no-menu.png' });
    await browser.close();
    process.exit(2);
  }
  await jc.click();
  console.log('menu clicked, waiting for sub-app mount');
  await page.waitForTimeout(15000);
  await page.screenshot({ path: SHOT_DIR + '/step-after-menu.png' });

  // 3. remove overlays
  await page.evaluate(`(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove());
  })()`);

  // 4. wait for search bar with 医嘱类型 label
  try {
    await page.waitForFunction(`document.body.innerText.includes('医嘱类型') && document.body.innerText.includes('标准编码')`, { timeout: 30000 });
    console.log('search bar rendered');
  } catch (e) {
    console.log('search bar NOT rendered within timeout');
    await page.screenshot({ path: SHOT_DIR + '/step-no-searchbar.png' });
  }
  await page.waitForTimeout(3000);
  await page.evaluate(`(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove());
  })()`);

  // 5. full page screenshot
  await page.screenshot({ path: SHOT_DIR + '/DFHIS-32521-yizhuxm-filter.png', fullPage: true });
  console.log('screenshot 1 saved');

  // 6. DOM assertions
  const domCheck = await page.evaluate(`(() => {
    const items = [...document.querySelectorAll('.df-search-bar-item, [class*="search-bar"] [class*="item"]')];
    const findByLabel = (name) => {
      const els = [...document.querySelectorAll('label, .df-search-bar-item__label, [class*="label"]')];
      const lab = els.find(el => el.textContent.trim() === name && el.offsetParent !== null);
      if (!lab) return null;
      const container = lab.closest('.df-search-bar-item') || lab.parentElement;
      const input = container.querySelector('input');
      if (!input) return { label: name, found: true, noInput: true };
      const cs = getComputedStyle(input);
      const rect = input.getBoundingClientRect();
      return { label: name, found: true, width: parseFloat(cs.width), rectWidth: rect.width, left: rect.left, top: rect.top };
    };
    const mc = findByLabel('名称');
    const bz = findByLabel('标准编码');
    const lx = findByLabel('医嘱类型');
    return {
      mingCheng: mc, biaoZhunBm: bz, yiZhuLx: lx,
      orderOk: mc && bz ? (mc.top < bz.top || (mc.top === bz.top && mc.left < bz.left)) : null,
      widthOk: mc && bz ? mc.rectWidth > bz.rectWidth : null
    };
  })()`);
  console.log('DOM check:', JSON.stringify(domCheck, null, 1));

  // 7. open 医嘱类型 dropdown
  const lxInfo = domCheck.yiZhuLx;
  if (lxInfo && lxInfo.found) {
    const sel = page.locator('xpath=//*[contains(@class,"df-search-bar-item")][.//*[normalize-space(text())="医嘱类型"]]//input').first();
    await sel.scrollIntoViewIfNeeded().catch(() => {});
    await sel.click({ force: true });
    await page.waitForTimeout(2000);
    const opts = await page.evaluate(`(() => {
      const out = [];
      document.querySelectorAll('.el-select-dropdown__item, .df-select-dropdown__item, [class*="select-dropdown__item"]').forEach(el => {
        if (el.offsetParent !== null) out.push(el.textContent.trim());
      });
      return out;
    })()`);
    console.log('dropdown options:', JSON.stringify(opts));
    await page.screenshot({ path: SHOT_DIR + '/DFHIS-32521-yizhulx-dropdown.png' });
    console.log('screenshot 2 saved');

    // 8. select 会诊 or first non-empty option
    const pick = opts.find(o => o.includes('会诊')) || opts.find(o => o && !o.includes('全部')) || opts[0];
    console.log('picking option:', pick);
    if (pick) {
      await page.locator(`xpath=//*[contains(@class,"select-dropdown__item")][contains(normalize-space(.),"${pick}")]`).locator('visible=true').first().click({ force: true });
      await page.waitForTimeout(6000);
      await page.evaluate(`(() => {
        document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal').forEach(el => el.remove());
      })()`);
      await page.screenshot({ path: SHOT_DIR + '/DFHIS-32521-yizhuxm-query.png', fullPage: true });
      console.log('screenshot 3 saved');
    }
  } else {
    console.log('医嘱类型 select NOT found - skipping dropdown steps');
  }

  // 9. console errors from zhushujugl
  const zsErrors = consoleErrors.filter(e => (e.url || '').includes('8033') || (e.text || '').includes('zhushujugl'));
  console.log('=== console errors total:', consoleErrors.length, 'from zhushujugl:', zsErrors.length);
  zsErrors.forEach(e => console.log('[zsj-error]', e.url, e.text.slice(0, 200)));
  console.log('=== pageList requests captured:', pageListRequests.length);

  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
