const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { login, installFuYinRoute, openPage } = require('./setup');

const SHOTS = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-33089/evidence/screenshots');
const NOTE = 'E2E-' + Date.now();
const DICT_CODE = 'ZZTEST' + Date.now().toString().slice(-6);

function log(...args) { console.log(...args); }

async function fillItem(dialog, page, label, value) {
  const item = dialog.locator('.df-form-item').filter({
    has: page.locator('.df-form-item__label', { hasText: new RegExp('^\\s*' + label + '\\s*$') })
  }).first();
  await item.locator('input, textarea').first().fill(String(value));
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1680, height: 1000 } });
  await context.addInitScript(() => {
    if (!window.chrome) window.chrome = { runtime: {} };
    sessionStorage.setItem('devDebug', 'test');
    sessionStorage.setItem('df-web-bingangl', 'http://127.0.0.1:8005/');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await installFuYinRoute(page);

  const loginResult = await login(page);
  log('LOGIN_URL', loginResult.url);
  await openPage(page);
  const app = page.locator('#micro-app');
  await app.locator('.df-table__row').first().waitFor({ timeout: 15000 }).catch(() => {});
  const header = await app.locator('.df-table').first().innerText();
  assert(header.includes('登记号') && header.includes('出院日期') && header.includes('备注'), 'registration table headers');
  log('REG_PAGE_URL', page.url());
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-registration-list.png'), fullPage: true });

  // open patient picker
  await app.locator('button', { hasText: '新增登记' }).first().click();
  const patientDialog = page.locator('.df-dialog:visible').filter({ hasText: '选择患者' }).last();
  await patientDialog.waitFor({ timeout: 10000 });
  await patientDialog.locator('button', { hasText: '查询' }).first().click();
  await page.waitForTimeout(2500);
  const patientRow = patientDialog.locator('.df-table__row').first();
  await patientRow.waitFor({ timeout: 10000 });
  const patientText = await patientRow.innerText();
  log('PATIENT_ROW', patientText.replace(/\s+/g, ' ').slice(0, 160));
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-patient-picker.png'), fullPage: true });
  await patientRow.locator('button', { hasText: '选择' }).first().click();

  const formDialog = page.locator('.df-dialog:visible').filter({ hasText: '新增复印登记' }).last();
  await formDialog.waitFor({ timeout: 10000 });
  await fillItem(formDialog, page, '委托人', '自动化委托人');
  const relation = formDialog.locator('.df-form-item').filter({
    has: page.locator('.df-form-item__label', { hasText: /^\s*与患者关系\s*$/ })
  }).first();
  await relation.locator('.df-select').first().click();
  await page.locator('.df-select-dropdown:visible .df-select-dropdown__item', { hasText: '本人' }).first().click();
  await fillItem(formDialog, page, '证件号码', '110101199001011234');
  await fillItem(formDialog, page, '委托人电话', '13800000000');
  await fillItem(formDialog, page, '委托人地址', '自动化测试地址');
  await fillItem(formDialog, page, '复印页数', '2');
  await fillItem(formDialog, page, '复印份数', '1');
  await fillItem(formDialog, page, '金额', '10');
  await fillItem(formDialog, page, '备注', NOTE);
  await formDialog.locator('.df-checkbox').filter({ hasText: '住院病案首页' }).first().click();
  await formDialog.locator('.df-checkbox').filter({ hasText: '出院记录' }).first().click();
  await formDialog.locator('.df-checkbox').filter({ hasText: '自己保存' }).first().click();
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-registration-form.png'), fullPage: true });
  await formDialog.locator('button', { hasText: '保存' }).first().click();
  await page.locator('.df-message', { hasText: '保存成功' }).first().waitFor({ timeout: 15000 });
  log('SAVE_OK', NOTE);
  await page.waitForTimeout(2000);

  const savedRow = app.locator('.df-table__row').filter({ hasText: NOTE }).first();
  await savedRow.waitFor({ timeout: 15000 });
  const savedText = await savedRow.innerText();
  log('SAVED_ROW', savedText.replace(/\s+/g, ' ').slice(0, 220));
  assert(savedText.includes('自动化委托人'), 'saved row delegate');
  assert(savedText.includes('住院病案首页'), 'saved row contents');
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-registration-saved.png'), fullPage: true });

  // detail
  await savedRow.click();
  await app.locator('button', { hasText: '查看明细' }).first().click();
  const detailDialog = page.locator('.df-dialog:visible').filter({ hasText: '复印登记明细' }).last();
  await detailDialog.waitFor({ timeout: 10000 });
  const detailText = await detailDialog.innerText();
  log('DETAIL', detailText.replace(/\s+/g, ' ').slice(0, 400));
  assert(detailText.includes('住院病案首页') && detailText.includes('自己保存'), 'detail items');
  assert(detailText.includes('正常'), 'detail status');
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-registration-detail.png'), fullPage: true });
  await detailDialog.locator('button', { hasText: '关闭' }).first().click();
  await page.waitForTimeout(800);

  // void
  await savedRow.click();
  await app.locator('button', { hasText: '作废' }).first().click();
  const confirmText = await page.locator('.df-message-box:visible').first().innerText().catch(() => '');
  log('CONFIRM', confirmText.replace(/\s+/g, ' ').slice(0, 120));
  assert(confirmText.includes('是否确定作废'), 'void confirm text');
  await page.locator('.df-message-box:visible button', { hasText: '确定' }).first().click();
  await page.locator('.df-message', { hasText: '作废成功' }).first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(2000);
  const voidedRow = app.locator('.df-table__row').filter({ hasText: NOTE }).first();
  const voidedText = await voidedRow.innerText();
  log('VOIDED_ROW', voidedText.replace(/\s+/g, ' ').slice(0, 220));
  assert(voidedText.includes('已作废'), 'voided status');
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-registration-voided.png'), fullPage: true });

  // dictionary page
  await app.locator('button', { hasText: '复印项目字典' }).first().click();
  await page.waitForTimeout(5000);
  assert(page.url().includes('/fu-yin-yi-lan-biao'), 'dictionary route');
  const dictRows = await app.locator('.df-table__row').count();
  const dictTableText = await app.locator('.df-table').last().innerText();
  log('DICT_ROWS', dictRows, dictTableText.replace(/\s+/g, ' ').slice(-40));
  assert(dictRows === 20, 'dictionary page one rows');
  const dictXText = await app.locator('.df-x-table').last().innerText();
  assert(dictXText.includes('共 24 条'), 'dictionary total rows');
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-dictionary-list.png'), fullPage: true });

  await app.locator('button', { hasText: '新增项目' }).first().click();
  const dictDialog = page.locator('.df-dialog:visible').filter({ hasText: '新增项目' }).last();
  await dictDialog.waitFor({ timeout: 10000 });
  await fillItem(dictDialog, page, '项目编码', DICT_CODE);
  await fillItem(dictDialog, page, '项目名称', '自动化测试项目');
  await dictDialog.locator('button', { hasText: '保存' }).first().click();
  await page.locator('.df-message', { hasText: '保存成功' }).first().waitFor({ timeout: 15000 });
  await page.waitForTimeout(1500);
  const dictRow = app.locator('.df-table__row').filter({ hasText: DICT_CODE }).first();
  await dictRow.waitFor({ timeout: 15000 });
  log('DICT_ADDED', (await dictRow.innerText()).replace(/\s+/g, ' ').slice(0, 160));
  await dictRow.locator('button', { hasText: '停用' }).first().click();
  await page.locator('.df-message-box:visible button', { hasText: '确定' }).first().click();
  await page.locator('.df-message', { hasText: '停用成功' }).first().waitFor({ timeout: 15000 });
  await page.waitForFunction(code => {
    const rows = [...document.querySelectorAll('#micro-app .df-table__row')];
    const row = rows.find(r => r.innerText.includes(code));
    return !!row && row.innerText.includes('0 停用');
  }, DICT_CODE, { timeout: 15000 });
  const disabledText = await app.locator('.df-table__row').filter({ hasText: DICT_CODE }).first().innerText();
  log('DICT_DISABLED', disabledText.replace(/\s+/g, ' ').slice(0, 160));
  assert(disabledText.includes('0 停用'), 'dictionary disabled');
  await page.screenshot({ path: path.join(SHOTS, 'dfhis-33089-dictionary-disabled.png'), fullPage: true });

  fs.writeFileSync(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-33089/e2e/last-run.json'), JSON.stringify({ NOTE, DICT_CODE, errors }, null, 2));
  log('ERRORS', JSON.stringify(errors.filter(e => !/专用浏览器|AppActivated/.test(e))));
  log('DONE');
  await browser.close();
})().catch(async e => { console.error('FAILED', e.stack); process.exit(1); });
