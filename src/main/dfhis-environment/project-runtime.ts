import { access, readFile, readdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'

export type DfHisProjectFamily = 'his' | 'ygt' | 'unknown'
export type DfHisPackageManager = 'pnpm' | 'yarn' | 'npm' | 'unknown'

export type DfHisProjectRuntime = {
  family: DfHisProjectFamily
  nodeMajor: number | null
  nodeSource: 'repository' | 'project-family' | 'unknown'
  packageManager: DfHisPackageManager
  packageManagerSource: 'package-json' | 'lockfile' | 'unknown'
  nodeBinPath: string | null
}

type RuntimeResolverOptions = {
  homeDirectory?: string
  platform?: NodeJS.Platform
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

async function readText(filePath: string): Promise<string | null> {
  try {
    return (await readFile(filePath, 'utf8')).trim()
  } catch {
    return null
  }
}

function parseNodeMajor(value: string | null | undefined): number | null {
  const match = value?.match(/(?:^|[^\d])(\d{2})(?:\D|$)/)
  const major = match ? Number.parseInt(match[1], 10) : Number.NaN
  return Number.isFinite(major) && major >= 16 && major <= 99 ? major : null
}

async function readPackageJson(root: string): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
    return value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)) : null
  } catch {
    return null
  }
}

function resolveFamily(
  root: string,
  packageJson: Record<string, unknown> | null
): DfHisProjectFamily {
  const identity = `${root} ${String(packageJson?.name ?? '')}`.toLowerCase()
  if (/df[-_/\\]ygt|ygt[-_/\\]|\u533b\u5171\u4f53/.test(identity)) {
    return 'ygt'
  }
  if (/df[-_/\\](?:web|his|mic|bff|agg)|\u4e91his|dfhis/.test(identity)) {
    return 'his'
  }
  return 'unknown'
}

async function resolvePackageManager(
  root: string,
  packageJson: Record<string, unknown> | null
): Promise<Pick<DfHisProjectRuntime, 'packageManager' | 'packageManagerSource'>> {
  const declared = typeof packageJson?.packageManager === 'string' ? packageJson.packageManager : ''
  const declaredManager = /^(pnpm|yarn|npm)@/.exec(declared)?.[1]
  if (declaredManager === 'pnpm' || declaredManager === 'yarn' || declaredManager === 'npm') {
    return { packageManager: declaredManager, packageManagerSource: 'package-json' }
  }
  if (await pathExists(path.join(root, 'pnpm-lock.yaml'))) {
    return { packageManager: 'pnpm', packageManagerSource: 'lockfile' }
  }
  if (await pathExists(path.join(root, 'yarn.lock'))) {
    return { packageManager: 'yarn', packageManagerSource: 'lockfile' }
  }
  if (await pathExists(path.join(root, 'package-lock.json'))) {
    return { packageManager: 'npm', packageManagerSource: 'lockfile' }
  }
  return { packageManager: 'unknown', packageManagerSource: 'unknown' }
}

async function explicitNodeMajor(
  root: string,
  packageJson: Record<string, unknown> | null
): Promise<number | null> {
  const [nvmrc, nodeVersion, toolVersions] = await Promise.all([
    readText(path.join(root, '.nvmrc')),
    readText(path.join(root, '.node-version')),
    readText(path.join(root, '.tool-versions'))
  ])
  const toolVersionsNode = toolVersions?.match(/^nodejs\s+([^\s]+)$/m)?.[1]
  const engines = packageJson?.engines
  const engineNode =
    engines && typeof engines === 'object' && 'node' in engines ? String(engines.node ?? '') : ''
  return (
    parseNodeMajor(nvmrc) ??
    parseNodeMajor(nodeVersion) ??
    parseNodeMajor(toolVersionsNode) ??
    parseNodeMajor(engineNode)
  )
}

function compareVersionsDescending(left: string, right: string): number {
  return right.localeCompare(left, undefined, { numeric: true, sensitivity: 'base' })
}

async function firstNodeBin(
  root: string,
  major: number,
  platform: NodeJS.Platform,
  nestedInstallation: boolean
): Promise<string | null> {
  try {
    const entries = await readdir(root, { withFileTypes: true })
    const versions = entries
      .filter((entry) => entry.isDirectory() && parseNodeMajor(entry.name) === major)
      .map((entry) => entry.name)
      .sort(compareVersionsDescending)
    for (const version of versions) {
      const base = nestedInstallation
        ? path.join(root, version, 'installation')
        : path.join(root, version)
      const candidate = platform === 'win32' ? base : path.join(base, 'bin')
      const executable = path.join(candidate, platform === 'win32' ? 'node.exe' : 'node')
      if (await pathExists(executable)) {
        return candidate
      }
    }
  } catch {
    return null
  }
  return null
}

async function resolveNodeBinPath(
  major: number | null,
  options: RuntimeResolverOptions
): Promise<string | null> {
  if (!major) {
    return null
  }
  const homeDirectory = options.homeDirectory ?? homedir()
  const platform = options.platform ?? process.platform
  const roots = [
    path.join(homeDirectory, '.nvm', 'versions', 'node'),
    path.join(homeDirectory, '.fnm', 'node-versions'),
    path.join(homeDirectory, '.local', 'share', 'fnm', 'node-versions')
  ]
  for (const root of roots) {
    const direct = await firstNodeBin(root, major, platform, false)
    if (direct) {
      return direct
    }
    const installation = await firstNodeBin(root, major, platform, true)
    if (installation) {
      return installation
    }
  }
  return null
}

export async function resolveDfHisProjectRuntime(
  workspaceRoot: string | null | undefined,
  options: RuntimeResolverOptions = {}
): Promise<DfHisProjectRuntime> {
  const root = workspaceRoot?.trim() ? path.resolve(workspaceRoot) : ''
  const packageJson = root ? await readPackageJson(root) : null
  const family = resolveFamily(root, packageJson)
  const repositoryNodeMajor = root ? await explicitNodeMajor(root, packageJson) : null
  const nodeMajor = repositoryNodeMajor ?? (family === 'ygt' ? 22 : family === 'his' ? 18 : null)
  const [packageManager, nodeBinPath] = await Promise.all([
    root
      ? resolvePackageManager(root, packageJson)
      : Promise.resolve({
          packageManager: 'unknown' as const,
          packageManagerSource: 'unknown' as const
        }),
    resolveNodeBinPath(nodeMajor, options)
  ])
  return {
    family,
    nodeMajor,
    nodeSource: repositoryNodeMajor ? 'repository' : nodeMajor ? 'project-family' : 'unknown',
    ...packageManager,
    nodeBinPath
  }
}
