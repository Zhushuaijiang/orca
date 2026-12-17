const { chromium } = require('playwright-core');
const fs = require('fs');
const cred = fs.readFileSync('../.e2e_cred', 'utf8').split('\t')[1].trim();
(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--window-size=1720,950'] });
  const page = await browser.newPage({ viewport: { width: 1720, height: 950 } });
  await page.goto('http://localhost:9000/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 });
  await page.waitForTimeout(3000);
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA');
  await page.fill('input[placeholder="请输入您的密码"]', cred);
  await page.evaluate(() => document.querySelector('input[placeholder="请选择系统"]').click());
  await page.waitForTimeout(10000);
  await page.evaluate(() => {
    const t = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.includes('190101') && e.offsetParent);
    if (t) t.click();
  });
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    const b = [...document.querySelectorAll('button, span, div')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim().replace(/\s/g, '') === '登录' && e.offsetParent);
    if (b) b.click();
  });
  await page.waitForTimeout(20000);
  await page.goto('http://localhost:9000/apps/19/feiYongGl/shouFeiXm', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(12000);
  await page.evaluate(() => {
    const t = [...document.querySelectorAll('*')].find(e => e.children.length === 0 && e.innerText && e.innerText.trim() === '收费项目' && e.offsetParent);
    if (t) t.click();
  });
  await page.waitForTimeout(8000);
  // 点 新增 按钮
  const addClicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find(e => e.innerText && e.innerText.trim() === '新增' && e.offsetParent);
    if (b) { b.click(); return true } return false;
  });
  console.log('add clicked:', addClicked);
  await page.waitForTimeout(6000);
  // 抽屉已开，点第一行载入真实记录
  const rowInfo = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.dx-data-row')].filter(r => r.getBoundingClientRect().width > 0);
    if (!rows.length) return null;
    const r = rows[0].getBoundingClientRect();
    return { x: Math.min(r.x + 400, 1200), y: r.y + r.height / 2 };
  });
  if (rowInfo) await page.mouse.click(rowInfo.x, rowInfo.y);
  await page.waitForTimeout(8000);
  const state = await page.evaluate(() => {
    const drawer = document.querySelector('.shouFeiXmDrawer');
    const h = document.querySelector('.buChangYongQu__header');
    const xm = document.querySelector('.shouFeiXmDrawer input');
    return {
      drawerWidth: drawer ? getComputedStyle(drawer).width : null,
      collapse: h ? h.innerText.trim().replace(/\n/g, ' / ') : null,
      firstInput: xm ? xm.value : null
    };
  });
  console.log('state:', JSON.stringify(state));
  // 截图1：收起态（顶部可见标准名称位置）
  await page.screenshot({ path: 'shot-1-collapsed-top.png' });
  // 滚动到不常用区域
  await page.evaluate(() => { const h = document.querySelector('.buChangYongQu__header'); if (h) h.scrollIntoView({ block: 'center' }); });
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'shot-2-collapsed-region.png' });
  // 展开
  await page.evaluate(() => { const h = document.querySelector('.buChangYongQu__header'); if (h) h.click(); });
  await page.waitForTimeout(1500);
  await page.evaluate(() => { const h = document.querySelector('.buChangYongQu__header'); if (h) h.scrollIntoView({ block: 'start' }); });
  await page.waitForTimeout(800);
  await page.screenshot({ path: 'shot-3-expanded.png' });
  await browser.close();
})().catch(e => { console.error('FATAL', e); process.exit(1); });
