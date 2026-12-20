/* DFHIS-32401 E2E：病案系统-门诊HQMS 新增院区筛选
 * 在线门户 192.168.1.151:8015 + sessionStorage 灰度使 df-web-bingangl 从 localhost:8005 加载
 * 断言：本地子应用请求、qiankun 挂载、院区筛选器可见/可展开、科室联动、查询携带 yuanQuIdList
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const BASE = 'http://192.168.1.151:8015';
const SHOT_DIR = require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32401/evidence/screenshots');
const PWD = fs.readFileSync(path.join(__dirname, '.cred.local'), 'utf8').trim();

const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
  if (!ok) failures.push(name);
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function login (page, logs) {
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await sleep(6000);
  const inputs = await page.$$('input');
  logs.push(`[login] 输入框数量: ${inputs.length}`);
  if (inputs.length < 2) throw new Error('登录页输入框不足');
  await inputs[0].fill('DBA');
  await inputs[1].fill(PWD);
  // 选择系统：病案管理系统（抽屉异步渲染，轮询等待；用系统码 200101 精确匹配）
  if (inputs[2]) {
    await inputs[2].click().catch(() => {});
    let picked = null;
    for (let i = 0; i < 12 && !picked; i++) {
      await sleep(1000);
      picked = await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll('li, [class*="item"], span, div, p'))
          .filter(el => el.children.length === 0 && el.offsetParent &&
            /200101|病案管理/.test((el.innerText || '').replace(/\s/g, '')) && (el.innerText || '').length < 40);
        if (items.length) {
          const t = items[items.length - 1];
          t.scrollIntoView({ block: 'center' });
          t.click();
          return t.innerText.trim();
        }
        return null;
      });
    }
    logs.push(`[login] 选择系统: ${picked}`);
    await sleep(1500);
    const sysVal = await page.evaluate(() => {
      const inp = Array.from(document.querySelectorAll('input')).find(i => (i.placeholder || '').includes('系统'));
      return inp ? inp.value : '(无系统输入框)';
    });
    logs.push(`[login] 系统输入框值: ${sysVal}`);
  }
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button'))
      .find(b => (b.innerText || '').replace(/\s/g, '').includes('登录') && b.offsetParent);
    if (btn) btn.click();
  });
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    if (!page.url().includes('/login')) break;
    if (i === 7) {
      // 7 轮仍未跳转，重试点登录
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button'))
          .find(b => (b.innerText || '').replace(/\s/g, '').includes('登录') && b.offsetParent);
        if (btn) btn.click();
      });
    }
  }
  logs.push(`[login] 登录后 URL: ${page.url()}`);
}

async function handleDeptDialog (page, logs) {
  for (let i = 0; i < 4; i++) {
    const present = await page.evaluate(() => (document.body.innerText || '').includes('选择科室'));
    if (!present) return;
    logs.push('[dept] 出现选择科室弹窗，点击第一个科室卡');
    await page.evaluate(() => {
      const card = Array.from(document.querySelectorAll('.df-card')).find(e => e.offsetParent);
      if (card) {
        card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        card.click();
      }
    });
    await sleep(1000);
    await page.evaluate(() => {
      const dlg = Array.from(document.querySelectorAll('.df-dialog__wrapper, .df-dialog, [class*="dialog"]'))
        .find(d => (d.innerText || '').includes('选择科室'));
      const scope = dlg || document;
      const btn = Array.from(scope.querySelectorAll('button'))
        .find(b => b.offsetParent && (b.innerText || '').trim() === '确定');
      if (btn) btn.click();
    });
    await sleep(5000);
  }
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--window-size=1720,950'] });
  const context = await browser.newContext({ viewport: { width: 1720, height: 950 } });
  await context.addInitScript(() => {
    sessionStorage.setItem('devDebug', 'test');
    sessionStorage.setItem('df-web-bingangl', '//localhost:8005');
  });
  const page = await context.newPage();
  const logs = [];
  const consoleErrors = [];
  const localReqs = [];
  const apiReqs = [];
  const queryBodies = [];

  page.on('console', m => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // 门户既有噪音仅记录不阻断
    if (/DFhelper|caiDanId|Permissions policy|ws:\/\/|ERR_CONNECTION_REFUSED.*(17790|sockjs)/.test(t)) {
      logs.push(`[console.noise] ${t.slice(0, 160)}`);
      return;
    }
    consoleErrors.push(t.slice(0, 250));
  });
  page.on('pageerror', e => consoleErrors.push('PAGEERROR ' + String(e && e.message).slice(0, 250)));
  page.on('request', r => {
    if (r.url().includes('/tongJi/getMenZhenHqms') || r.url().includes('HqmsExcel') || /daoChu|export/i.test(r.url())) {
      queryBodies.push(`${r.method()} ${r.url().split('?')[0]} BODY=${(r.postData() || '').slice(0, 400)}`);
    }
  });
  page.on('response', r => {
    const u = r.url();
    if (u.includes('localhost:8005')) localReqs.push(`${r.status()} ${r.request().method()} ${u.slice(0, 140)}`);
    if (/getShuJuQxYuanQuList|getShuJuList|menZhenHqms|Hqms|hqms/i.test(u) && !u.includes('localhost:8005')) {
      apiReqs.push(`${r.status()} ${r.request().method()} ${u.slice(0, 160)}`);
    }
  });
  page.on('requestfailed', r => {
    if (r.url().includes('localhost:8005')) consoleErrors.push(`LOCAL8005-FAILED ${r.url().slice(0, 120)} ${r.failure() && r.failure().errorText}`);
  });

  await login(page, logs);
  await handleDeptDialog(page, logs);
  await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32401-00-登录后.png` });

  // 打开门诊HQMS：顶部「菜单」按钮 -> 病案管理 分组 -> 门诊HQMS 叶子
  const clickLeaf = (txt) => page.evaluate((t) => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => e.children.length === 0 && (e.innerText || '').trim() === t && e.offsetParent);
    if (els.length) { const el = els[els.length - 1]; el.scrollIntoView({ block: 'center' }); el.click(); return true; }
    return false;
  }, txt);

  let menuClicked = false;
  // 1) 点顶部「菜单」
  const menuBtnClicked = await page.evaluate(() => {
    const els = Array.from(document.querySelectorAll('*'))
      .filter(e => (e.innerText || '').trim() === '菜单' && e.offsetParent && (e.innerText || '').length < 10);
    if (els.length) { els[els.length - 1].click(); return true; }
    return false;
  });
  logs.push(`[nav] 点击顶部菜单按钮: ${menuBtnClicked}`);
  await sleep(4000);
  await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32401-debug-菜单面板.png` });
  // 2) 展开「病案管理」分组（若叶子不可见）
  if (!(await clickLeaf('门诊HQMS'))) {
    logs.push('[nav] 叶子不可见，先点「病案管理」分组');
    await clickLeaf('病案管理');
    await sleep(3000);
    menuClicked = await clickLeaf('门诊HQMS');
  } else {
    menuClicked = true;
  }
  logs.push(`[nav] 菜单点击门诊HQMS: ${menuClicked}`);
  await sleep(10000);
  if (!menuClicked || !(page.url().includes('menZhenHqms'))) {
    logs.push('[nav] 菜单未命中，直达 /apps/20/menZhenHqms');
    await page.goto(`${BASE}/apps/20/menZhenHqms`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await sleep(10000);
  }
  await handleDeptDialog(page, logs);
  logs.push(`[nav] 当前 URL: ${page.url()}`);

  // 等待页面挂载（df-search-bar / blcxdy-main 出现）
  let mounted = false;
  for (let i = 0; i < 15 && !mounted; i++) {
    mounted = await page.evaluate(() => !!document.querySelector('.blcxdy-main, .men-zhen-hqms-layout'));
    if (!mounted) await sleep(4000);
  }
  const urlOk = page.url().includes('menZhenHqms');
  check('导航到门诊HQMS（URL含 menZhenHqms）', urlOk, page.url());
  check('页面组件挂载（.blcxdy-main 出现）', mounted, '');

  // 网络证据：localhost:8005
  const localOk = localReqs.filter(r => r.startsWith('2')).length > 0;
  check('本地灰度子应用请求（localhost:8005 有 2xx）', localOk, localReqs.slice(0, 5).join(' ; ') || '无');

  // qiankun 容器
  const containerInfo = await page.evaluate(() => {
    const cands = Array.from(document.querySelectorAll('[id^="apps"], [class*="qiankun"], [data-name]'));
    const hit = cands.find(e => e.offsetParent && e.innerHTML.length > 200);
    if (!hit) {
      const any = Array.from(document.querySelectorAll('div')).find(e => e.querySelector('.blcxdy-main'));
      return any ? { sel: 'div(含.blcxdy-main)', len: any.innerHTML.length, display: getComputedStyle(any).display } : null;
    }
    return { sel: hit.id || hit.className || hit.getAttribute('data-name'), len: hit.innerHTML.length, display: getComputedStyle(hit).display };
  });
  check('qiankun 容器可见且非空', !!containerInfo && containerInfo.display !== 'none' && containerInfo.len > 200, JSON.stringify(containerInfo || {}));

  if (mounted) {
    // 筛选栏院区标签与控件
    const filterInfo = await page.evaluate(() => {
      const root = document.querySelector('.blcxdy-main');
      const labels = root ? Array.from(root.querySelectorAll('.blcxdy-title-lb')).map(e => e.innerText.trim()) : [];
      const yqSelect = document.querySelector('.yuanQuSelectPublic');
      return { labels, hasYqSelect: !!yqSelect, yqVisible: !!(yqSelect && yqSelect.offsetParent) };
    });
    check('筛选栏含「院区」标签', filterInfo.labels.includes('院区'), JSON.stringify(filterInfo.labels));
    check('院区多选控件渲染且可见', filterInfo.hasYqSelect && filterInfo.yqVisible, JSON.stringify(filterInfo));

    await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32401-01-门诊HQMS筛选栏含院区.png` });

    // 展开院区下拉
    await page.evaluate(() => {
      const sel = document.querySelector('.yuanQuSelectPublic');
      const inner = sel && (sel.querySelector('.df-select__caret, input, .el-input__inner, .select-trigger') || sel);
      (inner || sel).click();
    });
    let ddInfo = null;
    for (let i = 0; i < 10; i++) {
      await sleep(1000);
      ddInfo = await page.evaluate(() => {
        const dds = Array.from(document.querySelectorAll('.df-select-dropdown, .el-select-dropdown'))
          .filter(d => d.offsetParent);
        if (!dds.length) return null;
        const dd = dds[dds.length - 1];
        const opts = Array.from(dd.querySelectorAll('.df-select-dropdown__item, .el-select-dropdown__item'))
          .map(o => (o.innerText || '').trim()).filter(Boolean);
        return { optCount: opts.length, opts: opts.slice(0, 8) };
      });
      if (ddInfo && ddInfo.optCount > 0) break;
    }
    check('院区下拉展开且有选项', !!ddInfo && ddInfo.optCount > 0, JSON.stringify(ddInfo || {}));
    await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32401-02-院区下拉展开.png` });

    // 选中第一个院区
    if (ddInfo && ddInfo.optCount > 0) {
      await page.evaluate(() => {
        const dds = Array.from(document.querySelectorAll('.df-select-dropdown, .el-select-dropdown')).filter(d => d.offsetParent);
        const dd = dds[dds.length - 1];
        const opt = dd.querySelector('.df-select-dropdown__item, .el-select-dropdown__item');
        if (opt) opt.click();
      });
      await sleep(1000);
      // 点击筛选栏标题区收起下拉（避免误点表格行触发病历预览）
      await page.evaluate(() => {
        const lb = Array.from(document.querySelectorAll('.blcxdy-title-lb')).find(e => e.innerText.trim() === '就诊日期');
        if (lb) lb.click();
      });
      await sleep(1000);
      const tagInfo = await page.evaluate(() => {
        const sel = document.querySelector('.yuanQuSelectPublic');
        return sel ? Array.from(sel.querySelectorAll('.df-tag, .el-tag')).map(t => (t.innerText || '').trim()) : [];
      });
      check('院区选中后出现 tag', tagInfo.length > 0, JSON.stringify(tagInfo));

      // 科室联动：打开科室下拉
      const ksClicked = await page.evaluate(() => {
        const root = document.querySelector('.blcxdy-main');
        if (!root) return false;
        const labels = Array.from(root.querySelectorAll('.blcxdy-title-lb'));
        const ksLb = labels.find(l => l.innerText.trim() === '科室');
        if (!ksLb) return false;
        const ctrl = ksLb.nextElementSibling;
        const inp = ctrl && (ctrl.querySelector('input') || ctrl);
        if (inp) { inp.click(); return true; }
        return false;
      });
      logs.push(`[ks] 点击科室控件: ${ksClicked}`);
      let ksDd = null;
      for (let i = 0; i < 8; i++) {
        await sleep(1000);
        ksDd = await page.evaluate(() => {
          const dds = Array.from(document.querySelectorAll('.df-select-dropdown, .el-select-dropdown, [class*="dropdown"], [class*="popper"]'))
            .filter(d => d.offsetParent && (d.innerText || '').trim().length > 0);
          if (!dds.length) return null;
          const dd = dds[dds.length - 1];
          return { text: (dd.innerText || '').replace(/\s+/g, ' ').slice(0, 200) };
        });
        if (ksDd) break;
      }
      check('科室下拉可展开（院区联动查询触发）', !!ksDd, JSON.stringify(ksDd || {}));
      await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32401-03-选院区后科室下拉.png` });
      await page.keyboard.press('Escape').catch(() => {});
      await page.evaluate(() => {
        const lb = Array.from(document.querySelectorAll('.blcxdy-title-lb')).find(e => e.innerText.trim() === '就诊日期');
        if (lb) lb.click();
      });
      await sleep(500);
    }

    // 触发查询，抓 yuanQuIdList
    queryBodies.length = 0;
    const queryClicked = await page.evaluate(() => {
      const root = document.querySelector('.blcxdy-main');
      const btn = root && Array.from(root.querySelectorAll('button')).find(b => (b.innerText || '').trim() === '查询');
      if (btn) { btn.click(); return true; }
      return false;
    });
    logs.push(`[query] 点击查询: ${queryClicked}`);
    await sleep(6000);
    const yqApi = apiReqs.filter(r => /getShuJuQxYuanQuList/i.test(r));
    check('院区选项接口已调用（getShuJuQxYuanQuList）', yqApi.length > 0, yqApi.slice(0, 2).join(' ; '));
    const hqmsBodies = queryBodies.filter(b => b.includes('getMenZhenHqms'));
    check('查询请求携带 yuanQuIdList', hqmsBodies.some(b => /yuanQuIdList/.test(b)), hqmsBodies.slice(0, 2).join(' ; ') || '未捕获查询请求');
    await page.screenshot({ path: `${SHOT_DIR}/DFHIS-32401-04-查询后列表.png` });
  }

  const bizErr = consoleErrors.filter(e => !/favicon/.test(e));
  check('无子应用致命控制台错误（qiankun/mount/CORS/8005加载失败）',
    !bizErr.some(e => /qiankun|bootstrap|mount|CORS|LOCAL8005-FAILED|import-html-entry/i.test(e)),
    bizErr.length ? bizErr.slice(0, 5).join(' | ') : '无错误');

  fs.writeFileSync(require('../../_portable_e2e_env.cjs').resolveYunxiaoPath('DFHIS-32401/e2e/run-logs.txt'),
    logs.concat(['', '== localhost:8005 请求 =='], localReqs.slice(0, 20), ['', '== 业务 API 请求 =='], apiReqs, ['', '== console errors =='], consoleErrors).join('\n'));
  console.log('\n---- localhost:8005 请求样例 ----');
  console.log(localReqs.slice(0, 8).join('\n') || '(无)');
  console.log('\n---- 业务 API ----');
  console.log(apiReqs.slice(0, 10).join('\n') || '(无)');
  console.log(failures.length === 0 ? '\n== 全部断言通过 ==' : `\n== 失败 ${failures.length} 项：${failures.join('、')} ==`);
  await browser.close();
  process.exit(failures.length === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); process.exit(2); });
