#!/usr/bin/env node

// Syncs Orca's bundled fallback DFHIS skill pack (resources/dfhis) from the
// live 18800 skill-pack manifest (or a local manifest/skills directory) while
// preserving Orca-only skills/harness metadata and sanitizing public-repo literals.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_MANIFEST_URL =
  'http://192.168.1.10:18800/static/downloads/dfhis/dfhis-skill-pack.json'
const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..')
const DEST_ROOT = path.join(REPO_ROOT, 'resources', 'dfhis')
const PRESERVED_ORCA_SKILLS = new Set(['orca-auto-routing'])
const PRESERVED_YGT_HIDDEN_PATHS = [
  'harness/.agents',
  'harness/.gitignore',
  'harness/plugins/ygt/.codex-plugin',
  'harness/scripts/.gitkeep'
]

function parseCliArgs(argv) {
  let source = DEFAULT_MANIFEST_URL
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--from' && argv[index + 1]) {
      source = argv[index + 1]
      index += 1
    } else if (arg.startsWith('--from=')) {
      source = arg.slice('--from='.length)
    }
  }
  return { source }
}

function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function assertSafeRelativePath(relativePath) {
  const normalized = relativePath.replaceAll('\\', '/').trim()
  const parts = normalized.split('/')
  if (
    !normalized ||
    normalized.startsWith('/') ||
    parts.some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`Unsafe skill pack path: ${relativePath}`)
  }
  return parts
}

async function listDirectoryFiles(rootDir, currentDir = rootDir) {
  const entries = await readdir(currentDir, { withFileTypes: true })
  const out = []
  for (const entry of entries) {
    if (
      entry.name.startsWith('.') ||
      entry.name === '__pycache__' ||
      entry.name.endsWith('.pyc') ||
      entry.name === '.DS_Store'
    ) {
      continue
    }
    const fullPath = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await listDirectoryFiles(rootDir, fullPath)))
    } else if (entry.isFile()) {
      out.push(path.relative(rootDir, fullPath).split(path.sep).join('/'))
    }
  }
  return out.sort((a, b) => a.localeCompare(b, 'en'))
}

async function loadSourcePack(source) {
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source, { cache: 'no-store' })
    if (!response.ok) {
      throw new Error(`Failed to fetch ${source}: HTTP ${response.status}`)
    }
    return parseManifestPayload(await response.json(), source)
  }

  const resolved = path.resolve(source)
  const info = await stat(resolved)
  if (info.isDirectory()) {
    const relPaths = await listDirectoryFiles(resolved)
    const files = await Promise.all(
      relPaths.map(async (relPath) => ({
        path: relPath,
        buffer: await readFile(path.join(resolved, relPath))
      }))
    )
    return { version: `local-dir:${new Date().toISOString()}`, files }
  }

  const parsed = JSON.parse(await readFile(resolved, 'utf8'))
  return parseManifestPayload(parsed, resolved)
}

function parseManifestPayload(payload, label) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.files)) {
    throw new Error(`Invalid DFHIS skill pack manifest at ${label}`)
  }
  const files = payload.files.map((entry) => {
    assertSafeRelativePath(entry.path)
    const buffer =
      typeof entry.contentBase64 === 'string'
        ? Buffer.from(entry.contentBase64, 'base64')
        : Buffer.from(String(entry.content ?? ''), 'utf8')
    if (typeof entry.sha256 === 'string' && sha256Hex(buffer) !== entry.sha256) {
      throw new Error(`SHA-256 mismatch for ${entry.path} in ${label}`)
    }
    return { path: entry.path.replaceAll('\\', '/'), buffer }
  })
  return { version: String(payload.version ?? 'unknown'), files }
}

function sanitizePublicRepoContent(relativePath, buffer) {
  if (relativePath === 'vision/vision.js') {
    let text = buffer.toString('utf8')
    // Prefer Orca's managed vision.config.json next to vision.js, then env vars, with no hardcoded key.
    text = text.replace(
      /const API_KEY\s*=\s*process\.env\.OPENCODE_API_KEY\s*\|\|\s*process\.env\.VISION_API_KEY\s*\|\|\s*["'][^"']{20,}["'];?/,
      [
        'function readManagedVisionApiKey() {',
        '  try {',
        '    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "vision.config.json"), "utf8"));',
        '    return typeof cfg.apiKey === "string" ? cfg.apiKey.trim() : "";',
        '  } catch {',
        '    return "";',
        '  }',
        '}',
        'const API_KEY = process.env.OPENCODE_API_KEY || process.env.VISION_API_KEY || readManagedVisionApiKey();'
      ].join('\n')
    )
    return Buffer.from(text, 'utf8')
  }
  if (relativePath === 'dfhis-e2e-reuse/scripts/DFHIS-32331/e2e/sso-print-repro.js') {
    const text = buffer
      .toString('utf8')
      .replace(
        /const CLIENT_SECRET\s*=\s*['"][^'"]{20,}['"]/,
        "const CLIENT_SECRET = process.env.HIS_SSO_CLIENT_SECRET || ''"
      )
    return Buffer.from(text, 'utf8')
  }
  if (relativePath === 'dfhis-e2e-reuse/scripts/DFHIS-32814/e2e/r2-params.js') {
    const text = buffer
      .toString('utf8')
      .replaceAll(
        /port:\s*6379,\s*connectTimeout:\s*8000\s*\},\s*password:\s*['"][^'"]+['"]/g,
        "port: 6379, connectTimeout: 8000 }, password: process.env.HIS_REDIS_PASSWORD || ''"
      )
      .replace(
        /user:\s*(['"][^'"]+['"]),\s*password:\s*['"][^'"]+['"]/,
        "user: $1, password: process.env.HIS_PG_PASSWORD || ''"
      )
    return Buffer.from(text, 'utf8')
  }
  return buffer
}

async function snapshotYgtHiddenEntries() {
  const ygtRoot = path.join(DEST_ROOT, 'ygt')
  const tempRoot = path.join(REPO_ROOT, 'out', '.tmp-ygt-hidden-preserve')
  await rm(tempRoot, { recursive: true, force: true })
  const saved = []
  for (const rel of PRESERVED_YGT_HIDDEN_PATHS) {
    const src = path.join(ygtRoot, rel)
    if (existsSync(src)) {
      const dst = path.join(tempRoot, rel)
      await mkdir(path.dirname(dst), { recursive: true })
      await cp(src, dst, { recursive: true, force: true })
      saved.push(rel)
    }
  }
  return { tempRoot, saved }
}

async function restoreYgtHiddenEntries({ tempRoot, saved }) {
  const ygtRoot = path.join(DEST_ROOT, 'ygt')
  for (const rel of saved) {
    const src = path.join(tempRoot, rel)
    const dst = path.join(ygtRoot, rel)
    await mkdir(path.dirname(dst), { recursive: true })
    await cp(src, dst, { recursive: true, force: true })
  }
  await rm(tempRoot, { recursive: true, force: true })
}

async function main() {
  const { source } = parseCliArgs(process.argv.slice(2))
  const pack = await loadSourcePack(source)
  const incomingSkills = new Set(
    pack.files
      .filter((entry) => /^[^/]+\/SKILL\.md$/.test(entry.path))
      .map((entry) => entry.path.split('/')[0])
  )
  if (incomingSkills.size < 10) {
    throw new Error(`Refusing sync: incoming pack only has ${incomingSkills.size} skills.`)
  }

  await mkdir(DEST_ROOT, { recursive: true })
  const ygtSnapshot = await snapshotYgtHiddenEntries()

  const existingEntries = await readdir(DEST_ROOT, { withFileTypes: true })
  const existingSkills = existingEntries.filter((entry) => entry.isDirectory()).map((e) => e.name)
  const prunedSkills = []

  for (const existingName of existingSkills) {
    if (PRESERVED_ORCA_SKILLS.has(existingName)) {
      continue
    }
    await rm(path.join(DEST_ROOT, existingName), { recursive: true, force: true })
    if (!incomingSkills.has(existingName)) {
      prunedSkills.push(existingName)
    }
  }

  for (const entry of pack.files) {
    const parts = assertSafeRelativePath(entry.path)
    if (PRESERVED_ORCA_SKILLS.has(parts[0])) {
      continue
    }
    const targetPath = path.join(DEST_ROOT, ...parts)
    await mkdir(path.dirname(targetPath), { recursive: true })
    const sanitized = sanitizePublicRepoContent(entry.path, entry.buffer)
    await writeFile(targetPath, sanitized)
  }

  if (incomingSkills.has('ygt')) {
    await restoreYgtHiddenEntries(ygtSnapshot)
  }
  await rm(ygtSnapshot.tempRoot, { recursive: true, force: true })

  console.log(
    [
      `Synced ${incomingSkills.size} DFHIS skills (${pack.files.length} files) from ${source}`,
      `Manifest version: ${pack.version}`,
      `Preserved Orca-only skills: ${[...PRESERVED_ORCA_SKILLS].join(', ')}`,
      prunedSkills.length > 0 ? `Pruned retired skills: ${prunedSkills.join(', ')}` : null
    ]
      .filter(Boolean)
      .join('\n')
  )
}

await main()
