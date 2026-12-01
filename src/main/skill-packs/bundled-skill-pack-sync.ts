import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import {
  getBundledSkillPackPath,
  hashSkillDirectory,
  listBundledSkillNames,
  pathExists,
  readManifest
} from './bundled-skill-pack-files'
import type { BundledSkillPackDefinition } from './bundled-skill-pack-types'

export type SkillSyncPlan = {
  copy: string[]
  preserve: string[]
  prune: string[]
  skillHashes: Record<string, string>
}

async function isSameDirectory(left: string, right: string): Promise<boolean> {
  try {
    return (await realpath(left)) === (await realpath(right))
  } catch {
    return path.resolve(left) === path.resolve(right)
  }
}

async function installedSkillHash(
  definition: BundledSkillPackDefinition,
  skillDirectory: string
): Promise<string | null> {
  try {
    const stat = await lstat(skillDirectory)
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return null
    }
  } catch {
    return null
  }
  if (!(await pathExists(path.join(skillDirectory, 'SKILL.md')))) {
    return null
  }
  return hashSkillDirectory(definition, skillDirectory)
}

// Why: a pack-wide hash change used to replace every skill, so an edit to one
// skill was lost when any other skill updated. Compare each skill with the
// upstream hash recorded at install. Without that record, keep a skill that
// matches neither the incoming pack nor the app bundle — that is the local edit.
export async function planSkillSync(
  definition: BundledSkillPackDefinition,
  sourceDirectory: string,
  targetDirectory: string,
  sourceHash: string
): Promise<SkillSyncPlan> {
  const manifest = await readManifest(definition, targetDirectory)
  const recordedHashes = manifest?.skillHashes
  const sourceUnchanged = manifest?.packageHash === sourceHash
  const bundledDirectory = getBundledSkillPackPath(definition)
  const sourceIsBundle = await isSameDirectory(sourceDirectory, bundledDirectory)
  const skillNames = await listBundledSkillNames(sourceDirectory)
  const sourceSkillSet = new Set(skillNames)
  const copy: string[] = []
  const preserve: string[] = []
  const prune: string[] = []
  const skillHashes: Record<string, string> = {}

  for (const skillName of skillNames) {
    const sourceSkillHash = await hashSkillDirectory(
      definition,
      path.join(sourceDirectory, skillName)
    )
    const installedHash = await installedSkillHash(
      definition,
      path.join(targetDirectory, skillName)
    )
    if (!installedHash) {
      copy.push(skillName)
      skillHashes[skillName] = sourceSkillHash
      continue
    }
    if (installedHash === sourceSkillHash) {
      skillHashes[skillName] = sourceSkillHash
      continue
    }

    const recordedHash = recordedHashes?.[skillName]
    if (recordedHash) {
      if (installedHash === recordedHash) {
        copy.push(skillName)
        skillHashes[skillName] = sourceSkillHash
      } else {
        preserve.push(skillName)
        skillHashes[skillName] = recordedHash
      }
      continue
    }

    if (manifest && sourceUnchanged) {
      preserve.push(skillName)
      skillHashes[skillName] = sourceSkillHash
      continue
    }

    if (manifest && !sourceIsBundle) {
      const bundledHash = await installedSkillHash(
        definition,
        path.join(bundledDirectory, skillName)
      )
      if (bundledHash && installedHash === bundledHash) {
        copy.push(skillName)
        skillHashes[skillName] = sourceSkillHash
        continue
      }
      preserve.push(skillName)
      skillHashes[skillName] = sourceSkillHash
      continue
    }

    copy.push(skillName)
    skillHashes[skillName] = sourceSkillHash
  }

  // Prune previously installed pack skills that were retired/consolidated in the
  // incoming pack, as long as the user has not edited them locally.
  if (recordedHashes) {
    for (const [recordedName, recordedHash] of Object.entries(recordedHashes)) {
      if (sourceSkillSet.has(recordedName)) {
        continue
      }
      const installedHash = await installedSkillHash(
        definition,
        path.join(targetDirectory, recordedName)
      )
      if (!installedHash) {
        continue
      }
      if (installedHash === recordedHash) {
        prune.push(recordedName)
      } else {
        preserve.push(recordedName)
        skillHashes[recordedName] = recordedHash
      }
    }
  }

  return { copy, preserve, prune, skillHashes }
}
