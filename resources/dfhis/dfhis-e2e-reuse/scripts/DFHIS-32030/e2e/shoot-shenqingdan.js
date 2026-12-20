// DFHIS-32030: 病区医生站-医嘱打印-申请单页签 表头右键"自定义列配置" 修复验证截图
// 用法: node shoot-shenqingdan.js
// 注意：医嘱开立业务内容渲染在指向 localhost:8028 子应用的 iframe 里，后续操作需切到该 frame
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const OUT = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32030/evidence/screenshots');
const CRED = JSON.parse(fs.readFileSync(path.join(__dirname, 'credentials.local.json'), 'utf8'));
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
  const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  await ctx.addInitScript(() => {
    window.__alerts = [];
    window.alert = (msg) => { window.__alerts.push(String(msg)); };
    window.confirm = () => true;
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.on('console', m => {
    if (m.type() === 'error') { consoleErrors.push(m.text().slice(0, 200)); }
  });
  page.on('pageerror', e => { consoleErrors.push('PAGEERROR: ' + String(e).slice(0, 200)); });
  page.on('dialog', async d => { log('[native dialog]', d.type(), d.message().slice(0, 120)); await d.dismiss(); });

  // 1. 登录
  await page.goto('http://localhost:9000/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(12000);
  await page.fill('input[placeholder="请输入账户/账号"]', CRED.username);
  await page.fill('input[placeholder="请输入您的密码"]', CRED.password);
  await page.click('input[placeholder="请选择系统"]');
  await page.waitForTimeout(3000);
  await page.locator('.el-select-dropdown:visible .el-select-dropdown__item, .app-item', { hasText: '病区医生站' }).first().click();
  await page.locator('button', { hasText: '登 录' }).first().click().catch(() =>
    page.locator('button:has-text("登")').first().click({ force: true }));
  await page.waitForTimeout(15000);
  log('url after login:', page.url());

  // 2. 选择科室
  await page.getByText('测试住院科室', { exact: true }).first().click({ force: true });
  await page.waitForTimeout(1000);
  await page.locator('button:visible', { hasText: '确定' }).first().click({ force: true });
  await page.waitForTimeout(10000);
  await removeOverlays(page);
  await page.screenshot({ path: OUT + '/step-03-patient-list.png' });

  // 3. 双击第一个病人卡片
  await page.locator('.card-item').first().dblclick({ force: true });
  await page.waitForTimeout(8000);

  // 4. 点 医嘱开立 页签
  await page.evaluate(() => {
    const els = [...document.querySelectorAll('div, span, li, p, a')].filter(e =>
      (e.innerText || '').trim() === '医嘱开立' && e.offsetParent !== null);
    els.sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width);
    if (els.length) els[0].click();
  });
  await page.waitForTimeout(12000);

  // 5. 定位业务 iframe（指向本地 8028 子应用）
  let kf = null;
  for (let i = 0; i < 15; i++) {
    kf = page.frames().find(f => f.url().includes(':8028/apps/'));
    if (kf) {
      const len = await kf.evaluate(() => document.body ? document.body.innerText.length : 0).catch(() => 0);
      if (len > 1000) break;
    }
    await page.waitForTimeout(2000);
  }
  if (!kf) { console.error('FATAL: kaili frame not found'); await browser.close(); process.exit(1); }
  log('kaili frame url:', kf.url());

  // 6. 处理"选择开单科室"弹窗（在 frame 内，时序不稳定，轮询）
  for (let i = 0; i < 10; i++) {
    const handled = await kf.evaluate(() => {
      const dlgs = [...document.querySelectorAll('.el-dialog, [class*=dialog]')].filter(d =>
        d.offsetParent !== null && (d.innerText || '').includes('选择开单科室'));
      if (!dlgs.length) return false;
      const btn = [...dlgs[0].querySelectorAll('button')].find(b => (b.innerText || '').trim() === '确定');
      if (btn) btn.click();
      return true;
    }).catch(() => false);
    if (handled) { log('开单科室 dialog handled, iter', i); break; }
    await page.waitForTimeout(2000);
  }
  await page.waitForTimeout(3000);
  await page.screenshot({ path: OUT + '/step-05-yizhukaili.png' });

  // 7. 点 F9打印，打开医嘱打印弹窗
  const printClicked = await kf.evaluate(() => {
    const els = [...document.querySelectorAll('button, div, span, a, li')].filter(e => {
      const t = (e.innerText || '').trim().replace(/\s+/g, '');
      return t.includes('F9打印') && e.offsetParent !== null;
    });
    if (!els.length) return null;
    els.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
    els[0].click();
    return (els[0].innerText || '').trim().replace(/\s+/g, '');
  });
  log('F9打印 clicked:', printClicked);
  // 等医嘱打印弹窗（df-dialog 类名可能不是 .el-dialog，用文本找可见弹窗容器）
  let dialogOk = false;
  for (let i = 0; i < 15; i++) {
    await page.waitForTimeout(2000);
    dialogOk = await kf.evaluate(() => {
      const d = [...document.querySelectorAll('[class*=dialog]')].find(e =>
        e.offsetParent !== null && (e.innerText || '').includes('医嘱打印') && (e.innerText || '').includes('申请单'));
      return !!d;
    }).catch(() => false);
    if (dialogOk) break;
  }
  log('医嘱打印 dialog open:', dialogOk);
  await page.waitForTimeout(3000);
  await page.screenshot({ path: OUT + '/step-06-yizhudy-dialog.png' });

  // iframe 在主页面中的偏移（用 frameElement 拿宿主 iframe 的 box）
  const iframeEl = await kf.frameElement().catch(() => null);
  const iframeBox = iframeEl ? await iframeEl.boundingBox() : null;
  log('iframe box:', JSON.stringify(iframeBox));

  // 8. 弹窗左侧页签列表（.layout-left li）
  const allLis = await kf.evaluate(() =>
    [...document.querySelectorAll('.layout-left li')].map(e => (e.innerText || '').trim()).filter(Boolean));
  log('dialog left items:', JSON.stringify(allLis));

  async function switchTab(name) {
    return kf.evaluate((n) => {
      const lis = [...document.querySelectorAll('.layout-left li')].filter(e => e.offsetParent !== null);
      const t = lis.find(li => {
        const txt = (li.innerText || '').replace(/\s+/g, '');
        return n === '申请单' ? (txt.includes('申请单') && !txt.includes('诊疗')) : txt.includes(n);
      });
      if (t) { t.click(); return true; }
      return false;
    }, name);
  }

  // 9. 切 申请单 页签
  const clicked = await switchTab('申请单');
  log('clicked 申请单:', clicked);
  await page.waitForTimeout(8000);
  await page.screenshot({ path: OUT + '/step-07-shenqingdan-tab.png' });
  const rowCount = await kf.evaluate(() => {
    const dlg = [...document.querySelectorAll('[class*=dialog]')].find(e =>
      e.offsetParent !== null && (e.innerText || '').includes('申请单'));
    return dlg ? dlg.querySelectorAll('.dx-datagrid-rowsview .dx-data-row').length : 0;
  });
  log('申请单 data rows:', rowCount);

  // 10. 表头右键 → 自定义列配置
  async function rightClickHeaderAndOpenConfig(tagPrefix) {
    const dbg = await kf.evaluate(() => {
      return [...document.querySelectorAll('[class*=dialog]')].map(e => {
        const r = e.getBoundingClientRect();
        const hdr = e.querySelector('.dx-datagrid-headers .dx-header-row td:not(.dx-command-select)');
        const hr = hdr ? hdr.getBoundingClientRect() : null;
        return {
          cls: (e.className || '').toString().slice(0, 60),
          vis: e.offsetParent !== null,
          rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
          hasSqd: (e.innerText || '').includes('申请单'),
          hdrRect: hr ? { x: Math.round(hr.x), y: Math.round(hr.y), w: Math.round(hr.width), h: Math.round(hr.height) } : null,
          hdrText: hdr ? (hdr.innerText || '').trim() : null
        };
      }).filter(d => d.w > 0 || d.vis);
    });
    log(`[${tagPrefix}] dialog candidates:`, JSON.stringify(dbg).slice(0, 1500));
    const headerInfo = await kf.evaluate(() => {
      const dlg = [...document.querySelectorAll('.df-dialog')].find(e =>
        e.offsetParent !== null && (e.innerText || '').includes('申请单') && e.querySelector('.dx-datagrid-headers'));
      if (!dlg) return null;
      // 在所有表头 td 中选有实际布局（宽高>0）且非勾选列的
      const tds = [...dlg.querySelectorAll('.dx-datagrid-headers .dx-header-row td')].filter(td => {
        const r = td.getBoundingClientRect();
        return r.width > 5 && r.height > 5 && !td.classList.contains('dx-command-select') &&
          getComputedStyle(td).visibility !== 'hidden';
      });
      if (!tds.length) return null;
      const hdr = tds[Math.min(1, tds.length - 1)];
      const r = hdr.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: (hdr.innerText || '').trim() };
    });
    log(`[${tagPrefix}] header cell:`, JSON.stringify(headerInfo));
    if (!headerInfo || !iframeBox) return { ok: false, menu: false };
    const ax = iframeBox.x + headerInfo.x, ay = iframeBox.y + headerInfo.y;
    await page.mouse.click(ax, ay, { button: 'right' });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${OUT}/${tagPrefix}-01-contextmenu.png` });
    const menuVisible = await kf.evaluate(() => {
      const els = [...document.querySelectorAll('li, div, span, a')].filter(e =>
        (e.innerText || '').trim() === '自定义列配置' && e.offsetParent !== null);
      return els.length > 0;
    });
    log(`[${tagPrefix}] 自定义列配置 menu visible:`, menuVisible);
    let configDialogInfo = null;
    if (menuVisible) {
      // 用真实鼠标点击菜单项（坐标 = frame 内 rect + iframe 偏移）
      const menuRect = await kf.evaluate(() => {
        const els = [...document.querySelectorAll('.dx-menu-item, li, div, span, a')].filter(e =>
          (e.innerText || '').trim() === '自定义列配置' && e.offsetParent !== null);
        if (!els.length) return null;
        els.sort((a, b) => a.getBoundingClientRect().width - b.getBoundingClientRect().width);
        const r = els[0].getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      log(`[${tagPrefix}] menu item rect:`, JSON.stringify(menuRect));
      if (menuRect && iframeBox) {
        await page.mouse.click(iframeBox.x + menuRect.x, iframeBox.y + menuRect.y);
      } else if (menuRect) {
        await kf.evaluate(() => {
          const els = [...document.querySelectorAll('.dx-menu-item, li, div, span, a')].filter(e =>
            (e.innerText || '').trim() === '自定义列配置' && e.offsetParent !== null);
          els[0].click();
        });
      }
      // 等"表格配置"弹窗
      for (let i = 0; i < 8; i++) {
        await page.waitForTimeout(1500);
        configDialogInfo = await kf.evaluate(() => {
          const d = [...document.querySelectorAll('.df-dialog, [class*=dialog]')].find(e =>
            e.offsetParent !== null && (e.innerText || '').includes('表格配置') && (e.innerText || '').includes('表格字典对照'));
          if (!d) return null;
          const m = (d.innerText || '').match(/表格字典对照[：:]\s*(\S+)/);
          return { gridName: m ? m[1] : null, hasLiePeiZhi: (d.innerText || '').includes('列配置') };
        }).catch(() => null);
        if (configDialogInfo) break;
      }
      log(`[${tagPrefix}] 表格配置 dialog:`, JSON.stringify(configDialogInfo));
    }
    await page.waitForTimeout(2000);
    await page.screenshot({ path: `${OUT}/${tagPrefix}-02-config-dialog.png` });
    const alerts = await kf.evaluate(() => window.__alerts || []);
    log(`[${tagPrefix}] alerts:`, JSON.stringify(alerts));
    const hasGridViewAlert = alerts.some(a => a.includes('gridViewName'));
    log(`[${tagPrefix}] gridViewName alert:`, hasGridViewAlert);
    return { ok: menuVisible && !hasGridViewAlert && !!configDialogInfo, menu: menuVisible, config: configDialogInfo };
  }

  const r1 = await rightClickHeaderAndOpenConfig('DFHIS-32030-shenqingdan');

  // 11. 若存在 诊疗申请单 页签，同样验证
  const hasZhenLiao = allLis.some(t => t === '诊疗申请单' || t.includes('诊疗申请单'));
  log('has 诊疗申请单 tab:', hasZhenLiao);
  let r2 = null;
  if (hasZhenLiao) {
    // 先可靠关闭"表格配置"弹窗（点其关闭图标 + Escape 兜底）
    await kf.evaluate(() => {
      const dlgs = [...document.querySelectorAll('.df-dialog, [class*=dialog]')].filter(e =>
        e.offsetParent !== null && (e.innerText || '').includes('表格配置'));
      dlgs.forEach(d => {
        const c = d.querySelector('.df-dialog__close, .el-dialog__close, [class*=close]');
        if (c) c.click();
      });
    }).catch(() => {});
    await page.waitForTimeout(1500);
    const cfgGone = await kf.evaluate(() =>
      ![...document.querySelectorAll('.df-dialog')].some(e => e.offsetParent !== null && (e.innerText || '').includes('表格配置'))).catch(() => null);
    log('config dialog closed:', cfgGone);
    await switchTab('诊疗申请单');
    await page.waitForTimeout(8000);
    await page.screenshot({ path: OUT + '/step-08-zhenliao-tab.png' });
    const zlRows = await kf.locator('.el-dialog:visible .dx-datagrid-rowsview .dx-data-row').count().catch(() => 0);
    log('诊疗申请单 data rows:', zlRows);
    r2 = await rightClickHeaderAndOpenConfig('DFHIS-32030-zhenliaoshenqingdan');
  }

  log('=== console errors ===', consoleErrors.length);
  consoleErrors.slice(0, 8).forEach(e => log('ERR:', e.slice(0, 150)));
  const finalAlerts = await kf.evaluate(() => window.__alerts || []).catch(() => []);
  log('final alerts:', JSON.stringify(finalAlerts));
  log('ACCEPTANCE 申请单 ok:', r1.ok, '| menu shown:', r1.menu, r2 ? `| 诊疗申请单 ok: ${r2.ok}` : '');

  await browser.close();
  console.log('DONE');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
