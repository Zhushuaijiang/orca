import { homedir } from 'node:os'
import path from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import type { DfHisEnvironmentPrerequisiteResult } from '../../shared/dfhis-environment-types'
import {
  assertBundledSkillPackExists,
  copyBundledSkillPack,
  findMissingBundledSkill,
  getBundledSkillPackPath,
  getTargetDirectory,
  hashPackDirectory,
  listPackFiles,
  pruneBundledSkillPack,
  readManifest,
  writeManifest
} from './bundled-skill-pack-files'
import { planSkillSync } from './bundled-skill-pack-sync'
import {
  resolveUniqueSkillTargets,
  skillPackSourceLockKey,
  skillPackTargetLockKeyFromCanonicalKey,
  withSerializedSkillPackOperation
} from './skill-pack-path-serialization'
import type {
  BundledSkillPackDefinition,
  BundledSkillPackTarget,
  EnvironmentBundledSkillPackDefinition
} from './bundled-skill-pack-types'

export type {
  BundledSkillPackDefinition,
  BundledSkillPackManifest,
  BundledSkillPackTarget
} from './bundled-skill-pack-types'

function getAppVersion(): string {
  return hasAppEnvironment() ? getAppEnvironment().getVersion() : '0.0.0'
}

function sameSkillHashes(
  left: Record<string, string> | undefined,
  right: Record<string, string>
): boolean {
  const current = left ?? {}
  const currentKeys = Object.keys(current)
  const nextKeys = Object.keys(right)
  return (
    currentKeys.length === nextKeys.length &&
    nextKeys.every((name) => current[name] === right[name])
  )
}

async function checkBundledSkillPackTarget<Target extends BundledSkillPackTarget>(
  definition: BundledSkillPackDefinition<string, Target>,
  target: Target,
  sourceDirectory: string,
  sourceHash: string,
  sourceFiles: readonly string[],
  homeDirectory: string
): Promise<Omit<DfHisEnvironmentPrerequisiteResult, 'id'> & { id: Target['id'] }> {
  const targetDirectory = getTargetDirectory(target, homeDirectory)
  const missingSkillName = await findMissingBundledSkill(definition, targetDirectory)
  if (missingSkillName) {
    return {
      id: target.id,
      label: target.label,
      status: 'missing',
      summary: `${missingSkillName} is not installed`,
      detail: targetDirectory,
      fixable: true
    }
  }

  let installedHash: string
  try {
    installedHash = await hashPackDirectory(definition, targetDirectory, sourceFiles)
  } catch {
    return {
      id: target.id,
      label: target.label,
      status: 'invalid',
      summary: 'Installed pack is missing bundled files',
      detail: targetDirectory,
      fixable: true
    }
  }
  const plan = await planSkillSync(definition, sourceDirectory, targetDirectory, sourceHash)
  if (
    (installedHash === sourceHash && plan.prune.length === 0) ||
    (plan.copy.length === 0 && plan.prune.length === 0 && plan.preserve.length === 0)
  ) {
    return {
      id: target.id,
      label: target.label,
      status: 'ok',
      summary: (await readManifest(definition, targetDirectory))
        ? 'Installed and current'
        : 'Installed; manifest will be refreshed on repair',
      detail: targetDirectory,
      fixable: true
    }
  }
  if (plan.copy.length === 0 && plan.prune.length === 0) {
    return {
      id: target.id,
      label: target.label,
      status: 'invalid',
      summary: 'Installed pack has local modifications',
      detail: targetDirectory,
      fixable: false
    }
  }

  return {
    id: target.id,
    label: target.label,
    status: 'invalid',
    summary:
      plan.copy.length === 0 && plan.prune.length > 0
        ? `Installed pack has ${plan.prune.length} retired skill(s) to clean up`
        : (await readManifest(definition, targetDirectory))
          ? 'Installed pack is outdated'
          : 'Legacy pack differs from bundled version',
    detail: targetDirectory,
    fixable: true
  }
}

async function installBundledSkillPackTarget(
  definition: BundledSkillPackDefinition,
  target: BundledSkillPackTarget,
  sourceDirectory: string,
  sourceHash: string,
  sourceFiles: readonly string[],
  homeDirectory: string
): Promise<string> {
  const targetDirectory = getTargetDirectory(target, homeDirectory)
  const current = await checkBundledSkillPackTarget(
    definition,
    target,
    sourceDirectory,
    sourceHash,
    sourceFiles,
    homeDirectory
  )
  const plan = await planSkillSync(definition, sourceDirectory, targetDirectory, sourceHash)
  const manifest = await readManifest(definition, targetDirectory)
  const hashesMatch = sameSkillHashes(manifest?.skillHashes, plan.skillHashes)
  if (plan.copy.length === 0 && plan.prune.length === 0) {
    if (!hashesMatch || manifest?.packageHash !== sourceHash) {
      await writeManifest(
        definition,
        target,
        targetDirectory,
        sourceHash,
        getAppVersion(),
        plan.skillHashes
      )
    }
    if (plan.preserve.length > 0 || (current.status === 'invalid' && !current.fixable)) {
      return `${target.label} has local modifications; leaving ${targetDirectory} unchanged.`
    }
    return `${target.label} is installed and current at ${targetDirectory}.`
  }
  if (plan.copy.length > 0) {
    await copyBundledSkillPack(definition, sourceDirectory, targetDirectory, plan.copy)
  }
  if (plan.prune.length > 0) {
    await pruneBundledSkillPack(targetDirectory, plan.prune)
  }
  await writeManifest(
    definition,
    target,
    targetDirectory,
    sourceHash,
    getAppVersion(),
    plan.skillHashes
  )
  const prunedNote = plan.prune.length > 0 ? ` Pruned ${plan.prune.length} retired skill(s).` : ''
  if (plan.preserve.length > 0) {
    return `Updated ${target.label}; kept local modifications in ${plan.preserve.join(', ')}.${prunedNote}`
  }
  return `Installed ${target.label} to ${targetDirectory}.${prunedNote}`
}

export function getBundledSkillPackSkillPath<
  SkillName extends string,
  Target extends BundledSkillPackTarget
>(
  definition: BundledSkillPackDefinition<SkillName, Target>,
  providerTarget: Target['providerTarget'],
  homeDirectory = homedir(),
  skillName: SkillName = definition.skillNames[0]
): string {
  const target = definition.targets.find((candidate) => candidate.providerTarget === providerTarget)
  if (!target) {
    throw new Error(`Unknown ${definition.label} target: ${providerTarget}`)
  }
  return path.join(getTargetDirectory(target, homeDirectory), skillName, 'SKILL.md')
}

export async function checkBundledSkillPackPrerequisites(
  definition: EnvironmentBundledSkillPackDefinition,
  homeDirectory = homedir(),
  sourceDirectory = getBundledSkillPackPath(definition)
): Promise<DfHisEnvironmentPrerequisiteResult[]> {
  const sourceKey = await skillPackSourceLockKey(sourceDirectory)
  return withSerializedSkillPackOperation(sourceKey, async () => {
    await assertBundledSkillPackExists(definition, sourceDirectory)
    const sourceFiles = await listPackFiles(definition, sourceDirectory)
    const sourceHash = await hashPackDirectory(definition, sourceDirectory, sourceFiles)
    const { entries, ownerByCanonicalKey } = await resolveUniqueSkillTargets(
      definition.targets,
      (target) => getTargetDirectory(target, homeDirectory)
    )
    const checkByCanonicalKey = new Map<string, DfHisEnvironmentPrerequisiteResult>()
    await Promise.all(
      [...ownerByCanonicalKey.values()].map(async (owner) => {
        const result = await withSerializedSkillPackOperation(
          skillPackTargetLockKeyFromCanonicalKey(owner.canonicalKey),
          () =>
            checkBundledSkillPackTarget(
              definition,
              owner.target,
              sourceDirectory,
              sourceHash,
              sourceFiles,
              homeDirectory
            )
        )
        checkByCanonicalKey.set(owner.canonicalKey, result)
      })
    )
    return entries.map((entry) => ({
      ...checkByCanonicalKey.get(entry.canonicalKey)!,
      id: entry.target.id,
      label: entry.target.label,
      detail: entry.targetDirectory
    }))
  })
}

export async function installBundledSkillPackFromLockedSource(
  definition: BundledSkillPackDefinition,
  homeDirectory = homedir(),
  sourceDirectory = getBundledSkillPackPath(definition)
): Promise<string[]> {
  await assertBundledSkillPackExists(definition, sourceDirectory)
  const sourceFiles = await listPackFiles(definition, sourceDirectory)
  const sourceHash = await hashPackDirectory(definition, sourceDirectory, sourceFiles)
  const { entries, ownerByCanonicalKey } = await resolveUniqueSkillTargets(
    definition.targets,
    (target) => getTargetDirectory(target, homeDirectory)
  )
  // Deduplicate symlink-aliased homes so concurrent targets never race on the same physical directory.
  return Promise.all(
    entries.map((entry) => {
      const owner = ownerByCanonicalKey.get(entry.canonicalKey)!
      if (owner !== entry) {
        return Promise.resolve(
          `${entry.target.label} shares ${owner.targetDirectory} with ${owner.target.label}; skipped duplicate sync.`
        )
      }
      return withSerializedSkillPackOperation(
        skillPackTargetLockKeyFromCanonicalKey(entry.canonicalKey),
        () =>
          installBundledSkillPackTarget(
            definition,
            entry.target,
            sourceDirectory,
            sourceHash,
            sourceFiles,
            homeDirectory
          )
      )
    })
  )
}

export async function ensureBundledSkillPackInstalled(
  definition: BundledSkillPackDefinition,
  homeDirectory = homedir(),
  sourceDirectory = getBundledSkillPackPath(definition)
): Promise<string[]> {
  const sourceKey = await skillPackSourceLockKey(sourceDirectory)
  return withSerializedSkillPackOperation(sourceKey, () =>
    installBundledSkillPackFromLockedSource(definition, homeDirectory, sourceDirectory)
  )
}
