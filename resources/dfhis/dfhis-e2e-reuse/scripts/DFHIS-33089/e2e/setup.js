const fs = require('fs');
function env() {
  const out = {};
  for (const line of fs.readFileSync(require('path').join(require('os').homedir(), '.dfhis-e2e-env'), 'utf8').split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}
async function installFuYinRoute(page) {
  await page.route('**/api/mic-bingan/fuYinDj/**', async route => {
    const url = new URL(route.request().url());
    const target = 'http://127.0.0.1:8080' + url.pathname.replace('/api/mic-bingan', '') + url.search;
    try {
      const response = await route.fetch({
        url: target,
        method: route.request().method(),
        postData: route.request().postData(),
        headers: { 'content-type': 'application/json' }
      });
      await route.fulfill({ response });
    } catch (e) {
      console.log('ROUTE_ERR', e.message);
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ returnCode: 0, returnMessage: e.message }) });
    }
  });
}
async function login(page, opts = {}) {
  const e = env();
  const system = opts.system || '200101';
  await page.goto('http://192.168.1.151:8015/login', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2500);
  const account = page.locator('input[placeholder="请输入账户/账号"]');
  await account.fill(e.DFHIS_USERNAME);
  await account.press('Tab');
  await page.waitForTimeout(3000);
  await page.locator('input[type=password]').fill(e.DFHIS_PASSWORD);
  await page.locator('input[placeholder="请选择系统"]').click();
  await page.waitForTimeout(1200);
  await page.getByText(new RegExp('【' + system + '】')).first().click();
  await page.waitForTimeout(800);
  const confirm = page.locator('button:visible', { hasText: '确认' }).first();
  if (await confirm.count()) await confirm.click();
  await page.waitForTimeout(600);
  const btn = page.locator('button:visible', { hasText: '登 录' }).first();
  await btn.click();
  await page.waitForTimeout(9000);
  return { url: page.url(), body: (await page.locator('body').innerText()).slice(0, 1200).replace(/\n+/g, ' | ') };
}
async function openPage(page) {
  await page.getByText('菜单', { exact: true }).first().click();
  await page.waitForTimeout(2000);
  await page.getByText('复印登记查询', { exact: true }).first().click();
  await page.waitForTimeout(5000);
}
module.exports = { env, login, installFuYinRoute, openPage };
