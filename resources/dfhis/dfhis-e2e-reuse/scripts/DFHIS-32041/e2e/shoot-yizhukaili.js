// DFHIS-32041: 病区医生站-医嘱开立 修复后本地渲染截图自测
// 渲染栈：df-web-main(:9000) + df-web-bui(:8034) + df-web-zhuyuanysz(hotfix-DFHIS-32041 worktree, :8028)，API 代理 152 网关
// 用法: NODE_PATH=${YUNXIAO_WORKSPACE:-$HOME/workspace/yunxiao}/DFHIS-32042/e2e/node_modules node shoot-yizhukaili.js
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const OUT = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32041/evidence/screenshots');
const CRED = JSON.parse(fs.readFileSync(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32042/e2e/credentials.local.json'), 'utf8'));
const consoleErrors = [];

function now() { return new Date().toISOString().slice(11, 19); }
function log(...a) { console.log(`[${now()}]`, ...a); }

async function removeOverlays(page) {
  await page.evaluate(() => {
    document.querySelectorAll('.df-utils-message-wrapper, .el-message, .v-modal, .el-loading-mask').forEach(e => e.remove());
  }).catch(() => {});
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--disable-web-security', '--no-proxy-server', '--proxy-server=direct://']
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.setDefaultTimeout(30000);
  page.on('console', m => {
    if (m.type() === 'error') {
      consoleErrors.push(m.text().slice(0, 300));
      log('[console.error]', m.text().slice(0, 200));
    }
  });
  page.on('pageerror', e => {
    consoleErrors.push('PAGEERROR: ' + String(e).slice(0, 300));
    log('[pageerror]', String(e).slice(0, 200));
  });

  // qiankun entry 指向他人机器 192.168.31.227:8026，转发到本地 yewugymk dev server
  await page.route('**://192.168.31.227:8026/**', async route => {
    const orig = route.request().url();
    const url = orig.replace('//192.168.31.227:8026', '//localhost:8026');
    try {
      const resp = await route.fetch({ url });
      const headers = { ...resp.headers(), 'access-control-allow-origin': '*' };
      await route.fulfill({ response: resp, headers });
    } catch (e) {
      log('[route.fail]', url, e.message);
      route.abort();
    }
  });

  // 1. 打开主门户登录页
  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(12000);
  log('url after open:', page.url());
  await page.screenshot({ path: OUT + '/step-01-login-page.png' });

  // 2. 登录（工号 + 万能密码，选择系统：病区医生站 xiTongId 10）
  await page.fill('input[placeholder="请输入账户/账号"]', CRED.username);
  await page.fill('input[placeholder="请输入您的密码"]', CRED.password);
  await page.click('input[placeholder="请选择系统"]');
  await page.waitForTimeout(2500);
  const sysNames = await page.evaluate(() =>
    [...document.querySelectorAll('.app-item')].map(e => (e.innerText || '').trim()).filter(Boolean).slice(0, 30));
  log('systems seen:', JSON.stringify(sysNames));
  const sysTarget = page.locator('.app-item', { hasText: '病区医生站' }).first();
  await sysTarget.scrollIntoViewIfNeeded().catch(() => {});
  await sysTarget.click();
  await page.waitForTimeout(1500);
  log('system input value:', await page.inputValue('input[placeholder="请选择系统"]'));
  await page.screenshot({ path: OUT + '/step-02-system-selected.png' });
  await page.locator('button', { hasText: '登 录' }).first().click().catch(() =>
    page.locator('button:has-text("登")').first().click({ force: true }));
  await page.waitForTimeout(15000);
  log('url after login:', page.url());
  await removeOverlays(page);
  await page.screenshot({ path: OUT + '/step-03-after-login.png' });

  // 3. 处理科室选择弹窗（自定义表格行，选中"测试住院科室"后点确定）
  const ksRow = page.locator('td, [class*=cell], li', { hasText: '测试住院科室' }).first();
  if (await ksRow.count()) {
    log('科室弹窗：选择 测试住院科室');
    await ksRow.click({ force: true }).catch(e => log('ks row click err', e.message.slice(0, 80)));
    await page.waitForTimeout(1000);
    const okBtn = page.locator('button:visible', { hasText: '确定' }).first();
    if (await okBtn.count()) await okBtn.click({ force: true }).catch(e => log('ks ok err', e.message.slice(0, 80)));
    await page.waitForTimeout(8000);
    await page.screenshot({ path: OUT + '/step-03b-after-keshi.png' });
    log('url after keshi:', page.url());
  }

  // 4. 病人列表：等待卡片异步加载后，双击第一个在院病人卡片（.bing-ren-item）进入病人页签
  let rowCount = 0;
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(5000);
    rowCount = await page.locator('.is-card').count();
    log(`patient cards poll ${i + 1}:`, rowCount);
    if (rowCount > 0) break;
  }
  await page.screenshot({ path: OUT + '/step-04a-patient-list.png' });
  if (rowCount > 0) {
    await page.locator('.is-card').first().dblclick({ force: true }).catch(e => log('dblclick err', e.message.slice(0, 80)));
    await page.waitForTimeout(15000);
  } else {
    // 探针：卡片类名未知时，找含"04床"文本的元素并向上找卡片容器，打印类名
    const probe = await page.evaluate(() => {
      const all = [...document.querySelectorAll('div,li,span,p')];
      const hit = all.find(e => e.children.length === 0 && /04床/.test(e.innerText || ''));
      if (!hit) return 'no 04床 text node';
      const chain = [];
      let cur = hit;
      for (let i = 0; i < 6 && cur; i++) { chain.push(cur.tagName + '.' + (cur.className || '').toString().split(' ').join('.')); cur = cur.parentElement; }
      return chain.join(' < ');
    });
    log('card probe:', probe);
    // 直接对卡片容器派发原生 dblclick（Vue @row-dblclick / @dblclick 均能接收）
    const dispatched = await page.evaluate(() => {
      const all = [...document.querySelectorAll('div,li,span,p')];
      const hit = all.find(e => e.children.length === 0 && /04床/.test(e.innerText || ''));
      if (!hit) return false;
      let card = hit;
      for (let i = 0; i < 5 && card.parentElement; i++) {
        card = card.parentElement;
        if ((card.className || '').toString().match(/card|item|bing/i)) break;
      }
      card.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, view: window }));
      return card.tagName + '.' + card.className;
    });
    log('dblclick dispatched on:', dispatched);
    await page.waitForTimeout(5000);
  }
  await page.waitForTimeout(10000);
  log('url after patient open:', page.url());
  await removeOverlays(page);
  await page.screenshot({ path: OUT + '/step-04-patient-opened.png' });

  // 5. 列出顶部页签，点击 医嘱开立（刚打开病人时可能默认落在别的页签）
  await page.waitForTimeout(5000);
  const tabNames = await page.evaluate(() =>
    [...document.querySelectorAll('.el-tabs__item, [role=tab], [class*=tab-item], [class*=tabItem], .top-tab, [class*=top] [class*=tab]')]
      .map(e => (e.innerText || '').trim()).filter(t => t && t.length < 12).slice(0, 40));
  log('tabs seen:', JSON.stringify(tabNames));
  log('url now:', page.url());
  const yzTab = page.locator('.el-tabs__item:has-text("医嘱开立"), [role=tab]:has-text("医嘱开立"), [class*=tab-item]:has-text("医嘱开立"), li:has-text("医嘱开立")').first();
  if (await yzTab.count()) {
    await yzTab.click({ force: true }).catch(e => log('tab click err', e.message.slice(0, 80)));
    await page.waitForTimeout(10000);
  } else {
    log('未找到医嘱开立页签，保持当前页面截图');
  }
  await removeOverlays(page);
  await page.screenshot({ path: OUT + '/DFHIS-32041-yizhukaili-render.png' });
  log('final url:', page.url());

  log('=== console errors summary ===');
  consoleErrors.slice(0, 20).forEach(e => log('ERR:', e));
  log('total console errors:', consoleErrors.length);

  await browser.close();
  console.log('DONE');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
