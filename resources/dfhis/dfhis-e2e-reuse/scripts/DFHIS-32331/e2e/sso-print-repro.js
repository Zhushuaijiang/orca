/* DFHIS-32331 复现脚本：/sso 门诊医生站打开病人接口(嘉和 3.1.5 同款链路)
 * -> mzBingRenLb 自动打开病人 -> menZhenBl 点击“打印”，采集控制台错误/网络失败/弹窗/截图 */
const { chromium } = require('playwright-core');
const CHROME = process.env.CHROMIUM_PATH || `${process.env.HOME}/Library/Caches/ms-playwright/chromium_headless_shell-1234/chrome-headless-shell-mac-arm64/chrome-headless-shell`;

const BASE = process.env.E2E_BASE || 'http://192.168.1.151:8015';
const CLIENT_SECRET = process.env.HIS_SSO_CLIENT_SECRET || '';
const PATIENT = {
  bingRenId: '1546446',
  jiuZhenId: '158023',
  keShiId: '176',
  keShiMc: encodeURIComponent('耳鼻喉科门诊 '),
  menZhenZyBz: '1',
  yuanQuId: '1'
};

const URL = `${BASE}/sso?clientId=ZEd3rZqeeecNtHIm&clientSecret=${CLIENT_SECRET}` +
  `&zhiGongId=DBA&ip=192.168.110.29&mac=F8-A2-D6-CB-E3-AB&pcName=DESKTOP-NQMTG95&xiTongid=04` +
  `&redirectUri=${encodeURIComponent('/mzBingRenLb')}` +
  `&yuanQuId=${PATIENT.yuanQuId}&bingRenId=${PATIENT.bingRenId}&jiuZhenId=${PATIENT.jiuZhenId}` +
  `&menZhenZyBz=${PATIENT.menZhenZyBz}&keShiId=${PATIENT.keShiId}&keShiMc=${PATIENT.keShiMc}`;

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath: CHROME });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await page.addInitScript(() => {
    // 模拟真实普通 Chrome：window.chrome 存在但非专用浏览器（isDfHisLauncherStart 为假）
    if (!window.chrome) { window.chrome = {} }
  });
  const logs = [];
  page.on('console', m => {
    const t = m.type();
    if (t === 'error' || t === 'warning') logs.push(`[console.${t}] ${m.text().slice(0, 300)}`);
  });
  page.on('pageerror', e => logs.push(`[pageerror] ${String(e && e.stack || e).slice(0, 900)}`));
  page.on('requestfailed', r => logs.push(`[requestfailed] ${r.method()} ${r.url().slice(0, 160)} ${r.failure()?.errorText}`));
  page.on('response', r => {
    if (r.status() >= 400) logs.push(`[http${r.status()}] ${r.request().method()} ${r.url().slice(0, 160)}`);
  });
  page.on('dialog', async d => { logs.push(`[dialog:${d.type()}] ${d.message().slice(0, 200)}`); await d.dismiss(); });

  console.log('GOTO', URL.replace(/keShiMc=[^&]*/, 'keShiMc=***'));
  await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(15000);
  const bodyText = await page.evaluate(() => (document.body.innerText || '').slice(0, 500)).catch(() => '');
  logs.push(`[step] 15s后页面文本: ${bodyText.replace(/\n+/g, ' | ').slice(0, 400)}`);
  await page.screenshot({ path: require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32331/e2e/01-after-oauth.png'), fullPage: false });

  // 等病人 tab / 病历页出现（最多 60s）
  await page.waitForTimeout(5000);
  const diag = await page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button'))
      .map(b => (b.innerText || '').trim()).filter(Boolean)
    return {
      btnSample: btns.slice(0, 60),
      btnCount: btns.length,
      hasPrintText: btns.includes('打印'),
      url: location.href
    }
  }).catch(e => ({ err: String(e) }));
  logs.push(`[diag] ${JSON.stringify(diag).slice(0, 900)}`);
  const blAppear = await page.waitForSelector('button:has-text("打印")', { timeout: 45000, state: 'any' }).then(() => true).catch(() => false);
  logs.push(`[step] 打印按钮存在(DOM): ${blAppear}`);
  const printBtnDiag = await page.evaluate(() => {
    return Array.from(document.querySelectorAll('button'))
      .filter(b => (b.innerText || '').includes('打印'))
      .map(b => {
        const r = b.getBoundingClientRect()
        return { text: (b.innerText || '').trim(), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), disabled: b.disabled, cls: (b.className || '').slice(0, 40) }
      })
  }).catch(e => [{ err: String(e) }]);
  logs.push(`[diag.printBtn] ${JSON.stringify(printBtnDiag).slice(0, 600)}`);
  await page.waitForTimeout(8000);
  await page.screenshot({ path: require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32331/e2e/02-menZhenBl.png'), fullPage: false });

  // 用 DOM 方式直接点击工具栏“打印”按钮（精确匹配文本）
  const netLog = [];
  const netHandler = r => { if (/bingRen|menZhen|daYin|DanJu|danju|print|yizhu|yiZhu/i.test(r.url())) netLog.push(`${r.request().method()} ${r.url().slice(0, 140)} -> ${r.status()}`) };
  page.on('response', netHandler);
  const clicked = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button'))
      .find(b => (b.innerText || '').trim() === '打印')
    if (!btn) return false
    btn.click()
    return true
  }).catch(e => { logs.push(`[step] DOM点击异常: ${String(e).slice(0, 150)}`); return false });
  logs.push(`[step] DOM点击打印按钮: ${clicked}`);
  // 采集 toast/消息提示
  for (let i = 0; i < 16; i++) {
    await page.waitForTimeout(500);
    const toast = await page.evaluate(() => {
      const sel = document.querySelector('.df-message, [class*="message"], [class*="toast"], .el-message')
      return sel ? (sel.innerText || '').trim() : ''
    }).catch(() => '');
    if (toast) { logs.push(`[toast@${(i + 1) * 0.5}s] ${toast.slice(0, 120)}`); break }
  }
  const afterPrintText = await page.evaluate(() => (document.body.innerText || '').slice(0, 2000)).catch(() => '');
  const dlgOpen = /处方单|导诊单|病历打印|收费单|申请单/.test(afterPrintText)
  logs.push(`[step] 打印弹窗元素出现: ${dlgOpen}`);
  logs.push(`[step] 点击后页面文本(截取): ${afterPrintText.replace(/\n+/g, ' | ').slice(-500)}`);
  logs.push(`[net] 打印点击后相关请求: ${netLog.slice(-12).join(' ; ')}`);
  await page.screenshot({ path: require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32331/e2e/03-print-dialog.png'), fullPage: false });

  // 若打印弹窗出现，点弹窗底部“打印”
  try {
    const env = await page.evaluate(() => ({
      hasYewugymk: !!(window.Vue && window.Vue.prototype && window.Vue.prototype.$yewugymk),
      hasVue: !!window.Vue,
      launcher: !!(window.chrome && window.chrome.isDfHisLauncherStart),
      token: !!(sessionStorage.getItem('token'))
    })).catch(e => ({ err: String(e).slice(0, 100) }));
    logs.push(`[env] ${JSON.stringify(env)}`);
    const dlgPrint = await page.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog'))
        .filter(d => (d.innerText || '').includes('处方单') && (d.innerText || '').includes('取消'))[0]
      if (!dlg) return 'no-dialog'
      const btns = Array.from(dlg.querySelectorAll('button'))
        .filter(b => (b.innerText || '').trim() === '打印')
      if (!btns.length) return 'no-print-btn'
      btns[btns.length - 1].click()
      return 'clicked'
    }).catch(e => `err:${String(e).slice(0, 100)}`);
    logs.push(`[step] 弹窗打印按钮: ${dlgPrint}`);
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(500);
      const toast = await page.evaluate(() => {
        const els = Array.from(document.querySelectorAll('.df-message, [class*="message__"], [class*="toast"], .el-message, [class*="alert"]'))
        return els.map(e => (e.innerText || '').trim()).filter(Boolean).join(' / ')
      }).catch(() => '');
      if (toast) { logs.push(`[toast@${(i + 1) * 0.5}s] ${toast.slice(0, 200)}`); break }
    }
    await page.waitForTimeout(8000);
    await page.screenshot({ path: require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32331/e2e/04-after-print-click.png'), fullPage: false });
    logs.push(`[net.after] ${netLog.slice(-15).join(' ; ')}`);
  } catch (e) {
    logs.push(`[step] 弹窗打印点击异常: ${String(e).slice(0, 200)}`);
  }

  await page.waitForTimeout(3000);
  require('fs').writeFileSync(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32331/e2e/logs.txt'), logs.join('\n'));
  console.log('==== LOGS ====');
  console.log(logs.slice(-80).join('\n'));
  await browser.close();
})();
