#!/usr/bin/env node
/**
 * create_plugin.mjs —— 按原型脚手架生成一个 HIS 前端插件工程目录
 *
 * 用法：
 *   node create_plugin.mjs --archetype validate --name "合理用药校验" --anchor 199 --out ./plugins \
 *        [--api http://10.0.0.5:8080] [--path /api/check] [--helpers] [--version 1.0.0]
 *
 * 产出目录：
 *   <out>/<id>/main.js        插件主文件（贴进平台编辑区或上传）
 *   <out>/<id>/helpers.js     可选共享工具（--helpers）
 *   <out>/<id>/manifest.json  元信息（名称/版本/原型/锚点/文件顺序）
 *   <out>/<id>/config.json    平台“插件配置”那一格要填的 JSON
 *   <out>/<id>/README.md      注册填写值 + 上传顺序 + 联调清单 + 调用例子
 *
 * 原型：validate / sync / link / reminder / extend-button
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARCHETYPES = ['validate', 'sync', 'link', 'reminder', 'extend-button'];

/* 每个原型对应的“接口地址字段名”，用于把 --path 填到正确键上 */
const PATH_KEY = {
  validate: 'checkPath',
  sync: 'syncPath',
  link: 'tokenPath',
  reminder: 'checkPath',
  'extend-button': 'apiPath'
};

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { out._.push(a); continue; }
    const key = a.slice(2);
    if (['helpers', 'force'].includes(key)) { out[key] = true; continue; }
    out[key] = argv[++i];
  }
  return out;
}

const args = parseArgs(process.argv);
const archetype = args.archetype;
if (!archetype || ARCHETYPES.indexOf(archetype) < 0) {
  console.error('必须指定 --archetype，可选: ' + ARCHETYPES.join(' / '));
  process.exit(1);
}
const name = args.name || ('未命名插件-' + archetype);
if (!args.out) { console.error('必须指定 --out <输出目录>'); process.exit(1); }

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
const id = args.id || (archetype + '-' + stamp);
const dir = path.join(args.out, id);
if (fs.existsSync(dir) && !args.force) { console.error('目录已存在，加 --force 覆盖: ' + dir); process.exit(1); }
fs.mkdirSync(dir, { recursive: true });

/* ---------- 组装配置 ---------- */
const pluginName = name;
const cfg = {
  pluginName,
  apiBase: args.api || '',
  anchors: args.anchor ? String(args.anchor).split(',').map(s => s.trim()) : []
};
if (args.path) cfg[PATH_KEY[archetype]] = args.path;
if (archetype === 'validate') {
  cfg.blockPath = args.blockPath || 'data.req';
  cfg.blockGt = Number(args.blockGt || 0);
  cfg.failOpen = true;
}
if (archetype === 'reminder') {
  cfg.mode = args.mode || 'remind';
  cfg.rules = [];
}
if (archetype === 'link') {
  cfg.host = args.host || args.api || '';
  cfg.innerTemplate = args.inner || '';
  if (args.title) cfg.title = args.title;
}
if (archetype === 'extend-button') {
  cfg.text = args.text || '扩展功能';
  cfg.host = args.host || args.api || '';
  cfg.hostSelector = args.selector || '';
}

/* ---------- 组装在线编辑器格式：header(内置方法解构) + 原型主体 + footer(运行说明) ---------- */
const A = (...p) => path.join(__dirname, '..', 'assets', ...p);
const header = fs.readFileSync(A('editor-header.js'), 'utf8');
const footer = fs.readFileSync(A('editor-footer.js'), 'utf8');
const body = fs.readFileSync(A('archetypes', archetype + '.js'), 'utf8');
/* 业务配置同时写进两处：main.js 的 CFG 默认值 + 平台「插件配置」JSON（conFig 运行时覆盖默认值） */
const cfgDefaults = body.match(/const CFG = Object\.assign\(\{([\s\S]*?)\}, conFig/);
let defaultsObj = {};
if (cfgDefaults) {
  try { defaultsObj = new Function('return ({' + cfgDefaults[1].replace(/\/\*[\s\S]*?\*\//g, '').replace(/,(?=\s*[}\]])/g, '') + '})')(); }
  catch (e) { /* 解析不出就用业务配置 */ }
}
const mainJs = header + '\n' + body + '\n' + footer;
fs.writeFileSync(path.join(dir, 'main.js'), mainJs);

/* ---------- 平台插件配置（interruptType 决定能不能真拦截；业务配置走 conFig） ---------- */
const needInterrupt = args.interrupt ? String(args.interrupt) === '1'
  : (archetype === 'validate' || (archetype === 'reminder' && cfg.mode === 'block'));
const businessCfg = Object.assign({}, defaultsObj, cfg);
delete businessCfg.pluginName;           // 平台配置里不放元信息
delete businessCfg.anchors;
const platformConfig = Object.assign({ timeout: String(args.timeout || 20000), interruptType: needInterrupt ? '0' : '1' }, businessCfg);

const files = ['main.js'];   // 单文件插件（平台允许最多 10 个 JS，当前按单文件交付）

const manifest = {
  name: pluginName,
  version: args.version || '1.0.0',
  archetype,
  anchors: cfg.anchors,
  files,
  platformConfig
};
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify(cfg, null, 2));

/* ---------- README ---------- */
const anchorHint = cfg.anchors.length ? cfg.anchors.join('、') : '（用 MCP 查 gy_maodian 后填）';
const readme = `# ${pluginName}

原型：**${archetype}**　版本：${manifest.version}

## 一、平台注册填写值（插件开发 → 新增插件）

| 字段 | 填写 |
|---|---|
| 插件名称 | ${pluginName} |
| 插件类型 | 前端插件 |
| 插件版本 | 不可编辑，从上传的 JS 文件包导入 |
| 插件配置 | \`${JSON.stringify(platformConfig)}\`（整段粘进左侧「插件配置」格，运行时经 \`conFig\` 读入） |
| 插件说明 | ${archetype} 原型插件，锚点：${anchorHint} |
| 插件状态 | 先「测试中」，锚点行「调试」通过后改「启用」 |
| 适用锚点 | ${anchorHint} |
| 上传文件 | ${files.join(' → ')}（平台限制：只能上传 JS 文件，不超过 10 个） |

## 二、上线前本地自测（不连真实服务）

\`\`\`bash
node ${path.join(__dirname, 'simulate.mjs')} ${dir} --fixture menzhen --scenario ok
node ${path.join(__dirname, 'simulate.mjs')} ${dir} --fixture menzhen --scenario block   # 验证拦截
node ${path.join(__dirname, 'simulate.mjs')} ${dir} --fixture menzhen --scenario down    # 验证故障放行
\`\`\`

## 三、贴入在线编辑器 + 调用方式

main.js 就是平台在线编辑器格式（顶部 \`DfApp.plugin\` 解构 + \`conFig\` + \`performAction\`），两种用法任选：

- **方式 A（推荐）**：打开 main.js 全选复制 → 插件开发 → 新增插件 → 右侧编辑区粘贴替换默认模板 → 保存；
- **方式 B**：把 main.js 作为 JS 文件通过「点击上传」上传（平台限制：只能上传 JS 文件，不超过 10 个）。

\`\`\`js
// 平台如何调用你不需要写任何胶水：运行时自动执行 performAction(inputParams)，
// inputParams 为锚点上下文（已解析对象），常见真实形态：
//   { maoDianDm:'2', recordSet:{ bingRenXx:{}, mzChuFangList:[], zhenDuanList:[] } }
// 本文件已内置 withRecordSet() 归一化，两种形态都能取到值。
// 联调三步：
//   1) 锚点行「调试」按钮干跑，console 里看真实 inputParams（代码里已有 log 输出）
//   2) 字段路径与 buildPayload/buildVars 对不上就改映射
//   3) 通过后插件状态「测试中」→「启用」
\`\`\`

## 四、联调清单

- [ ] 锚点「调试」跑通，console 确认真实 inputParams 字段名与本插件取值路径一致
- [ ] 平台内置方法签名核对：request 用 \`data\` 还是 \`body\`；openDialog 是否支持 URL
- [ ] 真实第三方接口联调一次，字段全部被对方正确解析
- [ ] 拦截场景实测（如需拦截，插件配置 interruptType 必须为 0）
- [ ] 第三方服务停机演练：业务不被阻断
- [ ] 回滚：插件状态改「停用」

## 五、契约（生产实证）

- 入口 \`async function performAction(inputParams)\`，**平台自动调用，无需胶水**；
- 返回 \`{ result, errorMsg, status }\`，\`status:'error'\` 且插件配置 \`interruptType:"0"\` 时平台中断业务；
- 内置方法从 \`DfApp.plugin\` 解构：logInfo / message / openDialog / dialogResolve / dialogReject / request / pluginUtils / getUserInfo（另有 callShellFunction、getZhiGongDa 按需）；
- \`request({url,method,data})\` 用相对路径走宿主代理，无跨域问题，返回值已是业务数据。
`;
fs.writeFileSync(path.join(dir, 'README.md'), readme);

console.log('✅ 已生成插件工程: ' + dir);
console.log('   文件: ' + files.join(', ') + ' + manifest.json/config.json/README.md');
console.log('   插件配置: ' + JSON.stringify(platformConfig));
console.log('   下一步: node ' + path.join(__dirname, 'simulate.mjs') + ' ' + dir + ' --fixture menzhen --scenario ok');
