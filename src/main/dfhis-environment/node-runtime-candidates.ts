import { lstat, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

const EMBEDDED_NODE_MAX_DEPTH = 5
const EMBEDDED_NODE_MAX_RESULTS = 24
const EMBEDDED_NODE_PRUNE_DIRS = new Set([
  'node_modules',
  '.git',
  'site-packages',
  'include',
  'doc',
  'cache',
  'caches',
  'logs',
  'tmp',
  'temp',
  'worktrees',
  'sessions',
  'blobs',
  'backups',
  'skills',
  '__pycache__'
])

const IDE_DOT_DIRS = ['.workbuddy', '.workbuddy-ai', '.codebuddy', '.qoder'] as const

export type NodeFileStat = {
  isFile: boolean
  size: number
}

export type NodeStatFn = (targetPath: string) => Promise<NodeFileStat | null>

export function isWindowsStoreStubPath(targetPath: string): boolean {
  if (!targetPath) {
    return false
  }
  return targetPath.replaceAll('/', '\\').toLowerCase().includes('\\microsoft\\windowsapps\\')
}

export async function defaultStatNodeFile(targetPath: string): Promise<NodeFileStat | null> {
  try {
    const info = await stat(targetPath)
    return { isFile: info.isFile(), size: info.size }
  } catch {
    return null
  }
}

export async function isUsableNodeFile(
  targetPath: string,
  isWindows: boolean,
  statFile: NodeStatFn
): Promise<boolean> {
  if (!targetPath || (isWindows && isWindowsStoreStubPath(targetPath))) {
    return false
  }
  const info = await statFile(targetPath)
  if (!info || !info.isFile) {
    return false
  }
  // Microsoft Store aliases appear as 0-byte reparse stubs; reject before spawning.
  return !isWindows || info.size > 0
}

export function isBareCommandName(candidate: string): boolean {
  return !candidate.includes('/') && !candidate.includes('\\') && !/^[A-Za-z]:/.test(candidate)
}

export async function resolveRelativeWindowsNode(
  command: string,
  env: NodeJS.ProcessEnv,
  statFile: NodeStatFn
): Promise<string | null> {
  const rawPath = env.PATH ?? env.Path ?? ''
  const fileNames = /\.exe$/i.test(command) ? [command] : [`${command}.exe`, command]
  for (const entry of rawPath.split(';')) {
    const dir = entry.trim().replace(/^"+|"+$/g, '')
    if (!dir) {
      continue
    }
    for (const fileName of fileNames) {
      const candidate = path.win32.join(dir, fileName)
      if (await isUsableNodeFile(candidate, true, statFile)) {
        return candidate
      }
    }
  }
  return null
}

async function listSubdirNames(dirPath: string): Promise<string[]> {
  try {
    return (await readdir(dirPath)).sort()
  } catch {
    return []
  }
}

async function boundedBfsWindowsNodeExes(rootDir: string): Promise<string[]> {
  const found: string[] = []
  const seenFiles = new Set<string>()
  const visitedDirs = new Set<string>()
  const queue: [string, number][] = [[rootDir, 0]]
  while (queue.length > 0 && found.length < EMBEDDED_NODE_MAX_RESULTS) {
    const [curDir, depth] = queue.shift()!
    const realDir = (await realpath(curDir).catch(() => curDir)).toLowerCase()
    if (visitedDirs.has(realDir)) {
      continue
    }
    visitedDirs.add(realDir)
    for (const name of await listSubdirNames(curDir)) {
      const lower = name.toLowerCase()
      const full = path.join(curDir, name)
      const info = await lstat(full).catch(() => null)
      if (!info || info.isSymbolicLink()) {
        continue
      }
      if (lower === 'node.exe' && info.isFile() && info.size > 0 && !isWindowsStoreStubPath(full)) {
        const key = full.replaceAll('/', '\\').toLowerCase()
        if (!seenFiles.has(key)) {
          seenFiles.add(key)
          found.push(full)
          if (found.length >= EMBEDDED_NODE_MAX_RESULTS) {
            break
          }
        }
      } else if (
        depth < EMBEDDED_NODE_MAX_DEPTH &&
        info.isDirectory() &&
        !EMBEDDED_NODE_PRUNE_DIRS.has(lower)
      ) {
        queue.push([full, depth + 1])
      }
    }
  }
  return found
}

export async function collectWindowsNodeCandidateTiers(
  options: {
    env?: NodeJS.ProcessEnv
    homeDirectory?: string
    statFile?: NodeStatFn
  } = {}
): Promise<readonly (readonly string[])[]> {
  const env = options.env ?? process.env
  const statFile = options.statFile ?? defaultStatNodeFile
  const userHome = options.homeDirectory ?? env.USERPROFILE ?? homedir()
  const localApp = env.LOCALAPPDATA ?? ''
  const appData = env.APPDATA ?? ''
  const progFiles = env.ProgramFiles ?? ''
  const progFilesX86 = env['ProgramFiles(x86)'] ?? ''
  const p = path.win32
  const seen = new Set<string>()

  const addIfUsable = async (bucket: string[], cand: string): Promise<void> => {
    if (!cand || isWindowsStoreStubPath(cand)) {
      return
    }
    const key = cand.replaceAll('/', '\\').toLowerCase()
    if (seen.has(key)) {
      return
    }
    if (await isUsableNodeFile(cand, true, statFile)) {
      seen.add(key)
      bucket.push(cand)
    }
  }

  const tier1: string[] = []
  for (const entry of (env.PATH ?? env.Path ?? '').split(';')) {
    const dir = entry.trim().replace(/^"+|"+$/g, '')
    if (dir) {
      await addIfUsable(tier1, p.join(dir, 'node.exe'))
    }
  }

  const tier2: string[] = []
  for (const cand of [
    progFiles ? p.join(progFiles, 'nodejs', 'node.exe') : '',
    progFilesX86 ? p.join(progFilesX86, 'nodejs', 'node.exe') : '',
    localApp ? p.join(localApp, 'Programs', 'nodejs', 'node.exe') : '',
    p.join(userHome, '.volta', 'bin', 'node.exe'),
    localApp ? p.join(localApp, 'Volta', 'bin', 'node.exe') : '',
    'C:\\nodejs\\node.exe'
  ]) {
    await addIfUsable(tier2, cand)
  }
  for (const nvmRoot of [
    env.NVM_HOME ?? '',
    appData ? p.join(appData, 'nvm') : '',
    p.join(userHome, '.nvm')
  ]) {
    if (!nvmRoot) {
      continue
    }
    for (const entry of await listSubdirNames(nvmRoot)) {
      await addIfUsable(tier2, p.join(nvmRoot, entry, 'node.exe'))
    }
  }

  const tier3: string[] = []
  for (const dotDir of IDE_DOT_DIRS) {
    const versionsRoot = p.join(userHome, dotDir, 'binaries', 'node', 'versions')
    for (const verName of await listSubdirNames(versionsRoot)) {
      const versionDir = p.join(versionsRoot, verName)
      await addIfUsable(tier3, p.join(versionDir, 'node.exe'))
      await addIfUsable(tier3, p.join(versionDir, 'bin', 'node.exe'))
    }
    for (const cand of await boundedBfsWindowsNodeExes(p.join(userHome, dotDir))) {
      await addIfUsable(tier3, cand)
    }
  }

  return [tier1, tier2, tier3]
}

export async function collectPosixNodeCandidates(
  options: {
    env?: NodeJS.ProcessEnv
    homeDirectory?: string
    statFile?: NodeStatFn
  } = {}
): Promise<string[]> {
  const env = options.env ?? process.env
  const statFile = options.statFile ?? defaultStatNodeFile
  const userHome = options.homeDirectory ?? env.HOME ?? homedir()
  const candidates: string[] = []
  const seen = new Set<string>()

  const addIfUsable = async (cand: string): Promise<void> => {
    if (!cand || seen.has(cand)) {
      return
    }
    if (await isUsableNodeFile(cand, false, statFile)) {
      seen.add(cand)
      candidates.push(cand)
    }
  }

  for (const entry of (env.PATH ?? '').split(':')) {
    const dir = entry.trim()
    if (dir) {
      await addIfUsable(path.join(dir, 'node'))
    }
  }
  for (const stdPath of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    await addIfUsable(stdPath)
  }

  const nvmVersionsRoot = path.join(userHome, '.nvm', 'versions', 'node')
  for (const verName of await listSubdirNames(nvmVersionsRoot)) {
    await addIfUsable(path.join(nvmVersionsRoot, verName, 'bin', 'node'))
  }
  for (const extra of [
    path.join(userHome, '.volta', 'bin', 'node'),
    path.join(userHome, '.asdf', 'shims', 'node'),
    path.join(userHome, '.local', 'share', 'mise', 'shims', 'node')
  ]) {
    await addIfUsable(extra)
  }
  for (const dotDir of IDE_DOT_DIRS) {
    const versionsRoot = path.join(userHome, dotDir, 'binaries', 'node', 'versions')
    for (const verName of await listSubdirNames(versionsRoot)) {
      await addIfUsable(path.join(versionsRoot, verName, 'bin', 'node'))
    }
  }
  return candidates
}
