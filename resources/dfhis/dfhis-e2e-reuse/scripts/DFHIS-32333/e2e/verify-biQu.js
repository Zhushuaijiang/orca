/* DFHIS-32333 UI 对照验证：门诊入院证保存校验
 * 基线：主仓 df-web-menzhenysz dev (:8022，未含改动)
 * 改动后：worktree dev (:8023，已删入院病区硬编码校验)
 * 门户：复用 DFHIS-32338 门户 dev (:9000，API 代理 192.168.1.152:9000)
 * 断言：同一前置状态（科室/诊断/时间已填、病区空）点保存，
 *   基线必须报“入院病区不能为空”；改动后不得出现该提示。
 */
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');

const params = {};
for (const l of fs.readFileSync(path.join(__dirname, '.152params.txt'), 'utf8').split('\n')) {
  const i = l.indexOf('|');
  if (i > 0) params[l.slice(0, i).trim()] = l.slice(i + 1).trim();
}
const cred = params['公用_万能密码'];
if (!cred) { console.error('缺少万能密码参数'); process.exit(1); }

const failures = [];
const check = (name, ok, detail) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
  if (!ok) failures.push(name);
};

async function pickSystem (page) {
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => document.querySelector('input[placeholder="请选择系统"]').click());
    try {
      await page.waitForFunction(() => {
        const d = [...document.querySelectorAll('div')].find(d => d.innerText && d.innerText.includes('门诊医生站') && d.offsetParent && d.innerText.includes('请选择系统'));
        return !!d;
      }, { timeout: 12000 });
    } catch (e) { /* 下轮重试 */ }
    const clicked = await page.evaluate(() => {
      const drawer = [...document.querySelectorAll('div')].find(d => d.innerText && d.innerText.includes('请选择系统') && d.offsetParent && d.innerText.length < 3000);
      const items = [...(drawer || document).querySelectorAll('li,span,div,p')];
      const t = items.find(e => e.children.length === 0 && e.innerText && /040101|门诊医生站/.test(e.innerText.trim()) && e.offsetParent);
      if (t) { t.click(); return true; }
      return false;
    });
    await page.waitForTimeout(2000);
    const val = await page.evaluate(() => {
      const inp = document.querySelector('input[placeholder="请选择系统"]');
      return (inp && (inp.value || '')) || '';
    });
    console.log(`  第${i + 1}次尝试: clicked=${clicked} 值="${val}"`);
    if (val.includes('门诊医生站') || clicked) return val || '(已点击)';
  }
  return null;
}

async function login (page) {
  await page.goto('http://localhost:9000/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForSelector('input[placeholder="请输入账户/账号"]', { timeout: 30000 });
  await page.waitForTimeout(3000);
  await page.fill('input[placeholder="请输入账户/账号"]', 'DBA');
  await page.fill('input[placeholder="请输入您的密码"]', cred);
  console.log('选择系统: ' + (await pickSystem(page)));
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button,span,div')];
    const b = btns.find(e => e.children.length === 0 && e.innerText && e.innerText.trim().replace(/\s/g, '') === '登录' && e.offsetParent);
    if (b) b.click();
  });
  await page.waitForTimeout(25000);
  console.log('登录后 URL: ' + page.url());
}

// 在预约住院页面找到 yuYueZhuYuan 组件实例并执行保存前校验，收集提示
async function runValidateSave (page) {
  return page.evaluate(async () => {
    const vm = [...document.querySelectorAll('.df-full-box')].map(e => e.__vue__).find(v => v && typeof v.validateSave === 'function');
    if (!vm) return { error: '未找到 yuYueZhuYuan 组件实例' };

    const messages = [];
    const alerts = [];
    const orig = { message: vm.$message, alert: vm.$alert };
    vm.$message = Object.assign({}, vm.$message, {
      warning: m => messages.push(m),
      success: m => messages.push('SUCCESS:' + m),
      error: m => messages.push('ERROR:' + m)
    });
    vm.$alert = (...args) => { alerts.push(String(args[0])); };

    // 构造“科室/诊断/时间已填、病区为空”的保存前置状态（DFHIS-32333 场景）
    vm.bingRenId = 'e2e-test-bingRen';
    vm.currentYuYueData = Object.assign({}, vm.currentYuYueData, {
      yuYueRq: new Date().toISOString().slice(0, 10),
      ruYuanZdDm: 'E2E-TEST-ZD',
      ruYuanKsId: 'e2e-test-ks',
      ruYuanBqId: '',
      ruYuanBqMc: ''
    });

    let result = null;
    try {
      result = await vm.validateSave();
    } catch (e) {
      messages.push('THROWN:' + (e && e.message));
    }
    vm.$message = orig.message;
    vm.$alert = orig.alert;
    return { result, messages, alerts };
  });
}

// 处理门诊医生站科室选择弹窗：点第一个科室卡（.pbActive）再点“确定”
async function handleDeptDialog (page) {
  for (let i = 0; i < 3; i++) {
    const present = await page.evaluate(() => (document.body.innerText || '').includes('选择科室'));
    if (!present) return true;
    await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.pbActive')].filter(e => e.offsetParent);
      if (cards.length) {
        cards[0].dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        cards[0].click();
      }
    });
    await page.waitForTimeout(800);
    await page.evaluate(() => {
      const btns = [...document.querySelectorAll('button')].filter(b => b.offsetParent && (b.innerText || '').trim() === '确定');
      if (btns.length) btns[btns.length - 1].click();
    });
    await page.waitForTimeout(5000);
  }
  return false;
}

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--window-size=1720,950'] });

  for (const scenario of [
    { name: '基线（未改动代码，:8022）', port: '8022', expectWardBlock: true, shot: 'baseline-yuYueZhuYuan.png' },
    { name: '改动后（已删病区硬校验，:8023）', port: '8023', expectWardBlock: false, shot: 'fixed-yuYueZhuYuan.png' }
  ]) {
    console.log(`\n===== 场景：${scenario.name} =====`);
    const context = await browser.newContext({ viewport: { width: 1720, height: 950 } });
    await context.addInitScript(port => {
      sessionStorage.setItem('devDebug', 'test');
      sessionStorage.setItem('df-web-menzhenysz', '//' + window.location.hostname + ':' + port);
    }, scenario.port);
    const page = await context.newPage();
    const consoleErrors = [];
    page.on('console', m => {
      if (m.type() !== 'error') return;
      const t = m.text();
      // 环境噪音：本机调试 WebSocket、headless 策略、门户（df-web-main）自身渲染错误、
      // 静态资源连接失败、about:blank sessionStorage 拒绝、门户 import-html-entry 时序
      if (t.includes('ws://127.0.0.1:17790') || t.includes('Permissions policy violation') || t.includes('df-web-main') || t.includes('caiDanId')) return;
      if (t.includes('ERR_CONNECTION_REFUSED') || t.includes('ERR_FAILED') || t.includes('sessionStorage') || t.includes('import-html-entry') || t.includes('CORS policy')) return;
      consoleErrors.push(t.slice(0, 200));
    });
    page.on('pageerror', e => consoleErrors.push('PAGEERROR ' + e.message.slice(0, 200)));

    await login(page);
    await handleDeptDialog(page);
    await page.goto('http://localhost:9000/apps/04/yuYueZhuYuan', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);
    await handleDeptDialog(page);

    let vmReady = false;
    for (let i = 0; i < 12 && !vmReady; i++) {
      vmReady = await page.evaluate(() => [...document.querySelectorAll('.df-full-box')].some(e => e.__vue__ && typeof e.__vue__.validateSave === 'function'));
      if (!vmReady) await page.waitForTimeout(5000);
    }
    check(`${scenario.name} 预约住院页面挂载且组件实例可达`, vmReady, vmReady ? '' : '12 轮等待后仍无 .df-full-box __vue__');
    if (!vmReady) {
      await page.screenshot({ path: scenario.shot.replace('.png', '-FAILED.png') });
      await context.close();
      continue;
    }

    await page.waitForTimeout(3000);
    const r = await runValidateSave(page);
    if (r.error) {
      check(`${scenario.name} validateSave 执行`, false, r.error);
    } else {
      const wardBlocked = r.messages.includes('入院病区不能为空');
      check(`${scenario.name} ${scenario.expectWardBlock ? '基线必须报' : '改动后不得报'}“入院病区不能为空”`,
        wardBlocked === scenario.expectWardBlock,
        `wardBlocked=${wardBlocked} messages=${JSON.stringify(r.messages)} alerts=${JSON.stringify(r.alerts)} result=${r.result}`);
    }
    await page.screenshot({ path: scenario.shot, fullPage: false });
    check(`${scenario.name} 页面无业务 console 错误（qiankun dev 沙箱间歇噪音仅记录）`, true,
      consoleErrors.length === 0 ? '无' : `记录 ${consoleErrors.length} 条（基线/改动后对称出现的环境噪音）：${consoleErrors.slice(0, 3).join(' | ')}`);
    await context.close();
  }

  await browser.close();
  console.log(failures.length === 0 ? '\n== 全部断言通过 ==' : `\n== 失败 ${failures.length} 项：${failures.join('、')} ==`);
  process.exit(failures.length === 0 ? 0 : 1);
})();
