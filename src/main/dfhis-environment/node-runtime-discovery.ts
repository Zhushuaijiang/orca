import { runDfHisCommand } from './cli-prerequisites'
import {
  collectPosixNodeCandidates,
  collectWindowsNodeCandidateTiers,
  defaultStatNodeFile,
  isBareCommandName,
  isUsableNodeFile,
  isWindowsStoreStubPath,
  resolveRelativeWindowsNode,
  type NodeFileStat,
  type NodeStatFn
} from './node-runtime-candidates'

export const MIN_NODE_MAJOR = 18

const NODE_PROBE_SNIPPET =
  'if (process.versions.electron) process.exit(3);' +
  'const v = process.versions.node.split(".").map(Number);' +
  'if (!v[0] || v[0] < 18) process.exit(2);' +
  'console.log(process.versions.node + "|" + process.execPath);'

export {
  collectPosixNodeCandidates,
  collectWindowsNodeCandidateTiers,
  isWindowsStoreStubPath,
  type NodeFileStat,
  type NodeStatFn
}

export type NodeVersionTuple = readonly [number, number, number]

export type NodeRuntimeInfo = {
  path: string
  version: NodeVersionTuple
}

export type NodeProbeOptions = {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  homeDirectory?: string
  probeCandidate?: (candidate: string) => Promise<NodeRuntimeInfo | null>
  statFile?: NodeStatFn
}

export function getNodeInstallCommand(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') {
    return 'brew install node@20'
  }
  if (platform === 'win32') {
    return 'winget install --silent --accept-source-agreements --accept-package-agreements -e --id OpenJS.NodeJS.LTS'
  }
  return 'Install Node.js 18+ LTS from https://nodejs.org/'
}

export function parseNodeProbeOutput(stdout: string): NodeRuntimeInfo | null {
  const last = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .findLast((line) => line.length > 0)
  if (!last) {
    return null
  }
  const sepIndex = last.indexOf('|')
  if (sepIndex === -1) {
    return null
  }
  const versionMatch = /^v?(\d+)\.(\d+)\.(\d+)/.exec(last.slice(0, sepIndex).trim())
  const execPath = last.slice(sepIndex + 1).trim()
  if (!versionMatch || !execPath) {
    return null
  }
  const major = Number(versionMatch[1])
  const minor = Number(versionMatch[2])
  const patch = Number(versionMatch[3])
  if (!Number.isFinite(major) || major < MIN_NODE_MAJOR) {
    return null
  }
  return { path: execPath, version: [major, minor, patch] }
}

export async function probeNodeCandidate(
  candidate: string,
  options: NodeProbeOptions = {}
): Promise<NodeRuntimeInfo | null> {
  const raw = candidate.trim()
  if (!raw) {
    return null
  }
  const isWindows = (options.platform ?? process.platform) === 'win32'
  const env = options.env ?? process.env
  const statFile = options.statFile ?? defaultStatNodeFile
  if (isWindows && isWindowsStoreStubPath(raw)) {
    return null
  }
  let target = raw
  if (isWindows) {
    if (isBareCommandName(raw)) {
      const resolved = await resolveRelativeWindowsNode(raw, env, statFile)
      if (!resolved) {
        return null
      }
      target = resolved
    } else if (!(await isUsableNodeFile(raw, true, statFile))) {
      return null
    }
  } else if (!isBareCommandName(raw) && !(await isUsableNodeFile(raw, false, statFile))) {
    return null
  }

  const result = await runDfHisCommand(target, ['-e', NODE_PROBE_SNIPPET], 5000)
  if (!result.ok) {
    return null
  }
  const parsed = parseNodeProbeOutput(result.stdout)
  if (!parsed || parsed.version[0] < MIN_NODE_MAJOR) {
    return null
  }
  if (!(await isUsableNodeFile(parsed.path, isWindows, statFile))) {
    return null
  }
  return parsed
}

async function pickHighestValidNode(
  candidates: readonly string[],
  isWindows: boolean,
  probe: (candidate: string) => Promise<NodeRuntimeInfo | null>
): Promise<NodeRuntimeInfo | null> {
  const verified: { info: NodeRuntimeInfo; index: number }[] = []
  for (const [index, candidate] of candidates.entries()) {
    const info = await probe(candidate)
    if (!info || info.version[0] < MIN_NODE_MAJOR) {
      continue
    }
    if (isWindows && isWindowsStoreStubPath(info.path)) {
      continue
    }
    verified.push({ info, index })
  }
  if (verified.length === 0) {
    return null
  }
  verified.sort(
    (a, b) =>
      b.info.version[0] - a.info.version[0] ||
      b.info.version[1] - a.info.version[1] ||
      b.info.version[2] - a.info.version[2] ||
      a.index - b.index
  )
  return verified[0]!.info
}

export async function resolveNode18Executable(
  override?: string | null,
  options: NodeProbeOptions = {}
): Promise<NodeRuntimeInfo | null> {
  if (override === null) {
    return null
  }
  const isWindows = (options.platform ?? process.platform) === 'win32'
  const probe = options.probeCandidate ?? ((candidate) => probeNodeCandidate(candidate, options))
  if (override !== undefined) {
    const trimmed = override.trim()
    if (!trimmed || (isWindows && isWindowsStoreStubPath(trimmed))) {
      return null
    }
    const info = await probe(trimmed)
    return info &&
      info.version[0] >= MIN_NODE_MAJOR &&
      (!isWindows || !isWindowsStoreStubPath(info.path))
      ? info
      : null
  }

  if (isWindows) {
    const tiers = await collectWindowsNodeCandidateTiers(options)
    for (const tier of tiers) {
      const winner = await pickHighestValidNode(tier, true, probe)
      if (winner) {
        return winner
      }
    }
    return null
  }

  const posixCandidates = await collectPosixNodeCandidates(options)
  return pickHighestValidNode(posixCandidates, false, probe)
}
