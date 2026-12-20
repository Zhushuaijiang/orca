// DFHIS-32042 主脚本：登录急诊预检分诊(=pishisy, xiTongId 27) → 预检分诊 → 预检清单 → 截图
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const OUT = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32042/evidence/screenshots');
const CRED = JSON.parse(fs.readFileSync(path.join(__dirname, 'credentials.local.json'), 'utf8'));
const consoleErrors = [];

function log(...a) { console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a); }
async function removeOverlays(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal, .el-loading-mask').forEach(e => e.remove());
  }).catch(() => {});
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--disable-web-security', '--no-proxy-server', '--proxy-server=direct://'] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(30000);
  page.on('console', m => { if (m.type() === 'error') { consoleErrors.push(m.text().slice(0, 300)); log('[console.error]', m.text().slice(0, 180)); } });
  page.on('pageerror', e => { consoleErrors.push('PAGEERROR: ' + String(e).slice(0, 300)); log('[pageerror]', String(e).slice(0, 180)); });

  const routeLog = [];
  await page.route('**://192.168.1.63:8023/**', async route => {
    const url = route.request().url().replace('//192.168.1.63:8023', '//localhost:8023');
    try {
      const resp = await route.fetch({ url });
      routeLog.push(url);
      await route.fulfill({ response: resp, headers: { ...resp.headers(), 'access-control-allow-origin': '*' } });
    } catch (e) { log('[route.fail]', url, e.message.slice(0, 100)); route.abort(); }
  });

  // 1. 登录【270103】急诊预检分诊
  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(12000);
  await page.fill('input[placeholder="请输入账户/账号"]', CRED.username);
  await page.fill('input[placeholder="请输入您的密码"]', CRED.password);
  await page.click('input[placeholder="请选择系统"]');
  await page.waitForTimeout(5000);
  await page.locator('text=急诊预检分诊').first().click({ force: true });
  await page.waitForTimeout(2000);
  log('system value:', await page.inputValue('input[placeholder="请选择系统"]'));
  await page.locator('button', { hasText: '登 录' }).first().click().catch(() => page.locator('button:has-text("登")').first().click({ force: true }));
  await page.waitForTimeout(15000);
  log('url after login:', page.url());

  // 2. 选择科室弹窗：选第一个科室并确定
  const dlgVisible = await page.evaluate(() => {
    const d = [...document.querySelectorAll('.el-dialog, .el-drawer, [class*=dialog]')]
      .find(e => e.offsetParent !== null && (e.innerText || '').includes('选择科室'));
    return !!d;
  });
  log('keshi dialog visible:', dlgVisible);
  if (dlgVisible) {
    await page.screenshot({ path: OUT + '/step-10-keshi-dialog.png' });
    await page.locator('text=康复科门诊').first().click({ force: true }).catch(e => log('keshi pick err', e.message.slice(0, 80)));
    await page.waitForTimeout(1200);
    await page.locator('.el-dialog button:visible, button:visible', { hasText: '确 定' }).last().click({ force: true })
      .catch(() => page.locator('button:visible', { hasText: '确定' }).last().click({ force: true }))
      .catch(e => log('keshi ok err', e.message.slice(0, 80)));
    await page.waitForTimeout(5000);
  }
  await removeOverlays(page);
  await page.screenshot({ path: OUT + '/step-11-apphome.png' });
  log('url after keshi:', page.url());

  // 3. 导航到预检分诊
  await page.goto('http://localhost:9000/apps/27/yuJianFenZhen', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(15000);
  log('url after nav:', page.url());
  await removeOverlays(page);
  await page.screenshot({ path: OUT + '/step-12-yujianfenzhen.png' });
  log('page text:', await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 250)));

  // 4. dump 表头（预检清单应为默认第一个 tab）
  const headers = await page.evaluate(() =>
    [...document.querySelectorAll('th, [class*=header] [class*=cell], [class*=column]')]
      .map(e => (e.innerText || '').trim()).filter(t => t && t.length < 12));
  log('headers:', JSON.stringify(headers.slice(0, 50)));

  // 5. 放宽日期范围再查询（日期控件 placeholder 开始日期/结束日期）
  const dateInputs = page.locator('input[placeholder="开始日期"]:visible, input[placeholder="结束日期"]:visible');
  log('date inputs:', await dateInputs.count());
  if (await dateInputs.count() >= 2) {
    await dateInputs.first().click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await dateInputs.first().fill('2026-01-01 00:00:00').catch(e => log('date1 err', e.message.slice(0, 80)));
    await page.keyboard.press('Enter').catch(() => {});
    await page.waitForTimeout(800);
    await dateInputs.nth(1).click({ force: true }).catch(() => {});
    await page.waitForTimeout(500);
    await dateInputs.nth(1).fill('2026-12-31 23:59:59').catch(e => log('date2 err', e.message.slice(0, 80)));
    await page.keyboard.press('Enter').catch(() => {});
    await page.waitForTimeout(800);
  }
  await page.locator('button:visible', { hasText: '查 询' }).first().click({ force: true })
    .catch(() => page.locator('button:visible', { hasText: '查询' }).first().click({ force: true }))
    .catch(e => log('query err', e.message.slice(0, 80)));
  await page.waitForTimeout(9000);
  await removeOverlays(page);

  const headers2 = await page.evaluate(() =>
    [...document.querySelectorAll('th, [class*=header] [class*=cell]')]
      .map(e => (e.innerText || '').trim()).filter(t => t && t.length < 12));
  log('headers after query:', JSON.stringify(headers2.slice(0, 50)));
  const rowCount = await page.evaluate(() => document.querySelectorAll('tbody tr, [class*=body] [class*=row]').length);
  log('row-ish count:', rowCount);

  await page.screenshot({ path: OUT + '/DFHIS-32042-yujianqingdan-vitals.png' });
  log('final screenshot saved');
  log('=== console errors:', consoleErrors.length, '===');
  consoleErrors.slice(0, 25).forEach(e => log('ERR:', e.slice(0, 200)));
  log('pishisy routes:', routeLog.length);
  await browser.close();
  console.log('DONE');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
