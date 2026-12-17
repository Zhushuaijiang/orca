import { lstat, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'

const MAX_SYMLINK_HOPS = 16
const activeOperationQueues = new Map<string, Promise<void>>()

export function getErrnoCode(error: unknown): string | undefined {
  return typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'string'
    ? error.code
    : undefined
}

async function resolveFollowingMissingSymlinks(targetPath: string, depth = 0): Promise<string> {
  const absolute = path.resolve(targetPath)
  if (depth >= MAX_SYMLINK_HOPS) {
    return absolute
  }
  try {
    return await realpath(absolute)
  } catch (error) {
    const code = getErrnoCode(error)
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      return absolute
    }
  }
  try {
    const entryStat = await lstat(absolute)
    if (entryStat.isSymbolicLink()) {
      const linkTarget = await readlink(absolute)
      return await resolveFollowingMissingSymlinks(
        path.resolve(path.dirname(absolute), linkTarget),
        depth + 1
      )
    }
  } catch {
    // Leaf does not exist yet; resolve its deepest existing ancestor below.
  }
  const parent = path.dirname(absolute)
  if (parent === absolute) {
    return absolute
  }
  const resolvedParent = await resolveFollowingMissingSymlinks(parent, depth + 1)
  return path.join(resolvedParent, path.basename(absolute))
}

/** Resolve symlinks (including dangling targets) so overlapping skill roots map to one physical directory. */
export async function resolveCanonicalSkillDirectory(directoryPath: string): Promise<string> {
  return resolveFollowingMissingSymlinks(directoryPath)
}

export function skillPackPathKey(canonicalPath: string): string {
  return process.platform === 'win32' ? canonicalPath.toLowerCase() : canonicalPath
}

export async function skillPackSourceLockKey(directoryPath: string): Promise<string> {
  return `source:${skillPackPathKey(await resolveCanonicalSkillDirectory(directoryPath))}`
}

export function skillPackTargetLockKeyFromCanonicalKey(canonicalKey: string): string {
  return `target:${canonicalKey}`
}

export async function skillPackTargetLockKey(directoryPath: string): Promise<string> {
  return skillPackTargetLockKeyFromCanonicalKey(
    skillPackPathKey(await resolveCanonicalSkillDirectory(directoryPath))
  )
}

export type ResolvedSkillTargetEntry<Target> = {
  target: Target
  targetDirectory: string
  canonicalKey: string
}

/** Map each configured target to its canonical physical directory and first owning target. */
export async function resolveUniqueSkillTargets<Target>(
  targets: readonly Target[],
  getDirectory: (target: Target) => string
): Promise<{
  entries: ResolvedSkillTargetEntry<Target>[]
  ownerByCanonicalKey: Map<string, ResolvedSkillTargetEntry<Target>>
}> {
  const entries = await Promise.all(
    targets.map(async (target) => {
      const targetDirectory = getDirectory(target)
      const canonicalDirectory = await resolveCanonicalSkillDirectory(targetDirectory)
      return { target, targetDirectory, canonicalKey: skillPackPathKey(canonicalDirectory) }
    })
  )
  const ownerByCanonicalKey = new Map<string, ResolvedSkillTargetEntry<Target>>()
  for (const entry of entries) {
    if (!ownerByCanonicalKey.has(entry.canonicalKey)) {
      ownerByCanonicalKey.set(entry.canonicalKey, entry)
    }
  }
  return { entries, ownerByCanonicalKey }
}

/** Serialize in-process skill-pack operations sharing a canonical source or target directory. */
export async function withSerializedSkillPackOperation<T>(
  key: string,
  operation: () => Promise<T>
): Promise<T> {
  const previous = activeOperationQueues.get(key) ?? Promise.resolve()
  let releaseCurrent!: () => void
  const current = new Promise<void>((resolve) => {
    releaseCurrent = resolve
  })
  const tail = previous.then(() => current)
  activeOperationQueues.set(key, tail)
  await previous
  try {
    return await operation()
  } finally {
    releaseCurrent()
    if (activeOperationQueues.get(key) === tail) {
      activeOperationQueues.delete(key)
    }
  }
}
