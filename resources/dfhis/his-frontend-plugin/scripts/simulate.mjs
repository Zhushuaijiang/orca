#!/usr/bin/env node
/**
 * simulate.mjs —— 本地模拟 HIS 插件运行时，跑通插件并输出“调用例子”
 *
 * 用法：
 *   node simulate.mjs <插件目录|plugin.js> [选项]
 *
 * 选项：
 *   --fixture menzhen|zhuyuan|login|dict|<路径>   锚点入参夹具（默认 menzhen）
 *   --scenario ok|block|error|500|down|slow       模拟第三方返回（默认 ok）
 *   --respond '{"code":0,"data":{"req":2}}'       直接用自定义返回体
 *   --input  '{"bingRenId":"BR001",...}'          直接给入参 JSON
 *   --verbose                                     打印完整入参与返回
 *
 * 做的事：
 *   1. 启动本地 mock HTTP 服务，接管插件里所有 request/fetch 调用
 *   2. 注入平台内置方法（request/message/openDialog/logInfo/getUserInfo/pluginUtils）
 *   3. 按 manifest.files 顺序加载插件文件（模拟多文件插件）
 *   4. 调用 performAction(fixture)，校验契约 {result,errorMsg,status}
 *   5. 打印调用轨迹（请求/提示/弹窗）+ 返回体 + 可复制的调用例子
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ---------------- 参数 ---------------- */
const argv = process.argv.slice(2);
const target = argv[0];
if (!target) { console.error('用法: node simulate.mjs <插件目录|plugin.js> [--fixture menzhen] [--scenario ok]'); process.exit(1); }
const opt = {};
for (let i = 1; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) continue;
  const k = a.slice(2);
  if (k === 'verbose') { opt[k] = true; continue; }
  opt[k] = argv[++i];
}

/* ---------------- 解析插件文件 ---------------- */
const dir = fs.existsSync(target) && fs.statSync(target).isDirectory() ? target : path.dirname(target);
let files;
if (fs.existsSync(target) && fs.statSync(target).isDirectory()) {
  const mfPath = path.join(target, 'manifest.json');
  if (fs.existsSync(mfPath)) {
    const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    files = (mf.files || ['main.js']).map(f => path.join(target, f));
  } else {
    files = fs.readdirSync(target).filter(f => f.endsWith('.js')).sort().map(f => path.join(target, f));
  }
} else {
  files = [target];
}
files = files.filter(f => fs.existsSync(f));
if (!files.length) { console.error('未找到插件 JS 文件'); process.exit(1); }

/* ---------------- 夹具 ---------------- */
const FIXTURES = {
  /* 真实生产形态（gy_chajian_file 在线插件实证）：maoDianDm + recordSet */
  menzhen: {
    maoDianDm: '2', xiTongId: '10',
    recordSet: {
      bingRenXx: { brxm: '王小明', xb: '男', nianLing: '34', nl: '34', zs: '头痛3天', xbs: '现病史', tgjc: '体格检查', jiuZhenZt: '0', jiuZhenId: 'JZ001', bingRenId: 'BR001' },
      zhenDuanList: [{ zdmc: '高血压', icdBm: 'I10.x00' }],
      mzChuFangList: [{ chuFangId: 'CF001', yiZhu: [{ yzmc: '阿司匹林片', yzlx: '西药', kssj: '2025-01-01' }, { yzmc: 'CT平扫', yzlx: '检查' }], dtoMzYiZhuKlList: [{ ypmc: '阿司匹林片' }] }],
      jianChaSqdList: [{ sqdmc: '胸部CT' }], jianYanSqdList: [{ sqdmc: '血常规', jyjg: 'WBC 12.3' }],
      shouShuXXList: [], tiZhenXx: { ksdm: '0301', ksmc: '儿科' }
    }
  },
  /* 旧文档形态（gy_maodian.maodianms 描述） */
  menzhenLegacy: {
    anchor: '2', xiTongId: '10', bingRenId: 'BR001', jiuZhenId: 'JZ001',
    menZhenBl: {
      bingrenXx: { brxm: '王小明', xb: '男', nl: '34', zs: '头痛3天', xbs: '现病史', tgjc: '体格检查' },
      zhenDuanList: [{ zdmc: '高血压', icdBm: 'I10.x00' }],
      chuFangList: [{ yiZhu: [{ yzmc: '阿司匹林片', yzlx: '西药', kssj: '2025-01-01' }, { yzmc: 'CT平扫', yzlx: '检查' }] }],
      jianChaSqdList: [{ sqdmc: '胸部CT' }], jianYanSqdList: [{ sqdmc: '血常规', jyjg: 'WBC 12.3' }],
      shouShuXXList: [], tiZhenXx: { ksdm: '0301', ksmc: '儿科' }
    }
  },
  zhuyuan: {
    anchor: '199', xiTongId: '10', bingRenId: 'BR002', bingRenZyId: 'ZY002',
    recordSet: {
      bingRenXx: { brxm: '李建国', xb: '女', nianLing: '58', bingRenId: 'BR002', bingRenZyId: 'ZY002' },
      zhenDuanList: [{ zdmc: '社区获得性肺炎' }],
      zyChuFangList: [{ yiZhu: [{ yzmc: '头孢呋辛钠', yzlx: '西药', kssj: '2025-02-01' }, { yzmc: '胸部正位片', yzlx: '检查' }] }]
    }
  },
  login: { anchor: '65', xiTongId: '10', user: { yhbh: 'YG001', yxm: '张医生', ksdm: '0301', ksmc: '内科' }, recordSet: { bingRenXx: {} } },
  dict: { anchor: '226', xiTongId: '10', bingRenId: '', recordSet: {}, dict: { lbdm: 'YP', dmmc: '阿莫西林胶囊', dm: 'YP0001' }, user: { yhbh: 'YG001', ksdm: '0301' } }
};

let input;
if (opt.input) input = JSON.parse(opt.input);
else {
  const fx = opt.fixture || 'menzhen';
  if (FIXTURES[fx]) input = FIXTURES[fx];
  else if (fs.existsSync(fx)) input = JSON.parse(fs.readFileSync(fx, 'utf8'));
  else { console.error('未知 fixture: ' + fx + '（可选 ' + Object.keys(FIXTURES).join('/') + ' 或传文件路径）'); process.exit(1); }
}

/* ---------------- mock 服务 ---------------- */
const SCENARIO = {
  ok:    { status: 200, body: { code: 0, msg: '成功', data: { req: 0 } } },
  block: { status: 200, body: { code: 0, msg: '成功', data: { req: 2, hit: true } } },
  error: { status: 200, body: { code: 1, msg: '第三方处理失败' } },
  500:   { status: 500, body: { error: 'internal error' } },
  slow:  { status: 200, body: { code: 0, msg: '成功', data: { req: 0 } }, delay: 30000 }
};
const scenario = opt.scenario || 'ok';
if (scenario !== 'down' && !SCENARIO[scenario] && !opt.respond) {
  console.error('未知 scenario: ' + scenario + '（可选 ok/block/error/500/slow/down）'); process.exit(1);
}

const trace = { requests: [], messages: [], dialogs: [], buttons: [], logs: [] };
let mockPort = 0;
let server;
if (scenario !== 'down') {
  server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      let body = raw; try { body = JSON.parse(raw); } catch (e) {}
      trace.requests.push({ url: req.url, method: req.method, body });
      const conf = opt.respond ? { status: Number(opt.status || 200), body: JSON.parse(opt.respond) } : SCENARIO[scenario];
      const send = () => {
        res.writeHead(conf.status, { 'Content-Type': 'application/json' });
        res.end(typeof conf.body === 'string' ? conf.body : JSON.stringify(conf.body));
      };
      if (conf.delay) setTimeout(send, conf.delay); else send();
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  mockPort = server.address().port;
}
const base = 'http://127.0.0.1:' + (mockPort || 1);

/* ---------------- 沙箱：模拟平台注入 ---------------- */
function fakeEl() {
  return { style: { cssText: '' }, appendChild() {}, textContent: '', src: '', onclick: null, id: '' };
}
const sandbox = {
  console: opt.verbose ? console : { log: (...a) => trace.logs.push(a.join(' ')), info: () => {}, warn: () => {}, error: (...a) => trace.logs.push('[err] ' + a.join(' ')) },
  fetch: (url, init) => fetch(String(url).replace(/^http:\/\/[^/]+/, base), init),
  AbortController, setTimeout, clearTimeout,
  request: ({ url, method, data, headers, timeout }) => {
    const p = fetch(String(url).replace(/^http:\/\/[^/]+/, base), {
      method: method || 'POST',
      headers: headers || { 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data)
    }).then(async r => {
      const t = await r.text();
      let parsed = t; try { parsed = JSON.parse(t); } catch (e) {}
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return { data: parsed };
    });
    return p;
  },
  message: (o) => trace.messages.push(o && o.message ? o.message : JSON.stringify(o)),
  openDialog: (o) => trace.dialogs.push(o),
  dialogResolve: (v) => trace.dialogs.push({ resolved: v }),
  logInfo: { info: (m, o) => trace.logs.push('[info] ' + m), error: (m, o) => trace.logs.push('[error] ' + m) },
  getUserInfo: () => ({ yhbh: 'YG001', yxm: '张医生', ksdm: '0301', ksmc: '内科', deptCode: '0301', deptName: '内科', userName: '张医生' }),
  pluginUtils: { addButton: (o) => trace.buttons.push(o) },
  document: {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => fakeEl(),
    body: { appendChild() {} }
  }
};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;

/* ---------------- DfApp 运行时模拟（在线编辑器格式的插件从这里解构内置方法） ---------------- */
let capturedResult, capturedError;
const cfgFile = path.join(dir, 'config.json');
let pluginConfig = {};
try { pluginConfig = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch (e) {}
sandbox.DfApp = {
  plugin: {
    logInfo: sandbox.logInfo,
    message: sandbox.message,
    openDialog: sandbox.openDialog,
    dialogResolve: sandbox.dialogResolve,
    dialogReject: (e) => trace.dialogs.push({ rejected: String(e) }),
    request: sandbox.request,
    pluginUtils: sandbox.pluginUtils,
    getUserInfo: sandbox.getUserInfo,
    pluginConfig,
    inputParams: JSON.stringify(input),
    performAction: (p) => Promise.resolve(p).then(
      (r) => { capturedResult = r; return r; },
      (e) => { capturedError = e; throw e; }
    )
  }
};
vm.createContext(sandbox);

/* ---------------- 加载插件（多文件顺序执行） ---------------- */
try {
  for (const f of files) {
    const code = fs.readFileSync(f, 'utf8').replace(/\bhttp:\/\/127\.0\.0\.1:\d+/g, base);
    new vm.Script(code, { filename: path.basename(f) }).runInContext(sandbox);
  }
} catch (e) {
  console.error('❌ 插件加载失败: ' + e.message + '\n' + (e.stack || ''));
  process.exit(1);
}
const plugin = sandbox.window.PLUGIN || (typeof sandbox.performAction === 'function' ? { performAction: sandbox.performAction } : null);
if (!plugin) { console.error('❌ 未找到 performAction 入口（编辑器格式：顶层 async function performAction）'); process.exit(1); }
if (typeof plugin.performAction !== 'function') { console.error('❌ 插件缺少 performAction 入口'); process.exit(1); }

/* ---------------- 执行：平台语义 = 自动调用顶层 performAction（已解析对象入参） ---------------- */
const t0 = Date.now();
let result, thrown = null;
const fn = typeof sandbox.performAction === 'function' ? sandbox.performAction : null;
if (fn) {
  try { result = await fn(input); }          // 平台自动调用；DfApp.plugin.performAction 仅为回调通道
  catch (e) { thrown = e; }
} else {
  try { result = await plugin.performAction(input); }   // 兼容旧 window.PLUGIN 风格
  catch (e) { thrown = e; }
}
const cost = Date.now() - t0;

/* ---------------- 报告 ---------------- */
const line = (s) => console.log(s);
line('');
line('════════ 模拟运行 ════════');
line('插件文件: ' + files.map(f => path.basename(f)).join(' → '));
let archetypeName = plugin.archetype || '-';
try { archetypeName = plugin.archetype || JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).archetype || '-'; } catch (e) {}
line('原型: ' + archetypeName);
line('场景: ' + (opt.respond ? '自定义返回 ' + opt.respond : scenario) + '　夹具: ' + (opt.fixture || (opt.input ? 'inline' : 'menzhen')));
line('耗时: ' + cost + 'ms');
line('');

if (thrown) {
  line('❌ performAction 抛出异常: ' + thrown.message);
  line(thrown.stack || '');
  if (server) await new Promise(r => server.close(r));
  process.exit(1);
}

line('—— 调用轨迹 ——');
line('请求 ' + trace.requests.length + ' 次:');
trace.requests.forEach((r, i) => {
  line('  ' + (i + 1) + ') ' + r.method + ' ' + r.url);
  if (opt.verbose) line('     body: ' + JSON.stringify(r.body));
});
if (trace.messages.length) { line('提示 message ' + trace.messages.length + ' 条:'); trace.messages.forEach(m => line('  · ' + m)); }
if (trace.dialogs.length)   { line('弹窗 openDialog ' + trace.dialogs.length + ' 次:'); trace.dialogs.forEach(d => line('  · ' + JSON.stringify(d))); }
if (trace.buttons.length)   { line('按钮注入 ' + trace.buttons.length + ' 个: ' + trace.buttons.map(b => b.text).join(',')); }
if (opt.verbose && trace.logs.length) { line('日志 ' + trace.logs.length + ' 条:'); trace.logs.forEach(l => line('  · ' + l)); }

line('');
line('—— 返回体 ——');
line(JSON.stringify(result, null, 2));

line('');
line('—— 契约校验 ——');
const isObj = result && typeof result === 'object';
const hasKeys = isObj && 'result' in result && 'errorMsg' in result && 'status' in result;
const statusOk = isObj && (result.status === 'success' || result.status === 'error');
let bad = 0;
const check = (cond, name) => { line((cond ? '  ✅ ' : '  ❌ ') + name); if (!cond) bad++; };
check(hasKeys, '返回对象包含 result / errorMsg / status');
check(statusOk, "status 为 'success' 或 'error'");
if (isObj && result.status === 'error') check(!!result.errorMsg, 'status=error 时 errorMsg 非空（会被平台展示给医生）');

const expectBlock = scenario === 'block' && ['validate', 'reminder'].includes(plugin.archetype || '');
if (expectBlock) {
  check(isObj && result.status === 'error', '拦截场景：status 应为 error（插件配置 interruptType 必须为 0 才会真中断）');
} else if (scenario === 'ok' && !opt.respond) {
  check(!(isObj && result.status === 'error'), '正常场景：不应返回 error');
} else if (opt.respond) {
  line('  ℹ️  自定义返回场景：按实际返回体自行判断（本次 status=' + (isObj ? result.status : '?') + '）');
}

line('');
line('—— 调用方式（平台语义，无需写胶水） ——');
line('// 平台运行时自动执行插件里的 performAction，等价于：');
line('//   performAction(' + JSON.stringify(input) + ')   // inputParams 为锚点上下文（已解析对象）');
line('// 联调：锚点行「调试」按钮干跑 → 看代码里 log 输出的真实 inputParams → 修 buildPayload 映射');
line('');

if (server) await new Promise(r => server.close(r));
if (bad) { console.log('❌ 契约校验未通过（' + bad + ' 项），不要上传平台'); process.exit(1); }
console.log('✅ 契约校验通过' + (isObj && result.status === 'error' ? '（拦截生效，配合 interruptType=0 将中断业务）' : ''));
