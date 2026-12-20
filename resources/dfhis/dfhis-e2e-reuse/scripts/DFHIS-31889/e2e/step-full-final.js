const { chromium } = require('playwright');
const fs = require('fs');
const { Client } = require('pg');
const OUT = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-31889/evidence/screenshots');
// 口令不入包：跑前 export E2E_PG_PASSWORD（来源见 dfhis-company-environment）
const PG = { host: '192.168.1.154', port: 5432, database: 'df_his', user: 'df_zhushuju', password: process.env.E2E_PG_PASSWORD || '' };
const BINGRENZYID = '154031';
const OLD_BED = { id: '26101', bm: '04' };
const NEW_BED = { id: '26565', bm: '10010' };

async function launch() {
  return chromium.launch({ headless: true, args: ['--no-proxy-server', '--proxy-server=direct://', '--disable-web-security', '--disable-site-isolation-trials', '--host-resolver-rules=MAP *.dfhis.com 192.168.1.151'] });
}
async function newPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1680, height: 945 } });
  await page.addInitScript(() => { window.chrome = window.chrome || {}; if (!('isDfHisLauncherStart' in window.chrome)) window.chrome.isDfHisLauncherStart = false; });
  return page;
}
async function loginAndOpenYz(page) {
  const cred = fs.readFileSync(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-31889/e2e/.cred152'), 'utf8').trim();
  await page.goto('http://main.dfhis.com:8015/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(9000);
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA');
  await page.fill('input[placeholder="请输入您的密码"]', cred);
  await page.click('input[placeholder="请选择系统"]');
  await page.waitForTimeout(2000);
  await page.locator('.app-item', { hasText: '病区医生站' }).first().click();
  await page.waitForTimeout(1200);
  await page.locator('button', { hasText: '登 录' }).first().click().catch(() => page.locator('button:has-text("登")').first().click({ force: true }));
  await page.waitForTimeout(10000);
  await page.locator('text=测试住院科室').last().click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: '确 定' }).click().catch(() => page.locator('button:visible', { hasText: '确定' }).last().click({ force: true }));
  await page.waitForTimeout(8000);
  await page.locator('.card-item:has-text("测试测试")').first().dblclick({ timeout: 20000 });
  await page.waitForURL(/yiZhuKaiLi/, { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(12000);
}
function yzFrame(page) {
  const all = page.frames().filter(f => f.url().includes('yiZhuKaiLi'));
  return all[all.length - 1];
}
async function setBed(c, bed) {
  await c.query(`update df_zhushuju.gy_chuangwei set chuangweizt=0, bingrenzyid=null where chuangweiid in ('${OLD_BED.id}','${NEW_BED.id}')`);
  await c.query(`update df_zhushuju.gy_chuangwei set chuangweizt=1, bingrenzyid='${BINGRENZYID}' where chuangweiid='${bed.id}'`);
  await c.query(`update df_jj_zhuyuan.zy_bingrenxx set dangqiancwbm='${bed.bm}', dangqiancwid='${bed.id}' where bingrenzyid='${BINGRENZYID}'`);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const c = new Client(PG); await c.connect();
  await setBed(c, OLD_BED);
  console.log('reset to 04:', JSON.stringify((await c.query(`select dangqiancwbm from df_jj_zhuyuan.zy_bingrenxx where bingrenzyid='${BINGRENZYID}'`)).rows));

  const browser = await launch();
  const page = await newPage(browser);

  // 捕获保存请求 payload
  page.on('request', req => {
    const u = req.url();
    if (u.includes('saveBingRenYz') || u.includes('bingRenYz/save') || u.includes('saveYiZhu')) {
      try {
        const body = req.postData() || '';
        if (body.includes('chuangWei')) {
          const cut = body.length > 4000 ? body.slice(0, 4000) + '...[trunc]' : body;
          fs.appendFileSync(OUT + '/save-request-log.txt', '\n==== ' + new Date().toISOString() + ' ' + u + '\n' + cut + '\n');
        }
      } catch (e) {}
    }
  });

  await loginAndOpenYz(page);
  let f = yzFrame(page);
  // 关闭选择开单科室
  const ok = f.locator('button:visible', { hasText: '确定' });
  if (await ok.count()) await ok.last().click({ force: true });
  await page.waitForTimeout(3000);
  await page.screenshot({ path: OUT + '/step-60-yz-bed04-cached.png' });

  // 转床 04 -> 10010
  await setBed(c, NEW_BED);
  console.log('transferred to 10010:', JSON.stringify((await c.query(`select dangqiancwbm from df_jj_zhuyuan.zy_bingrenxx where bingrenzyid='${BINGRENZYID}'`)).rows));
  await c.end();

  // F2 检查
  await page.keyboard.press('F2');
  await page.waitForTimeout(6000);
  f = yzFrame(page) || f;
  await page.screenshot({ path: OUT + '/step-61-f2-dialog.png' });

  // 点「检查」分类 tab
  const checkTab = f.locator('input[value="检查"]');
  if (await checkTab.count()) { await checkTab.first().click({ force: true }).catch(e => console.log('check tab err', e.message.slice(0, 50))); }
  await page.waitForTimeout(2500);
  await page.screenshot({ path: OUT + '/step-62-check-items.png' });

  // dump 项目行
  const items = await f.evaluate(() => {
    return [...document.querySelectorAll('tr, [class*=row], li, [class*=item]')]
      .filter(e => { const r = e.getBoundingClientRect(); const t = (e.innerText||'').replace(/\s+/g,''); return r.width>100 && r.height>15 && r.height<80 && t.length>2 && t.length<60 && /X线|CT|磁|鼻咽|胸部|检查|超声|B超|内镜|心电|X-ray|DR/.test(t); })
      .map(e => e.innerText.replace(/\s+/g,' ').slice(0, 50)).slice(0, 30);
  });
  console.log('check items:', JSON.stringify(items));

  // 选一个项目：优先 鼻咽/胸部/X线
  const picked = await f.evaluate((keywords) => {
    const targets = [...document.querySelectorAll('tr, [class*=row], li, [class*=item]')]
      .filter(e => { const r = e.getBoundingClientRect(); const t = (e.innerText||''); return r.width>100 && r.height>15 && r.height<80 && t.length>2; });
    for (const kw of keywords) {
      const t = targets.find(e => (e.innerText||'').includes(kw));
      if (t) { t.click(); return kw + ' -> ' + t.innerText.replace(/\s+/g,' ').slice(0,40); }
    }
    return null;
  }, ['鼻咽', '胸部', 'X线', 'DR', 'CT', '超声']);
  console.log('picked:', picked);

  // 确认
  const conf = f.locator('button:visible', { hasText: '确认' });
  if (await conf.count()) await conf.last().click({ force: true }).catch(e => console.log('confirm err', e.message.slice(0, 50)));
  await page.waitForTimeout(6000);
  await page.screenshot({ path: OUT + '/step-63-after-confirm.png' });

  // 保存
  const save = f.locator('button:visible', { hasText: '保存' });
  if (await save.count()) { await save.first().click({ force: true }); } else { await page.keyboard.press('Control+s'); }
  await page.waitForTimeout(10000);
  await page.screenshot({ path: OUT + '/step-64-after-save.png' });
  const text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 400));
  console.log('after save page text:', text);
  await browser.close();
  console.log('DONE');
})().catch(e => { console.error('FATAL', e.message); process.exit(1); });
