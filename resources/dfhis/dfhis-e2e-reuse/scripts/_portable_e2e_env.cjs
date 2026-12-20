'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME_DIR = os.homedir();
const YUNXIAO_ROOT = path.resolve(
  process.env.YUNXIAO_WORKSPACE ||
    process.env.ARCHIVE_WORKSPACE_PATH ||
    path.join(HOME_DIR, 'workspace', 'yunxiao')
);
const SKILLS_ROOT = path.resolve(
  process.env.DFHIS_SKILLS_ROOT || path.resolve(__dirname, '..', '..')
);

function resolveYunxiaoPath(...segments) {
  return path.join(YUNXIAO_ROOT, ...segments);
}

function resolveSkillPath(...segments) {
  const localCandidate = path.join(SKILLS_ROOT, ...segments);
  if (fs.existsSync(localCandidate)) {
    return localCandidate;
  }
  return path.join(HOME_DIR, '.agents', 'skills', ...segments);
}

function resolveCompanyEnvDoc(filename = '本地开发环境信息.md') {
  return resolveSkillPath(
    'dfhis-company-environment',
    'references',
    'company-environment',
    filename
  );
}

function loadPlaywright() {
  for (const modName of ['playwright-core', 'playwright']) {
    try {
      return require(modName);
    } catch (_) {
      // continue searching
    }
  }
  const extraDirs = [];
  if (process.env.PLAYWRIGHT_NODE_MODULES) {
    extraDirs.push(process.env.PLAYWRIGHT_NODE_MODULES);
  }
  if (process.env.NODE_PATH) {
    extraDirs.push(...process.env.NODE_PATH.split(path.delimiter).filter(Boolean));
  }
  extraDirs.push(
    path.join(HOME_DIR, '.dfhis-e2e-env', 'node_modules'),
    path.join(YUNXIAO_ROOT, 'node_modules')
  );
  for (const dir of extraDirs) {
    for (const modName of ['playwright-core', 'playwright']) {
      const candidate = path.join(dir, modName);
      if (fs.existsSync(candidate)) {
        return require(candidate);
      }
    }
  }
  throw new Error(
    'Unable to resolve playwright-core or playwright. Install it or set PLAYWRIGHT_NODE_MODULES / NODE_PATH.'
  );
}

function findChromiumExecutable() {
  const fromEnv =
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    process.env.CHROME_PATH ||
    process.env.CHROMIUM_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) {
    return fromEnv;
  }

  const cacheRoots = [
    process.env.PLAYWRIGHT_BROWSERS_PATH,
    path.join(HOME_DIR, 'Library', 'Caches', 'ms-playwright'),
    path.join(HOME_DIR, '.cache', 'ms-playwright'),
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'ms-playwright') : null,
  ].filter(Boolean);

  for (const cacheRoot of cacheRoots) {
    if (!fs.existsSync(cacheRoot)) continue;
    let entries = [];
    try {
      entries = fs
        .readdirSync(cacheRoot)
        .filter((name) => name.startsWith('chromium-'))
        .sort()
        .reverse();
    } catch (_) {
      continue;
    }
    for (const dirName of entries) {
      const base = path.join(cacheRoot, dirName);
      const relBins = [
        path.join('chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join('chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
        path.join('chrome-linux', 'chrome'),
        path.join('chrome-win', 'chrome.exe'),
        path.join('chrome-win64', 'chrome.exe'),
      ];
      for (const rel of relBins) {
        const full = path.join(base, rel);
        if (fs.existsSync(full)) {
          return full;
        }
      }
    }
  }

  const systemCandidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  for (const candidate of systemCandidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

module.exports = {
  HOME_DIR,
  YUNXIAO_ROOT,
  SKILLS_ROOT,
  resolveYunxiaoPath,
  resolveSkillPath,
  resolveCompanyEnvDoc,
  loadPlaywright,
  findChromiumExecutable,
};
