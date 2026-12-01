const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const BASE = 'http://192.168.1.151:8015';
const OUT = process.argv[2];
const CRED = require("path").join(__dirname, ".cred");

function ts() { return new Date().toISOString(); }

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const log = (...a) => console.log(ts(), ...a);
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
  } catch (e) {
    const cache = process.env.HOME + '/Library/Caches/ms-playwright';
    const cands = fs.existsSync(cache) ? fs.readdirSync(cache).filter(d => d.startsWith('chromium-')).sort() : [];
    if (!cands.length) throw e;
    const exe = cache + '/' + cands[cands.length - 1] + '/chrome-mac/Chromium.app/Contents/MacOS/Chromium';
    browser = await chromium.launch({ executablePath: exe, headless: true });
  }
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1680, height: 950 } });

  // widen report time window on both list and export requests (deterministic)
  const origBodies = [];
  await context.route('**/bingRenCx/**', async (route) => {
    const req = route.request();
    const url = req.url();
    const pd = req.postData();
    if (pd && (url.includes('getWeiJiZhiBrTj') || url.includes('weiJiZhiBrTjExport'))) {
      try {
        const j = JSON.parse(pd);
        origBodies.push({ url: url.slice(-60), body: j });
        j.baoGaoSjBegin = '2026-01-01 00:00:00';
        j.baoGaoSjEnd = '2026-11-03 23:59:59';
        if (url.includes('getWeiJiZhiBrTj')) { j.pageIndex = 1; j.pageSize = 2000; }
        await route.continue({ postData: JSON.stringify(j) });
        return;
      } catch (e) { log('route-patch-err', e.message); }
    }
    await route.continue();
  });

  const page = await context.newPage();
  const listBodies = [];
  let exportBody = null;
  page.on('response', async (r) => {
    try {
      const u = r.url();
      if (u.includes('/bingRenCx/getWeiJiZhiBrTj')) {
        const body = await r.json();
        listBodies.push({ url: u, status: r.status(), body });
        const rd = body && body.returnData;
        log('LIST_CAPTURE rows=', rd && Array.isArray(rd.list) ? rd.list.length : 'n/a', 'total=', rd && rd.totalRows);
      }
      if (u.includes('/bingRenCx/weiJiZhiBrTjExport')) {
        const body = await r.body();
        exportBody = { url: u, status: r.status(), headers: r.headers(), bytes: body };
        log('EXPORT_CAPTURE status=', r.status(), 'bytes=', body.length);
      }
    } catch (e) { log('capture-err', e.message); }
  });

  // ---- login ----
  await page.goto(BASE + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.locator('input').first().waitFor({ timeout: 90000 });
  const pwd = fs.readFileSync(CRED, 'utf8').trim();
  await page.getByPlaceholder('请输入账户/账号').fill('DBA');
  await page.getByPlaceholder('请输入您的密码').fill(pwd);
  await page.waitForTimeout(1500);
  await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {});
  let picked = false;
  for (let i = 0; i < 25 && !picked; i++) {
    await page.waitForTimeout(700);
    const dd = page.locator('.el-select-dropdown:visible li').filter({ hasText: '病历质控' }).first();
    if (await dd.count()) { await dd.click(); picked = true; break; }
    const item = page.locator('.applicationPop .app-item:visible').filter({ hasText: '病历质控' }).first();
    if (await item.count()) { await item.click(); picked = true; break; }
    if (i % 5 === 4) await page.getByPlaceholder('请选择系统').click({ force: true }).catch(() => {});
  }
  if (!picked) { await page.getByText('病历质控', { exact: false }).last().click(); }
  log('system picked=', picked);
  await page.waitForTimeout(800);
  await page.locator('input[type="password"]').first().fill(pwd).catch(() => {});
  await page.getByRole('button', { name: /登\s*录/ }).click();
  await page.waitForTimeout(10000);
  log('after-login url=', page.url());

  // ---- open critical-value statistics page ----
  await page.goto(BASE + '/apps/21/bingRenCx/weiJiZhiBrTj', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(12000);
  let ready = false;
  for (let i = 0; i < 20; i++) {
    if (await page.getByRole('button', { name: /导\s*出/ }).last().isVisible().catch(() => false)) { ready = true; break; }
    await page.waitForTimeout(1500);
  }
  log('page-ready=', ready, 'url=', page.url());
  await page.screenshot({ path: path.join(OUT, '01-list-page.png') });

  // sensitive header column rects (for redaction)
  const rects = await page.evaluate(`(() => {
    const vis = el => !!(el && el.getClientRects().length);
    const cells = [...document.querySelectorAll('th .cell, th')].filter(vis);
    const out = [];
    for (const c of cells) {
      const t = (c.innerText || '').trim();
      if (/姓名|卡号|住院号|门诊号|床号|登记号|身份证|电话|联系方式/.test(t)) {
        const r = c.getBoundingClientRect();
        out.push({ text: t, x: r.x, y: 0, w: r.width, h: 950 });
      }
    }
    return out;
  })()`);
  fs.writeFileSync(path.join(OUT, 'sensitive-cols.json'), JSON.stringify(rects, null, 2));
  fs.writeFileSync(path.join(OUT, 'request-bodies.json'), JSON.stringify(origBodies, null, 2));
  fs.writeFileSync(path.join(OUT, 'list-capture.json'), JSON.stringify(listBodies, null, 2));

  const last = listBodies[listBodies.length - 1];
  const rd = last && last.body && last.body.returnData;
  const rows = rd && Array.isArray(rd.list) ? rd.list : [];
  log('list rows for export=', rows.length);
  fs.writeFileSync(path.join(OUT, 'list-final.json'), JSON.stringify(rd || {}, null, 2));
  await page.screenshot({ path: path.join(OUT, '03-list-with-data.png') });

  // ---- export ----
  if (rows.length > 0) {
    let downloaded = null;
    try {
      const dlPromise = page.waitForEvent('download', { timeout: 60000 });
      await page.getByRole('button', { name: /导\s*出/ }).last().click();
      log('export clicked');
      for (let i = 0; i < 6; i++) {
        await page.waitForTimeout(1200);
        const dlg = page.locator('.df-dialog__wrapper:visible, .el-dialog__wrapper:visible, .el-message-box').filter({ hasText: /导出|确认|继续/ }).first();
        if (await dlg.isVisible().catch(() => false)) {
          const ok = dlg.getByRole('button', { name: /确\s*定|继续|是/ }).last();
          if (await ok.isVisible().catch(() => false)) { await ok.click(); log('export dialog confirmed'); break; }
        }
      }
      downloaded = await dlPromise.catch(() => null);
    } catch (e) { log('export-click-err', e.message); }
    await page.waitForTimeout(6000);
    await page.screenshot({ path: path.join(OUT, '02-after-export.png') });
    if (downloaded) await downloaded.saveAs(path.join(OUT, 'export-download.xlsx')).catch(() => {});
    if (exportBody && exportBody.bytes && exportBody.bytes.length) {
      fs.writeFileSync(path.join(OUT, 'export-capture.xlsx'), exportBody.bytes);
      const meta = { status: exportBody.status, headers: exportBody.headers, size: exportBody.bytes.length };
      fs.writeFileSync(path.join(OUT, 'export-meta.json'), JSON.stringify(meta, null, 2));
    }
    log('done downloaded=', !!downloaded, 'export-bytes=', exportBody ? exportBody.bytes.length : 0);
  } else {
    log('NO DATA even with widened range; export skipped');
  }
  await browser.close();
}

main().catch(e => { console.error('FATAL', e && e.message); process.exit(1); });
