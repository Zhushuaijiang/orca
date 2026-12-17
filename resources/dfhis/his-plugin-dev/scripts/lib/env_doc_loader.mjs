import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const MAX_ENV_DOC_BYTES = 512 * 1024; // 512 KiB hard limit
const ALLOWED_EXTENSIONS = new Set(['.md', '.txt', '.env']);

const SYSTEM_SENSITIVE_DIRS_POSIX = [
  '/etc',
  '/private/etc',
  '/var',
  '/private/var',
  '/System',
  '/Library',
  '/proc',
  '/sys',
  '/dev',
  '/root',
];

const USER_SENSITIVE_REL_DIRS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  path.join('Library', 'Keychains'),
];

const UNIVERSAL_PWD_KEY_RX =
  /(?:^|[^a-z0-9])(?:his[-_]?)?universal[-_]?p(?:w|ass(?:word)?)?d?\b|wanneng[-_]?mima|万能密码|通用密码|万能口令|通用口令/i;

const EXCLUDED_CONCRETE_SERVICE_RX =
  /(?:^|[^a-z])(?:postgres(?:ql)?|pg|mysql|oracle|nacos|loki|grafana|skywalking|todesk|ssh|redis|rabbitmq|mq|elasticsearch|es|jenkins|minio|ftp|sftp|k8s|kubernetes|docker|kafka|sentinel|sonarqube|gitlab|harbor|victoria[-_\s]?logs?|prometheus|xxl[-_]?job|df_his|df_zhushuju)(?:$|[^a-z])|数据库|链路追踪|远控|远程桌面|跳板机|堡垒机|服务器登录|模拟医保|医保|建表|属主/i;

const EXCLUDED_SERVICE_RX =
  /(?:^|[^a-z])(?:postgres(?:ql)?|pg|mysql|oracle|nacos|loki|grafana|skywalking|todesk|ssh|redis|rabbitmq|mq|elasticsearch|es|jenkins|minio|ftp|sftp|k8s|kubernetes|docker|kafka|sentinel|sonarqube|gitlab|harbor|victoria[-_\s]?logs?|prometheus|xxl[-_]?job|df_his|df_zhushuju)(?:$|[^a-z])|数据库|链路追踪|远控|远程桌面|跳板机|堡垒机|服务器登录|运维|模拟医保|医保|建表|属主/i;

const MAGIC_SCOPE_RX =
  /magic\s*api|magic\s*editor|jd[-_\s]?api|df[-_\s]?oapi|(?:^|[^a-z])oapi(?:$|[^a-z])|开放平台|接口平台|(?<!\d)9059(?!\d)/i;

const EXPLICIT_HIS_BRAND_RX = /(?:^|[^a-z])(?:df)?his(?:$|[^a-z])|云\s*his/i;

const HIS_SCOPE_RX =
  /(?:^|[\s（(\-_])(?:df)?his(?:$|[\s）)\-_]|系统|地址|门户|网关|登录|账号|密码|应用|入口|前端|后端)|云\s*his|门户|网关|主应用|web\s*入口|登录地址|登录账号|登录信息|测试账号|gateway|portal/i;

const PLACEHOLDER_VALUES = new Set([
  '',
  '-',
  '--',
  '---',
  '—',
  '无',
  '暂无',
  '空',
  '略',
  'n/a',
  'na',
  'null',
  'none',
  'nil',
  '同上',
  '不适用',
  '未配置',
]);

function createGuardError(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizeForPrefixCompare(p) {
  let norm = String(p || '').replace(/\\/g, '/');
  if (norm.length > 1) {
    norm = norm.replace(/\/+$/, '');
  }
  if (process.platform === 'darwin' || process.platform === 'win32') {
    norm = norm.toLowerCase();
  }
  return norm;
}

function isInsideOrEqualDir(candidatePath, blockedDir) {
  const cand = normalizeForPrefixCompare(candidatePath);
  const blocked = normalizeForPrefixCompare(blockedDir);
  if (!cand || !blocked) return false;
  return cand === blocked || cand.startsWith(`${blocked}/`);
}

function buildSensitiveDirs(homeDir) {
  const dirs = [...SYSTEM_SENSITIVE_DIRS_POSIX];
  if (process.env.WINDIR) dirs.push(process.env.WINDIR);
  if (process.env.PROGRAMDATA) dirs.push(process.env.PROGRAMDATA);

  const homes = [];
  if (homeDir) {
    const absHome = path.resolve(homeDir);
    homes.push(absHome);
    try {
      const realHome = fs.realpathSync(absHome);
      if (realHome && realHome !== absHome) homes.push(realHome);
    } catch {
      // ignore if mocked home does not exist
    }
  }

  for (const h of homes) {
    for (const rel of USER_SENSITIVE_REL_DIRS) {
      const joined = path.join(h, rel);
      dirs.push(joined);
      try {
        const realSensitive = fs.realpathSync(joined);
        if (realSensitive && realSensitive !== joined) dirs.push(realSensitive);
      } catch {
        // dir may not exist on this host
      }
    }
  }
  return dirs;
}

function isSensitivePath(candidatePath, sensitiveDirs) {
  const slashNorm = String(candidatePath || '').replace(/\\/g, '/');
  if (/^[a-z]:\/(?:windows|programdata)(?:\/|$)/i.test(slashNorm)) {
    return true;
  }
  for (const dir of sensitiveDirs) {
    if (isInsideOrEqualDir(candidatePath, dir)) {
      return true;
    }
  }
  return false;
}

export function isAllowedEnvDocExtension(targetPath) {
  const base = path.basename(String(targetPath || '')).toLowerCase();
  if (!base || base === '.' || base === '..') return false;
  if (base === '.env') return true;
  const ext = path.extname(base).toLowerCase();
  return ALLOWED_EXTENSIONS.has(ext);
}

function checkAncestorSymlinkEscape(resolvedPath, sensitiveDirs) {
  const tail = [];
  let cur = path.dirname(resolvedPath);
  let last = '';
  while (cur && cur !== last) {
    try {
      fs.lstatSync(cur);
      const realAnc = fs.realpathSync(cur);
      const reconstructed = tail.length > 0
        ? path.join(realAnc, ...tail, path.basename(resolvedPath))
        : path.join(realAnc, path.basename(resolvedPath));
      if (isSensitivePath(reconstructed, sensitiveDirs) || isSensitivePath(realAnc, sensitiveDirs)) {
        throw createGuardError(
          'ENV_DOC_SENSITIVE_PATH_BLOCKED',
          '安全拦截：目标路径或父目录符号链接指向系统/用户敏感目录，已硬拒绝读取。'
        );
      }
      return;
    } catch (err) {
      if (err?.code === 'ENV_DOC_SENSITIVE_PATH_BLOCKED') throw err;
      if (err?.code !== 'ENOENT' && err?.code !== 'ENOTDIR') {
        return;
      }
      tail.unshift(path.basename(cur));
      last = cur;
      cur = path.dirname(cur);
    }
  }
}

/**
 * Strictly guarded, TOCTOU-resistant local text reader for hospital env docs (.md / .txt / .env).
 * - Rejects empty/non-string/NUL/path-traversal (`..`)/NTFS ADS/trailing-dot paths
 * - Hard denies system & user sensitive directories (both input and realpath, incl. macOS `/private/*`)
 * - Rejects symlinks via `lstatSync` + `O_NOFOLLOW` + parent realpath escape check
 * - Whitelists `.md`, `.txt`, `.env` (including bare `.env`) on both input & realpath
 * - Enforces regular file (`fstat.isFile()`), inode parity, 512 KiB hard size cap, and non-binary (no NUL)
 */
export function readEnvDocSafely(filePath, options = {}) {
  if (typeof filePath !== 'string' || !filePath.trim()) {
    throw createGuardError('ENV_DOC_INVALID_PATH', 'filePath 必须为非空字符串路径。');
  }
  if (filePath.includes('\0')) {
    throw createGuardError('ENV_DOC_INVALID_PATH', 'filePath 禁止包含 NUL 空字节。');
  }

  const rawTrimmed = filePath.trim();
  // P1-4: Hard block Windows extended/device paths (\\?\, \\.\, //?/, //./) and UNC paths (\\host\share, //host/share)
  if (/^(?:\\\\|\/\/)/.test(rawTrimmed)) {
    throw createGuardError(
      'ENV_DOC_INVALID_PATH',
      '安全拦截：禁止 Windows 设备路径（\\\\?\\、\\\\.\\）及 UNC 网络共享路径。'
    );
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(rawTrimmed)) {
    throw createGuardError('ENV_DOC_PATH_TRAVERSAL_BLOCKED', '安全拦截：filePath 禁止包含 ".." 路径穿越段。');
  }
  if (/^~[^/\\]/.test(rawTrimmed)) {
    throw createGuardError('ENV_DOC_INVALID_PATH', '安全拦截：不支持 ~username 跨用户路径展开。');
  }

  const homeDir = options.homedir || os.homedir();
  const expanded =
    rawTrimmed === '~'
      ? homeDir
      : rawTrimmed.startsWith('~/') || rawTrimmed.startsWith('~\\')
        ? path.join(homeDir, rawTrimmed.slice(2))
        : rawTrimmed;

  const resolvedPath = path.resolve(expanded);
  const sensitiveDirs = buildSensitiveDirs(homeDir);

  if (isSensitivePath(expanded, sensitiveDirs) || isSensitivePath(resolvedPath, sensitiveDirs)) {
    throw createGuardError(
      'ENV_DOC_SENSITIVE_PATH_BLOCKED',
      '安全拦截：目标路径位于系统或用户敏感目录，已硬拒绝读取。'
    );
  }

  // P1-4: Reject ':' anywhere outside a legal Windows drive prefix (`C:\` or `C:/`) to block parent & leaf NTFS ADS
  const withoutDrivePrefix = expanded.replace(/^[A-Za-z]:(?=[\\/])/, '');
  if (withoutDrivePrefix.includes(':')) {
    throw createGuardError('ENV_DOC_INVALID_PATH', '安全拦截：路径分段禁止包含冒号（防止 NTFS ADS 备用数据流绕过）。');
  }

  const baseRaw = expanded.split(/[\\/]/).pop() || '';
  if (baseRaw.endsWith('.') || /\s$/.test(baseRaw)) {
    throw createGuardError('ENV_DOC_INVALID_PATH', '安全拦截：文件名包含非法字符（尾点/尾部空白）。');
  }

  checkAncestorSymlinkEscape(resolvedPath, sensitiveDirs);

  let lst = null;
  let lstatErr = null;
  try {
    lst = fs.lstatSync(resolvedPath);
  } catch (err) {
    lstatErr = err;
  }

  if (lst) {
    if (lst.isSymbolicLink()) {
      throw createGuardError('ENV_DOC_SYMLINK_BLOCKED', '安全拦截：禁止读取符号链接文件（防软链逃逸）。');
    }
    if (!lst.isFile()) {
      throw createGuardError('ENV_DOC_NOT_REGULAR_FILE', '安全拦截：目标路径不是常规文件（已拒绝目录/管道/设备/套接字）。');
    }
  }

  if (!isAllowedEnvDocExtension(resolvedPath)) {
    throw createGuardError(
      'ENV_DOC_UNSUPPORTED_EXTENSION',
      '安全拦截：仅允许读取 .md / .txt / .env 常规文本环境文档，已拒绝其他后缀或无后缀文件。'
    );
  }

  if (lstatErr) {
    if (lstatErr.code === 'ENOENT' || lstatErr.code === 'ENOTDIR') {
      throw createGuardError('ENV_DOC_NOT_FOUND', `环境文档不存在：${path.basename(resolvedPath)}`);
    }
    throw createGuardError('ENV_DOC_READ_ERROR', `无法访问环境文档：${lstatErr.code || lstatErr.message}`);
  }

  let realPath;
  try {
    realPath = fs.realpathSync(resolvedPath);
  } catch (err) {
    throw createGuardError('ENV_DOC_READ_ERROR', `解析环境文档真实路径失败：${err.code || err.message}`);
  }

  if (isSensitivePath(realPath, sensitiveDirs)) {
    throw createGuardError(
      'ENV_DOC_SENSITIVE_PATH_BLOCKED',
      '安全拦截：真实规范路径落入系统或用户敏感目录，已硬拒绝读取。'
    );
  }
  if (!isAllowedEnvDocExtension(realPath)) {
    throw createGuardError(
      'ENV_DOC_UNSUPPORTED_EXTENSION',
      '安全拦截：真实规范路径后缀不在 .md / .txt / .env 白名单内，已拒绝读取。'
    );
  }

  const openFlags =
    fs.constants.O_RDONLY |
    (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0) |
    (typeof fs.constants.O_NONBLOCK === 'number' ? fs.constants.O_NONBLOCK : 0);

  let fd;
  try {
    fd = fs.openSync(realPath, openFlags);
  } catch (err) {
    if (err?.code === 'ELOOP') {
      throw createGuardError('ENV_DOC_SYMLINK_BLOCKED', '安全拦截：打开文件时命中符号链接（O_NOFOLLOW），已拒绝。');
    }
    throw createGuardError('ENV_DOC_READ_ERROR', `安全打开环境文档失败：${err.code || err.message}`);
  }

  try {
    const fst = fs.fstatSync(fd);
    if (!fst.isFile()) {
      throw createGuardError('ENV_DOC_NOT_REGULAR_FILE', '安全拦截：文件句柄指向非常规文件（目录/FIFO/设备/套接字），已拒绝。');
    }
    if (lst.ino && fst.ino && (fst.dev !== lst.dev || fst.ino !== lst.ino)) {
      throw createGuardError('ENV_DOC_TOCTOU_MISMATCH', '安全拦截：检测到文件在校验与打开间发生变更（TOCTOU），已中止读取。');
    }
    if (fst.size > MAX_ENV_DOC_BYTES) {
      throw createGuardError(
        'ENV_DOC_TOO_LARGE',
        `安全拦截：环境文档体积超过硬上限 ${MAX_ENV_DOC_BYTES} 字节（512 KiB），已拒绝读取。`
      );
    }

    const chunks = [];
    let totalRead = 0;
    const chunkBuf = Buffer.alloc(16384);
    while (true) {
      const remainingBudget = MAX_ENV_DOC_BYTES + 1 - totalRead;
      if (remainingBudget <= 0) {
        throw createGuardError(
          'ENV_DOC_TOO_LARGE',
          `安全拦截：环境文档读取字节超过硬上限 ${MAX_ENV_DOC_BYTES} 字节（512 KiB），已截断中止。`
        );
      }
      const toRead = Math.min(chunkBuf.length, remainingBudget);
      const bytesRead = fs.readSync(fd, chunkBuf, 0, toRead, null);
      if (bytesRead <= 0) break;
      chunks.push(Buffer.from(chunkBuf.subarray(0, bytesRead)));
      totalRead += bytesRead;
      if (totalRead > MAX_ENV_DOC_BYTES) {
        throw createGuardError(
          'ENV_DOC_TOO_LARGE',
          `安全拦截：环境文档读取字节超过硬上限 ${MAX_ENV_DOC_BYTES} 字节（512 KiB），已拒绝。`
        );
      }
    }

    const fullBuf = Buffer.concat(chunks, totalRead);
    if (fullBuf.includes(0)) {
      throw createGuardError('ENV_DOC_BINARY_CONTENT', '安全拦截：检测到 NUL 二进制字节，拒绝按文本环境文档解析。');
    }

    const text = fullBuf.toString('utf8').replace(/^\uFEFF/, '');
    return {
      text,
      realPath,
      fileName: path.basename(realPath),
      sizeBytes: fullBuf.length,
    };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore close error
    }
  }
}

function stripOuterFormatting(str) {
  let s = String(str ?? '').trim();
  // Strip outer paired bold/backticks repeatedly
  let prev = null;
  while (s !== prev) {
    prev = s;
    if (s.startsWith('**') && s.endsWith('**') && s.length >= 4) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith('__') && s.endsWith('__') && s.length >= 4) {
      s = s.slice(2, -2).trim();
    } else if (s.startsWith('`') && s.endsWith('`') && s.length >= 2) {
      s = s.slice(1, -1).trim();
    } else if (
      (s.startsWith('"') && s.endsWith('"') && s.length >= 2) ||
      (s.startsWith("'") && s.endsWith("'") && s.length >= 2)
    ) {
      s = s.slice(1, -1).trim();
    }
  }
  return s;
}

function cleanLabelCell(cell) {
  let s = String(cell ?? '').trim();
  s = s.replace(/<br\s*\/?>/gi, ' ');
  s = s.replace(/\[([^\]]*)\]\(([^)]+)\)/g, '$1');
  s = s.replace(/\\([_[\]|*])/g, '$1');
  s = stripOuterFormatting(s);
  return s.replace(/\s+/g, ' ').trim();
}

function cleanCredentialValue(raw) {
  let s = String(raw ?? '').trim();
  // Unescape markdown table pipes & escaped underscores only
  s = s.replace(/\\\|/g, '|').replace(/\\_/g, '_');
  s = stripOuterFormatting(s);
  // Strip trailing inline Chinese/English comment parentheses ONLY when preceded by whitespace
  s = s.replace(/\s+[（(][^）)]{1,40}[）)]\s*$/, '').trim();
  if (PLACEHOLDER_VALUES.has(s.toLowerCase())) {
    return '';
  }
  return s;
}

function extractHttpUrlsFromText(text) {
  let raw = String(text ?? '').trim();
  if (!raw) return [];

  // Rejoin broken DFHIS markdown links like `[http://10.0.0.1:](http://10.0.0.1:)9000` or `[http://](http://)10.0.0.1:9000`
  raw = raw.replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_m, label, href) => {
    const l = String(label || '').trim();
    const h = String(href || '').trim();
    if (/^https?:\/\/?$/i.test(l) || /:\s*$/.test(l)) {
      return l;
    }
    if (/^https?:\/\//i.test(h) && !/^https?:\/\//i.test(l)) {
      return h;
    }
    if (/^https?:\/\//i.test(l)) {
      return l;
    }
    return h || l;
  });

  raw = raw.replace(/\\([_[\]|*])/g, '$1');
  const results = [];
  const seen = new Set();

  const segments = raw.split(/<br\s*\/?>|\r?\n/gi);
  for (const seg of segments) {
    const cleanedSeg = stripOuterFormatting(seg);
    // 1. Explicit http(s):// URLs
    const rxFull = /https?:\/\/[^\s<>'"`()（）\[\]】，,;；]+/gi;
    let matchedInSeg = false;
    for (const m of cleanedSeg.matchAll(rxFull)) {
      const candidate = m[0].replace(/[。，,;；)）\]]+$/, '');
      if (candidate && !seen.has(candidate)) {
        seen.add(candidate);
        results.push(candidate);
        matchedInSeg = true;
      }
    }
    if (matchedInSeg) continue;

    // 2. Bare host:port(/path)? e.g. 192.168.1.151:9059/magic/web or api.his.com:9000
    const rxHostPort = /\b((?:\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+):\d{2,5}(?:\/[^\s<>'"`()（）\[\]】，,;；]*)?)/g;
    for (const m of cleanedSeg.matchAll(rxHostPort)) {
      const candidate = `http://${m[1].replace(/[。，,;；)）\]]+$/, '')}`;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        results.push(candidate);
        matchedInSeg = true;
      }
    }
    if (matchedInSeg) continue;

    // 3. Bare known HIS domain without port (e.g. main.his.com / api.his.com)
    const rxKnownDomain = /\b((?:main|api|his|oapi|magic)\.[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+(?:\/[^\s<>'"`()（）\[\]】，,;；]*)?)/gi;
    for (const m of cleanedSeg.matchAll(rxKnownDomain)) {
      const candidate = `http://${m[1].replace(/[。，,;；)）\]]+$/, '')}`;
      if (!seen.has(candidate)) {
        seen.add(candidate);
        results.push(candidate);
      }
    }
  }
  return results;
}

function stripRawUrlUserinfo(rawUrl) {
  const m = String(rawUrl || '').match(/^(https?:\/\/)([^/\s]+)@([A-Za-z0-9._-]+(?::\d{1,5})?(?:[/?#].*)?)$/i);
  if (!m) {
    return { cleanedUrl: rawUrl, strippedPassword: '', hadUserinfo: false };
  }
  const userInfo = m[2];
  const colonIdx = userInfo.indexOf(':');
  const pwd = colonIdx >= 0 ? userInfo.slice(colonIdx + 1) : '';
  return {
    cleanedUrl: `${m[1]}${m[3]}`,
    strippedPassword: pwd,
    hadUserinfo: true,
  };
}

function normalizeExtractedUrl(rawUrl, kind, warnings, strippedSecrets) {
  const pre = stripRawUrlUserinfo(rawUrl);
  let hadUserinfo = pre.hadUserinfo;
  if (pre.strippedPassword) {
    strippedSecrets.push(pre.strippedPassword);
    try {
      const dec = decodeURIComponent(pre.strippedPassword);
      if (dec && dec !== pre.strippedPassword) strippedSecrets.push(dec);
    } catch {
      // ignore decode error
    }
  }

  let u;
  try {
    u = new URL(pre.cleanedUrl);
  } catch {
    return '';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return '';
  }
  if (u.username || u.password) {
    hadUserinfo = true;
    if (u.password) {
      strippedSecrets.push(u.password);
      try {
        const dec = decodeURIComponent(u.password);
        if (dec && dec !== u.password) strippedSecrets.push(dec);
      } catch {
        // ignore decode error
      }
    }
    u.username = '';
    u.password = '';
  }
  if (hadUserinfo) {
    warnings.push(`检测到 ${kind} 地址包含内嵌凭据（user:pass@host），已安全剥离，杜绝凭据经 URL 回显。`);
  }

  u.hash = '';
  u.search = '';

  let p = (u.pathname || '/').replace(/\/+$/, '');
  if (kind === 'magic') {
    p = p.replace(/\/index\.html?$/i, '').replace(/\/login(?:\.html?)?$/i, '').replace(/\/+$/, '');
    if (!/\/magic\/web$/i.test(p)) {
      if (/\/magic$/i.test(p)) {
        p = `${p}/web`;
      } else {
        p = `${p}/magic/web`;
      }
    }
    u.pathname = p;
    return u.href.replace(/\/+$/, '');
  }

  // gateway or portal: strip /#/login (hash already cleared), /login, /index.html, trailing slashes
  p = p
    .replace(/\/index\.html?$/i, '')
    .replace(/\/login(?:\.html?)?$/i, '')
    .replace(/\/+$/, '');
  u.pathname = p || '/';
  return u.href.replace(/\/+$/, '');
}

function classifyUrlKind(urlStr) {
  try {
    const u = new URL(stripRawUrlUserinfo(urlStr).cleanedUrl);
    const port = u.port;
    const host = u.hostname.toLowerCase();
    const p = u.pathname.toLowerCase();
    if (port === '9059' || p.includes('/magic/web') || /oapi|jd-api|magic/i.test(host)) {
      return 'magic';
    }
    if (port === '9000' || host.startsWith('api.') || host.includes('gateway')) {
      return 'gateway';
    }
    if (port === '8015' || host.startsWith('main.') || host.includes('portal') || u.hash.includes('login')) {
      return 'portal';
    }
  } catch {
    // ignore
  }
  return 'unknown';
}

function classifyHeadingScope(headingText) {
  const clean = cleanLabelCell(headingText);
  if (!clean) return { scope: 'neutral', explicitBrand: false, hardExcluded: false };
  if (EXCLUDED_CONCRETE_SERVICE_RX.test(clean) && !MAGIC_SCOPE_RX.test(clean)) {
    return { scope: 'excluded', explicitBrand: false, hardExcluded: true };
  }
  if (/运维/i.test(clean) && !MAGIC_SCOPE_RX.test(clean) && !EXPLICIT_HIS_BRAND_RX.test(clean)) {
    return { scope: 'excluded', explicitBrand: false, hardExcluded: false };
  }
  if (MAGIC_SCOPE_RX.test(clean)) {
    return { scope: 'magic', explicitBrand: true, hardExcluded: false };
  }
  if (EXPLICIT_HIS_BRAND_RX.test(clean)) {
    return { scope: 'his', explicitBrand: true, hardExcluded: false };
  }
  if (HIS_SCOPE_RX.test(clean)) {
    return { scope: 'his', explicitBrand: false, hardExcluded: false };
  }
  return { scope: 'neutral', explicitBrand: false, hardExcluded: false };
}

const BARE_HOST_PORT_RX =
  /^(?:\d{1,3}(?:\.\d{1,3}){3}|[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+):\d{2,5}(?:\/[^\s]*)?$/;

function parseCombinedCredentials(rawText, { explicitLabelsOnly = false } = {}) {
  const s = String(rawText ?? '').replace(/<br\s*\/?>/gi, ' ').trim();
  if (!s) return { username: '', password: '' };

  // Pattern 1: explicit labels `账号：xxx 密码：yyy` or `user: xxx pass: yyy`
  const labeled = s.match(
    /(?:账号|账户|用户名|用户|user(?:name)?)\s*[:：=]\s*([^\s,，;；/／）)]+)[\s,，;；/／|]+(?:密码|口令|pass(?:word)?|pwd)\s*[:：=]\s*([^\s,，;；）)]+)/i
  );
  if (labeled) {
    return {
      username: cleanCredentialValue(labeled[1]),
      password: cleanCredentialValue(labeled[2]),
    };
  }

  if (explicitLabelsOnly) {
    return { username: '', password: '' };
  }

  // P1-2: Refuse untagged splitting on URLs, Markdown links `[text](href)`, or bare `IP/domain:port(/path)`
  if (/https?:\/\//i.test(s) || /\[[^\]]*\]\([^)]*\)/.test(s) || BARE_HOST_PORT_RX.test(stripOuterFormatting(s))) {
    return { username: '', password: '' };
  }

  // Pattern 2: `user / pass` or `user/pass` (split on first slash only so password may contain `/`)
  const slashIdx = s.search(/\s*[/／]\s*/);
  if (slashIdx > 0) {
    const left = s.slice(0, slashIdx).trim();
    const rest = s.slice(slashIdx).replace(/^\s*[/／]\s*/, '').trim();
    const leftClean = stripOuterFormatting(left);
    if (!/^https?:/i.test(leftClean) && !BARE_HOST_PORT_RX.test(leftClean) && !rest.startsWith('/')) {
      const u = cleanCredentialValue(left);
      const p = cleanCredentialValue(rest);
      if (u || p) return { username: u, password: p };
    }
  }

  // Pattern 3: `user:pass` (not a URL or bare host:port)
  if (!/[\\/]/.test(s) && /^[^\s:：]+[:：][^\s]+$/.test(s)) {
    const idx = s.search(/[:：]/);
    return {
      username: cleanCredentialValue(s.slice(0, idx)),
      password: cleanCredentialValue(s.slice(idx + 1)),
    };
  }

  return { username: '', password: '' };
}

function splitMarkdownTableRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map((c) => c.trim());
}

function isMarkdownTableSeparator(cols) {
  return cols.length >= 2 && cols.every((c) => /^:?-{2,}:?$|^[-:\s]*$/.test(c));
}

function detectTableHeaderColumns(cols) {
  const cleaned = cols.map((c) => cleanLabelCell(c).toLowerCase());
  const looksLikeHeader =
    cleaned.some((c) => /^(?:服务|服务名|服务名称|名称|项目|组件|系统|模块|配置项|参数|字段|项|类型)$/.test(c)) ||
    (cleaned.some((c) => /地址|url|入口|链接|值|内容/.test(c)) &&
      cleaned.some((c) => /账号|账户|用户|密码|口令|说明|备注|名称|服务|配置项/.test(c)));
  if (!looksLikeHeader) return null;

  const map = { keyCol: 0, urlCol: 1, userCol: -1, passCol: -1, credCol: -1 };
  cleaned.forEach((c, idx) => {
    if (idx === 0) return;
    if (/账号\s*[/／&与和]\s*密码|用户名\s*[/／&与和]\s*密码|账号密码|账密|凭据/.test(c)) {
      map.credCol = idx;
    } else if (/密码|口令|password|pwd|secret/.test(c)) {
      map.passCol = idx;
    } else if (/账号|账户|用户名|用户|user/.test(c)) {
      map.userCol = idx;
    } else if (/地址|url|入口|链接|ip|端口|host|值|内容|配置/.test(c) && map.urlCol === 1) {
      map.urlCol = idx;
    }
  });
  return map;
}

function splitKeyValueLine(line) {
  // Find first `：` or `:` or `=` that is NOT part of `http://` or `https://`
  const s = line.trim();
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '：' || ch === '=') {
      return { key: s.slice(0, i), val: s.slice(i + 1) };
    }
    if (ch === ':') {
      if (s.slice(i, i + 3) === '://') {
        i += 2;
        continue;
      }
      // Don't split inside bare host:port like `192.168.1.1:9000`
      const before = s.slice(0, i).trim();
      const after = s.slice(i + 1);
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(before) && /^\d+/.test(after)) {
        continue;
      }
      return { key: before, val: after };
    }
  }
  return null;
}

export function deriveSafeAlias(explicitAlias, { fileName = '', docTitle = '', urls = [] } = {}) {
  const sanitize = (raw) =>
    String(raw || '')
      .trim()
      .replace(/[^\u4e00-\u9fa5A-Za-z0-9._-]+/g, '_')
      .replace(/^[_.-]+|[_.-]+$/g, '')
      .slice(0, 48);

  if (explicitAlias !== undefined && explicitAlias !== null && String(explicitAlias).trim() !== '') {
    const cleaned = sanitize(explicitAlias);
    if (!cleaned) {
      throw createGuardError('ENV_DOC_INVALID_ALIAS', 'alias 包含非法字符，无法生成有效环境别名。');
    }
    return cleaned;
  }

  const genericNames = new Set([
    'env',
    'environment',
    'config',
    'hospital',
    'hospital_env',
    '环境信息',
    '医院环境信息',
    '环境',
    '生产环境信息',
    '测试环境信息',
    '开发环境信息',
    'readme',
    'doc',
  ]);

  // 1. Filename stem
  if (fileName) {
    const base = path.basename(fileName);
    const stem = base.toLowerCase() === '.env' ? '' : base.replace(/\.(?:md|txt|env)$/i, '');
    const cleanedStem = sanitize(stem.replace(/(?:环境信息|环境配置|环境)$/u, '') || stem);
    if (cleanedStem && !genericNames.has(cleanedStem.toLowerCase())) {
      return cleanedStem;
    }
  }

  // 2. First markdown H1 title
  if (docTitle) {
    const strippedTitle = cleanLabelCell(docTitle).replace(/(?:环境信息|环境配置|环境)$/u, '').trim() || cleanLabelCell(docTitle);
    const cleanedTitle = sanitize(strippedTitle);
    if (cleanedTitle && !genericNames.has(cleanedTitle.toLowerCase())) {
      return cleanedTitle;
    }
  }

  // 3. Hostname from parsed URLs
  for (const uStr of urls) {
    if (!uStr) continue;
    try {
      const host = new URL(uStr).hostname;
      const cleanedHost = sanitize(host.replace(/\./g, '_'));
      if (cleanedHost) return `his_${cleanedHost}`;
    } catch {
      // ignore
    }
  }

  return 'env_doc';
}

/**
 * Multi-format, section-scoped parser for DFHIS hospital environment docs (.md / .txt / .env).
 * - Supports Markdown tables (multi-col & 2-col, bold/backticks/links/<br>), lists, section-scoped KV, `.env`
 * - Strictly isolates PG/Nacos/Loki/SkyWalking/ToDesk/SSH/Redis/MQ/ES/Jenkins/MinIO/FTP/运维 credentials
 * - Explicitly ignores deprecated UNIVERSAL_PWD / 万能密码 fields
 * - Strips user:pass@host from URLs and registers stripped secrets for redaction
 */
export function parseHospitalEnvDoc(text, { fileName = '', alias: explicitAlias } = {}) {
  const warnings = [];
  const warningSet = new Set();
  const addWarning = (msg) => {
    if (msg && !warningSet.has(msg)) {
      warningSet.add(msg);
      warnings.push(msg);
    }
  };

  const ignoredFields = [];
  const ignoredSet = new Set();
  const recordIgnored = (label) => {
    const clean = String(label || '').trim();
    if (clean && !ignoredSet.has(clean)) {
      ignoredSet.add(clean);
      ignoredFields.push(clean);
    }
  };

  const strippedSecrets = [];
  const parsed = {
    gatewayUrl: '',
    portalUrl: '',
    magicBaseUrl: '',
    magicRuntimeBaseUrl: '',
    hisUsername: '',
    hisPassword: '',
    hisBearerToken: '',
    hisNormalUsername: '',
    hisNormalPassword: '',
    magicUsername: '',
    magicPassword: '',
    yuanQuId: '',
    yingYongId: '',
    xiTongId: '',
    tenantId: '',
    loginPath: '',
    systemName: '',
  };
  const sources = {};

  const setField = (field, value, sourceTag, { overwrite = false } = {}) => {
    if (!value) return;
    if (!parsed[field] || overwrite) {
      parsed[field] = value;
      sources[field] = sourceTag;
    }
  };

  const setUrlField = (kind, rawUrl, sourceTag, { overwrite = false } = {}) => {
    const norm = normalizeExtractedUrl(rawUrl, kind, warnings, strippedSecrets);
    if (!norm) return;
    if (kind === 'gateway') setField('gatewayUrl', norm, sourceTag, { overwrite });
    else if (kind === 'portal') setField('portalUrl', norm, sourceTag, { overwrite });
    else if (kind === 'magic') setField('magicBaseUrl', norm, sourceTag, { overwrite });
  };

  const checkUniversalPwd = (keyText, fullLine = '') => {
    if (UNIVERSAL_PWD_KEY_RX.test(keyText) || UNIVERSAL_PWD_KEY_RX.test(fullLine)) {
      addWarning('已忽略文档中已禁用的旧万能密码字段（UNIVERSAL_PWD / 万能密码），严禁采信。');
      recordIgnored(cleanLabelCell(keyText) || 'UNIVERSAL_PWD');
      return true;
    }
    return false;
  };

  const applyEnvVar = (key, rawVal, lineNum) => {
    const k = key.trim();
    const kUpper = k.toUpperCase();
    if (checkUniversalPwd(k)) return true;

    const val = stripOuterFormatting(rawVal);
    if (!val || PLACEHOLDER_VALUES.has(val.toLowerCase())) return true;
    const tag = `.env:${k}@L${lineNum}`;

    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_GATEWAY_URL$/.test(kUpper)) {
      setUrlField('gateway', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_PORTAL_URL$/.test(kUpper)) {
      setUrlField('portal', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:MAGIC|HIS_MAGIC|HIS_OAPI|OAPI)(?:_[A-Z0-9]+)?_BASE_URL$/.test(kUpper)) {
      setUrlField('magic', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:MAGIC|HIS_MAGIC)(?:_[A-Z0-9]+)?_RUNTIME_BASE_URL$/.test(kUpper)) {
      const norm = normalizeExtractedUrl(val, 'gateway', warnings, strippedSecrets);
      if (norm) setField('magicRuntimeBaseUrl', norm, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_NORMAL_USERNAME$/.test(kUpper)) {
      setField('hisNormalUsername', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_NORMAL_PASSWORD$/.test(kUpper)) {
      setField('hisNormalPassword', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_USERNAME$/.test(kUpper)) {
      setField('hisUsername', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_PASSWORD$/.test(kUpper)) {
      setField('hisPassword', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_(?:BEARER_)?TOKEN$/.test(kUpper)) {
      setField('hisBearerToken', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:MAGIC|OAPI)(?:_[A-Z0-9]+)?_USERNAME$/.test(kUpper)) {
      setField('magicUsername', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:MAGIC|OAPI)(?:_[A-Z0-9]+)?_PASSWORD$/.test(kUpper)) {
      setField('magicPassword', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_YUANQU_ID$/.test(kUpper)) {
      setField('yuanQuId', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_YINGYONG_ID$/.test(kUpper)) {
      setField('yingYongId', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_XITONG_ID$/.test(kUpper)) {
      setField('xiTongId', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_TENANT_ID$/.test(kUpper)) {
      setField('tenantId', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_LOGIN_PATH$/.test(kUpper)) {
      setField('loginPath', val, tag, { overwrite: true });
      return true;
    }
    if (/^(?:HIS|DFHIS)(?:_[A-Z0-9]+)?_SYSTEM_NAME$/.test(kUpper)) {
      setField('systemName', val, tag, { overwrite: true });
      return true;
    }
    return false;
  };

  const applyKeyValue = (rawKey, rawVal, sectionState, sourceKind, lineNum) => {
    const key = cleanLabelCell(rawKey);
    const valStr = String(rawVal ?? '').trim();
    if (!key || !valStr) return;
    if (checkUniversalPwd(key, valStr)) return;

    const scope = typeof sectionState === 'string' ? sectionState : (sectionState?.scope || 'neutral');
    const hardExcluded = Boolean(typeof sectionState === 'object' && sectionState?.hardExcluded);

    // Explicit .env style key
    if (/^[A-Za-z][A-Za-z0-9_]{2,}$/.test(key) && key.includes('_')) {
      if (applyEnvVar(key, valStr, lineNum)) return;
    }

    // Drop excluded service keys immediately
    if (EXCLUDED_SERVICE_RX.test(key) && !MAGIC_SCOPE_RX.test(key)) {
      return;
    }

    const tag = `${sourceKind}:${key}@L${lineNum}`;

    // P1-1: Determine targetScope FIRST so excluded sections can NEVER be penetrated by generic keys or metadata IDs
    const keyIsMagic = MAGIC_SCOPE_RX.test(key);
    const keyIsHisBrand = EXPLICIT_HIS_BRAND_RX.test(key);
    const keyIsNormalUser = /普通(?:医生|用户|业务)|非\s*dba|normal/i.test(key);
    const keyIsGateway = /网关|gateway/i.test(key);
    const keyIsPortal = /门户|主应用|web\s*入口|portal|登录地址/i.test(key);

    let targetScope = scope;
    if (hardExcluded) {
      // Concrete excluded service section (PG/Nacos/ToDesk/SSH/Loki/SkyWalking/模拟医保/etc.): hard lock excluded!
      targetScope = 'excluded';
    } else if (scope === 'excluded') {
      // Generic ops container (e.g. ## 运维文档): only explicit HIS/Magic brand keys may break out
      if (keyIsMagic) targetScope = 'magic';
      else if (keyIsHisBrand) targetScope = 'his';
      else targetScope = 'excluded';
    } else {
      if (keyIsMagic) targetScope = 'magic';
      else if (keyIsHisBrand || keyIsGateway || keyIsPortal || keyIsNormalUser) targetScope = 'his';
    }

    if (targetScope === 'excluded') {
      return;
    }

    // Explicit metadata IDs (guarded AFTER `targetScope === 'excluded'` check so Nacos/PG tenantId never bleeds!)
    if (/^(?:his\s*)?(?:院区\s*id|院区号|院区编码|yuanquid)$/i.test(key)) {
      const v = cleanCredentialValue(valStr);
      if (v) setField('yuanQuId', v, tag);
      return;
    }
    if (/^(?:his\s*)?(?:应用\s*id|应用号|应用编码|yingyongid)$/i.test(key)) {
      const v = cleanCredentialValue(valStr);
      if (v) setField('yingYongId', v, tag);
      return;
    }
    if (/^(?:his\s*)?(?:系统\s*id|系统号|xitongid)$/i.test(key)) {
      const v = cleanCredentialValue(valStr);
      if (v) setField('xiTongId', v, tag);
      return;
    }
    if (/^(?:his\s*)?(?:租户\s*id|tenantid)$/i.test(key)) {
      const v = cleanCredentialValue(valStr);
      if (v) setField('tenantId', v, tag);
      return;
    }
    if (/^(?:his\s*)?(?:登录路径|loginpath)$/i.test(key)) {
      const v = cleanCredentialValue(valStr);
      if (v) setField('loginPath', v, tag);
      return;
    }
    if (/^(?:his\s*)?(?:系统名称|默认系统|systemname)$/i.test(key)) {
      const v = cleanCredentialValue(valStr);
      if (v) setField('systemName', v, tag);
      return;
    }

    // Check inline URLs on this line
    const urls = extractHttpUrlsFromText(valStr);
    if (urls.length > 0) {
      for (const u of urls) {
        const uKind = classifyUrlKind(u);
        if (targetScope === 'magic' || uKind === 'magic') {
          setUrlField('magic', u, tag);
        } else if (keyIsGateway || uKind === 'gateway') {
          setUrlField('gateway', u, tag);
        } else if (keyIsPortal || uKind === 'portal') {
          setUrlField('portal', u, tag);
        } else if (targetScope === 'his') {
          setUrlField('gateway', u, tag);
        }
      }
      // P1-2: On URL lines, ONLY extract inline credentials when explicit `账号...密码...` labels are present!
      if (targetScope === 'magic' || targetScope === 'his') {
        const inlineCreds = parseCombinedCredentials(valStr, { explicitLabelsOnly: true });
        if (inlineCreds.username || inlineCreds.password) {
          if (targetScope === 'magic') {
            setField('magicUsername', inlineCreds.username, `${tag}#inline`);
            setField('magicPassword', inlineCreds.password, `${tag}#inline`);
          } else if (keyIsNormalUser) {
            setField('hisNormalUsername', inlineCreds.username, `${tag}#inline`);
            setField('hisNormalPassword', inlineCreds.password, `${tag}#inline`);
          } else {
            setField('hisUsername', inlineCreds.username, `${tag}#inline`);
            setField('hisPassword', inlineCreds.password, `${tag}#inline`);
          }
        }
      }
      return;
    }

    // Credential keys MUST be strictly scoped to 'his' or 'magic' (NEVER neutral/excluded!)
    if (targetScope !== 'his' && targetScope !== 'magic') {
      return;
    }

    const isComboCredKey =
      /(?:账号|账户|用户名|用户|登录账号|登录名)\s*[/／&与和]?\s*(?:密码|口令)|账密|凭据/i.test(key) ||
      /(?:账号|账户|用户名)\s*[:：=].*(?:密码|口令)\s*[:：=]/i.test(valStr);
    const isPasswordKey = /(?:密码|口令|password|passwd|pwd)(?!.*(?:账号|用户))/i.test(key);
    const isUsernameKey = /(?:账号|账户|用户名|用户|登录名|username|user)(?!.*(?:密码|口令))/i.test(key);
    const isTokenKey = /(?:bearer\s*)?token|令牌/i.test(key);

    if (isComboCredKey) {
      const { username, password } = parseCombinedCredentials(valStr);
      if (targetScope === 'magic') {
        setField('magicUsername', username, tag);
        setField('magicPassword', password, tag);
      } else if (keyIsNormalUser) {
        setField('hisNormalUsername', username, tag);
        setField('hisNormalPassword', password, tag);
      } else {
        setField('hisUsername', username, tag);
        setField('hisPassword', password, tag);
      }
      return;
    }

    if (isUsernameKey) {
      // Handle single line like `- 账号：admin，密码：secret` ONLY when an explicit password label also appears
      if (/(?:密码|口令|pass(?:word)?|pwd)\s*[:：=]/i.test(valStr)) {
        const inlineBoth = parseCombinedCredentials(`账号：${valStr}`);
        if (inlineBoth.username && inlineBoth.password) {
          if (targetScope === 'magic') {
            setField('magicUsername', inlineBoth.username, tag);
            setField('magicPassword', inlineBoth.password, tag);
          } else if (keyIsNormalUser) {
            setField('hisNormalUsername', inlineBoth.username, tag);
            setField('hisNormalPassword', inlineBoth.password, tag);
          } else {
            setField('hisUsername', inlineBoth.username, tag);
            setField('hisPassword', inlineBoth.password, tag);
          }
          return;
        }
      }
      const u = cleanCredentialValue(valStr);
      if (targetScope === 'magic') setField('magicUsername', u, tag);
      else if (keyIsNormalUser) setField('hisNormalUsername', u, tag);
      else setField('hisUsername', u, tag);
      return;
    }

    if (isPasswordKey) {
      const p = cleanCredentialValue(valStr);
      if (targetScope === 'magic') setField('magicPassword', p, tag);
      else if (keyIsNormalUser) setField('hisNormalPassword', p, tag);
      else setField('hisPassword', p, tag);
      return;
    }

    if (isTokenKey && targetScope === 'his') {
      const tok = cleanCredentialValue(valStr);
      if (tok) setField('hisBearerToken', tok, tag);
    }
  };

  const isDotEnvFile = /\.env$/i.test(path.basename(String(fileName || '')));
  const lines = String(text || '').split(/\r?\n/);
  let docTitle = '';
  let inCodeFence = false;
  let fenceChar = '';
  const headingStack = [];
  let tableHeaderMap = null;
  let inTable = false;

  const currentSectionState = () => {
    if (headingStack.length === 0) return { scope: 'neutral', hardExcluded: false };
    const top = headingStack[headingStack.length - 1];
    return { scope: top.scope, hardExcluded: Boolean(top.hardExcluded) };
  };

  for (let idx = 0; idx < lines.length; idx++) {
    const lineNum = idx + 1;
    const rawLine = lines[idx];
    const trimmed = rawLine.trim();

    if (isDotEnvFile && trimmed.startsWith('#')) {
      continue;
    }

    // Handle fenced code blocks (skip curl/SQL/script examples)
    const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inCodeFence = false;
        fenceChar = '';
      }
      inTable = false;
      tableHeaderMap = null;
      continue;
    }
    if (inCodeFence) continue;

    if (!trimmed) {
      inTable = false;
      tableHeaderMap = null;
      continue;
    }

    // Markdown heading
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hMatch) {
      inTable = false;
      tableHeaderMap = null;
      const level = hMatch[1].length;
      const titleText = hMatch[2].trim();
      if (level === 1 && !docTitle) {
        docTitle = titleText;
      }
      while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
        headingStack.pop();
      }
      const own = classifyHeadingScope(titleText);
      const parent = headingStack.length > 0
        ? headingStack[headingStack.length - 1]
        : { scope: 'neutral', hardExcluded: false };
      let resolvedScope;
      let resolvedHardExcluded = false;
      if (parent.hardExcluded) {
        // P1-1: Concrete excluded service (PG/Nacos/ToDesk/SSH/模拟医保/etc.) hard-locks all child headings
        resolvedScope = 'excluded';
        resolvedHardExcluded = true;
      } else if (parent.scope === 'excluded') {
        // P1-1: Generic ops container only allows explicit HIS/MagicAPI brand child heading to break out
        if (own.explicitBrand && (own.scope === 'his' || own.scope === 'magic')) {
          resolvedScope = own.scope;
          resolvedHardExcluded = false;
        } else {
          resolvedScope = 'excluded';
          resolvedHardExcluded = own.hardExcluded;
        }
      } else if (own.scope === 'neutral') {
        resolvedScope = parent.scope;
        resolvedHardExcluded = false;
      } else {
        resolvedScope = own.scope;
        resolvedHardExcluded = own.hardExcluded;
      }
      headingStack.push({ level, scope: resolvedScope, hardExcluded: resolvedHardExcluded });
      continue;
    }

    // Markdown table row
    const looksLikeTableRow =
      (trimmed.startsWith('|') && trimmed.includes('|', 1)) ||
      (inTable && trimmed.includes('|'));
    if (looksLikeTableRow) {
      const cols = splitMarkdownTableRow(trimmed);
      if (cols.length >= 2) {
        if (isMarkdownTableSeparator(cols)) {
          inTable = true;
          continue;
        }
        if (!inTable) {
          const headerCols = detectTableHeaderColumns(cols);
          if (headerCols) {
            inTable = true;
            tableHeaderMap = headerCols;
            continue;
          }
          inTable = true;
          tableHeaderMap = null;
        }

        const sectionState = currentSectionState();
        const scope = sectionState.scope;
        if (cols.length === 2) {
          applyKeyValue(cols[0], cols[1], sectionState, 'table', lineNum);
          continue;
        }

        // P1-1: Inside any concrete excluded service section, drop all multi-column table rows outright
        if (sectionState.hardExcluded) {
          continue;
        }

        // P1-3: When table header was explicitly recognized, strictly honor its column mapping (-1 = absent, NEVER fall back to 备注/说明)
        const keyCol = tableHeaderMap ? tableHeaderMap.keyCol : 0;
        const urlCol = tableHeaderMap ? tableHeaderMap.urlCol : 1;
        const userCol = tableHeaderMap ? tableHeaderMap.userCol : 2;
        const passCol = tableHeaderMap ? tableHeaderMap.passCol : 3;
        const credCol = tableHeaderMap ? tableHeaderMap.credCol : -1;

        const rowLabel = cleanLabelCell(cols[keyCol] || '');
        const rowUrlRaw = cols[urlCol] || '';
        const rowTag = `table:${rowLabel || 'row'}@L${lineNum}`;

        if (checkUniversalPwd(rowLabel, trimmed)) continue;
        if (EXCLUDED_SERVICE_RX.test(rowLabel) && !MAGIC_SCOPE_RX.test(rowLabel)) continue;

        const urls = extractHttpUrlsFromText(rowUrlRaw);
        const anyMagicUrl = urls.some((u) => classifyUrlKind(u) === 'magic');
        const anyGatewayUrl = urls.some((u) => classifyUrlKind(u) === 'gateway');
        const anyPortalUrl = urls.some((u) => classifyUrlKind(u) === 'portal');

        const labelIsMagic = MAGIC_SCOPE_RX.test(rowLabel);
        const labelIsHisBrand = EXPLICIT_HIS_BRAND_RX.test(rowLabel);
        const labelIsGateway = !labelIsMagic && /网关|gateway/i.test(rowLabel);
        const labelIsPortal = !labelIsMagic && /主应用|web\s*入口|门户|portal|登录地址/i.test(rowLabel);

        // P1-1: Inside soft excluded ops container (`scope === 'excluded'`), generic 网关/门户/登录地址 rows must NOT bypass exclusion
        if (scope === 'excluded' && !labelIsMagic && !labelIsHisBrand) {
          continue;
        }

        const isMagicRow = labelIsMagic || anyMagicUrl;
        const isGatewayRow = !isMagicRow && (labelIsGateway || anyGatewayUrl);
        const isPortalRow = !isMagicRow && (labelIsPortal || anyPortalUrl);
        const isNormalUserRow = !isMagicRow && /普通(?:医生|用户|业务)|非\s*dba/i.test(rowLabel);
        const isGenericHisRow = !isMagicRow && (HIS_SCOPE_RX.test(rowLabel) || scope === 'his');

        if (!isMagicRow && !isGatewayRow && !isPortalRow && !isNormalUserRow && !isGenericHisRow) {
          continue;
        }

        // Extract URLs (when multiple URLs share one cell via <br>, route each by its own URL kind first)
        for (const u of urls) {
          const uKind = classifyUrlKind(u);
          if (urls.length === 1 && labelIsMagic) {
            setUrlField('magic', u, rowTag);
          } else if (urls.length === 1 && labelIsGateway) {
            setUrlField('gateway', u, rowTag);
          } else if (urls.length === 1 && labelIsPortal) {
            setUrlField('portal', u, rowTag);
          } else if (uKind === 'magic' || isMagicRow) {
            setUrlField('magic', u, rowTag);
          } else if (uKind === 'gateway') {
            setUrlField('gateway', u, rowTag);
          } else if (uKind === 'portal') {
            setUrlField('portal', u, rowTag);
          } else if (isGatewayRow) {
            setUrlField('gateway', u, rowTag);
          } else if (isPortalRow) {
            setUrlField('portal', u, rowTag);
          } else if (isGenericHisRow) {
            setUrlField('gateway', u, rowTag);
          }
        }

        // P1-3: Extract credentials strictly according to header mapping (or conservative headerless layout)
        let rowUser = '';
        let rowPass = '';
        if (credCol >= 0 && credCol < cols.length && cols[credCol]) {
          const combo = parseCombinedCredentials(cols[credCol]);
          rowUser = combo.username;
          rowPass = combo.password;
        } else {
          const rawUserCol = userCol >= 0 && userCol < cols.length ? cols[userCol] : '';
          const rawPassCol = passCol >= 0 && passCol < cols.length ? cols[passCol] : '';
          if (tableHeaderMap) {
            if (rawUserCol && passCol < 0) {
              const combo = parseCombinedCredentials(rawUserCol, { explicitLabelsOnly: true });
              if (combo.username && combo.password) {
                rowUser = combo.username;
                rowPass = combo.password;
              } else {
                rowUser = cleanCredentialValue(rawUserCol);
              }
            } else {
              rowUser = cleanCredentialValue(rawUserCol);
              rowPass = cleanCredentialValue(rawPassCol);
            }
          } else if (rawUserCol && !rawPassCol) {
            const combo = parseCombinedCredentials(rawUserCol);
            if (combo.username && combo.password) {
              rowUser = combo.username;
              rowPass = combo.password;
            } else {
              rowUser = cleanCredentialValue(rawUserCol);
            }
          } else {
            rowUser = cleanCredentialValue(rawUserCol);
            rowPass = cleanCredentialValue(rawPassCol);
          }
        }

        if (isMagicRow) {
          setField('magicUsername', rowUser, rowTag);
          setField('magicPassword', rowPass, rowTag);
        } else if (isNormalUserRow) {
          setField('hisNormalUsername', rowUser, rowTag);
          setField('hisNormalPassword', rowPass, rowTag);
        } else if (isGatewayRow || isPortalRow || isGenericHisRow) {
          setField('hisUsername', rowUser, rowTag);
          setField('hisPassword', rowPass, rowTag);
        }
        continue;
      }
    }

    inTable = false;
    tableHeaderMap = null;

    // Strip blockquote & list prefixes
    let contentLine = trimmed.replace(/^>\s*/, '');
    const isList = /^(?:[-*+•]|\d+[.)、])\s+/.test(contentLine);
    contentLine = contentLine.replace(/^(?:[-*+•]|\d+[.)、])\s+/, '').trim();
    if (!contentLine) continue;

    // .env style `export KEY=VAL` or `KEY=VAL`
    const envCleaned = contentLine.startsWith('export ') ? contentLine.slice(7).trim() : contentLine;
    const envMatch = envCleaned.match(/^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (envMatch && !isList) {
      if (applyEnvVar(envMatch[1], envMatch[2], lineNum)) {
        continue;
      }
    }

    // Generic key:value or list item
    const kv = splitKeyValueLine(contentLine);
    if (kv) {
      applyKeyValue(kv.key, kv.val, currentSectionState(), isList ? 'list' : 'kv', lineNum);
    }
  }

  // Fallback gateway from portal only when no explicit gateway was given
  if (!parsed.gatewayUrl && parsed.portalUrl) {
    const derivedGw = /\/api$/i.test(parsed.portalUrl) ? parsed.portalUrl : `${parsed.portalUrl}/api`;
    parsed.gatewayUrl = derivedGw;
    sources.gatewayUrl = 'derived_from_portal_api';
    addWarning(`文档未单独列出网关地址，已按同源门户代理推断 gatewayUrl=${derivedGw}；如存在独立 :9000 网关请补充「网关地址」。`);
  }

  // Compute magicRuntimeBaseUrl if magicBaseUrl is present
  if (parsed.magicBaseUrl && !parsed.magicRuntimeBaseUrl) {
    parsed.magicRuntimeBaseUrl = parsed.magicBaseUrl.replace(/\/magic\/web$/i, '');
    sources.magicRuntimeBaseUrl = 'derived_from_magic_base';
  }

  // Apply standard defaults
  const yuanQuId = parsed.yuanQuId || '1';
  if (!parsed.yuanQuId) sources.yuanQuId = 'default';
  const yingYongId = parsed.yingYongId || '00';
  if (!parsed.yingYongId) sources.yingYongId = 'default';
  const xiTongId = parsed.xiTongId || '00';
  if (!parsed.xiTongId) sources.xiTongId = 'default';
  const tenantId = parsed.tenantId || yuanQuId;
  if (!parsed.tenantId) sources.tenantId = 'default';
  const loginPath = parsed.loginPath || '/df-authorization/userLogin';

  const resolvedAlias = deriveSafeAlias(explicitAlias, {
    fileName,
    docTitle,
    urls: [parsed.gatewayUrl, parsed.portalUrl, parsed.magicBaseUrl],
  });

  const secrets = [
    parsed.hisPassword,
    parsed.hisBearerToken,
    parsed.hisNormalPassword,
    parsed.magicPassword,
    ...strippedSecrets,
  ].filter(Boolean);

  const safeSources = {};
  for (const [k, v] of Object.entries(sources)) {
    if (k === 'hisUsername' || k === 'hisPassword' || k === 'hisBearerToken') {
      safeSources.hisAuth = safeSources.hisAuth || v;
    } else if (k === 'hisNormalUsername' || k === 'hisNormalPassword') {
      safeSources.hisNormalAuth = safeSources.hisNormalAuth || v;
    } else if (k === 'magicUsername' || k === 'magicPassword') {
      safeSources.magicAuth = safeSources.magicAuth || v;
    } else {
      safeSources[k] = v;
    }
  }
  const parsedFields = Object.keys(safeSources).filter((k) => safeSources[k] !== 'default');

  return {
    alias: resolvedAlias,
    gatewayUrl: parsed.gatewayUrl,
    portalUrl: parsed.portalUrl,
    magicBaseUrl: parsed.magicBaseUrl,
    magicRuntimeBaseUrl: parsed.magicRuntimeBaseUrl,
    yuanQuId,
    yingYongId,
    xiTongId,
    tenantId,
    loginPath,
    systemName: parsed.systemName,
    hisAuth: {
      username: parsed.hisUsername,
      password: parsed.hisPassword,
      bearerToken: parsed.hisBearerToken,
      hasCredentials: Boolean(parsed.hisBearerToken || (parsed.hisUsername && parsed.hisPassword)),
    },
    hisNormalAuth: {
      username: parsed.hisNormalUsername,
      password: parsed.hisNormalPassword,
      hasCredentials: Boolean(parsed.hisNormalUsername && parsed.hisNormalPassword),
    },
    magicAuth: {
      username: parsed.magicUsername,
      password: parsed.magicPassword,
      hasCredentials: Boolean(parsed.magicUsername && parsed.magicPassword),
    },
    parsedFields,
    sources: safeSources,
    ignoredFields,
    warnings,
    _secrets: [...new Set(secrets)],
  };
}

export function loadHospitalEnvDoc(filePath, options = {}) {
  const { text, fileName, sizeBytes } = readEnvDocSafely(filePath, { homedir: options.homedir });
  const parsed = parseHospitalEnvDoc(text, { fileName, alias: options.alias });
  if (!parsed.gatewayUrl && !parsed.portalUrl && !parsed.magicBaseUrl) {
    throw createGuardError(
      'ENV_DOC_NO_ENDPOINTS_FOUND',
      '未能从文档中解析到有效的 HIS 网关/门户地址或 9059 MagicAPI 地址（已严格隔离 PG/Nacos/Loki/ToDesk/SSH 等非 HIS 区块），请检查文档格式。'
    );
  }
  return {
    ...parsed,
    sourceFileName: fileName,
    sizeBytes,
  };
}
