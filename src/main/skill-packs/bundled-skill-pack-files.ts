import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { copyPath } from '../../shared/copy-path'
import path from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../shared/app-environment'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import { getErrnoCode, resolveCanonicalSkillDirectory } from './skill-pack-path-serialization'
import type {
  BundledSkillPackDefinition,
  BundledSkillPackManifest,
  BundledSkillPackTarget
} from './bundled-skill-pack-types'

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK)
    return true
  } catch {
    return false
  }
}

export function getBundledSkillPackPath(definition: BundledSkillPackDefinition): string {
  return hasAppEnvironment() && getAppEnvironment().isPackaged()
    ? path.join(process.resourcesPath, definition.bundledResourcePath)
    : path.join(process.cwd(), 'resources', definition.bundledResourcePath)
}

export function getTargetDirectory(target: BundledSkillPackTarget, homeDirectory: string): string {
  return path.join(homeDirectory, ...target.relativeDirectory)
}

export function getTargetManifestPath(
  definition: BundledSkillPackDefinition,
  targetDirectory: string
): string {
  return path.join(targetDirectory, definition.manifestFileName)
}

export function shouldSkipPackFile(filePath: string, manifestFileName: string): boolean {
  const parts = filePath.split(path.sep)
  const fileName = parts.at(-1)
  return (
    parts.includes('__pycache__') ||
    parts.includes('.DS_Store') ||
    fileName === manifestFileName ||
    (fileName !== undefined &&
      fileName.startsWith(`${manifestFileName}.`) &&
      fileName.endsWith('.tmp'))
  )
}

export async function listPackFiles(
  definition: BundledSkillPackDefinition,
  directory: string,
  baseDirectory = directory
): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name)
    const relativePath = path.relative(baseDirectory, fullPath)
    if (shouldSkipPackFile(relativePath, definition.manifestFileName)) {
      continue
    }
    if (entry.isDirectory()) {
      files.push(...(await listPackFiles(definition, fullPath, baseDirectory)))
    } else if (entry.isFile()) {
      files.push(relativePath)
    }
  }
  return files.sort((left, right) => left.localeCompare(right, 'en'))
}

export async function hashPackDirectory(
  definition: BundledSkillPackDefinition,
  directory: string,
  relativePaths?: readonly string[]
): Promise<string> {
  const hash = createHash('sha256')
  const files = relativePaths
    ? [...relativePaths].sort((left, right) => left.localeCompare(right, 'en'))
    : await listPackFiles(definition, directory)
  for (const relativePath of files) {
    const normalizedPath = relativePath.split(path.sep).join('/')
    hash.update(normalizedPath)
    hash.update('\0')
    hash.update(await readFile(path.join(directory, relativePath)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

function skillHashesFromManifest(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  const hashes: Record<string, string> = {}
  for (const [name, hash] of Object.entries(value)) {
    if (!name || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) {
      return undefined
    }
    hashes[name] = hash
  }
  return hashes
}

export async function readManifest(
  definition: BundledSkillPackDefinition,
  targetDirectory: string
): Promise<BundledSkillPackManifest | null> {
  try {
    const parsed: unknown = JSON.parse(
      await readFile(getTargetManifestPath(definition, targetDirectory), 'utf8')
    )
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const manifest: Record<string, unknown> = Object.fromEntries(Object.entries(parsed))
    if (
      manifest.schemaVersion !== 1 ||
      typeof manifest.packageHash !== 'string' ||
      typeof manifest.providerTarget !== 'string' ||
      typeof manifest.installedAt !== 'string' ||
      typeof manifest.orcaVersion !== 'string'
    ) {
      return null
    }
    const skillHashes = skillHashesFromManifest(manifest.skillHashes)
    return {
      schemaVersion: 1,
      ...(typeof manifest.skillPackId === 'string' ? { skillPackId: manifest.skillPackId } : {}),
      ...(manifest.source === 'app-bundle' ? { source: 'app-bundle' } : {}),
      packageHash: manifest.packageHash,
      providerTarget: manifest.providerTarget,
      installedAt: manifest.installedAt,
      orcaVersion: manifest.orcaVersion,
      ...(skillHashes ? { skillHashes } : { skillHashes: undefined })
    }
  } catch {
    return null
  }
}

export async function listBundledSkillNames(sourceDirectory: string): Promise<string[]> {
  let sourceEntries
  try {
    sourceEntries = await readdir(sourceDirectory, { withFileTypes: true })
  } catch {
    return []
  }
  const skillNames = (
    await Promise.all(
      sourceEntries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => ({
          name: entry.name,
          isSkill: await pathExists(path.join(sourceDirectory, entry.name, 'SKILL.md'))
        }))
    )
  )
    .filter((entry) => entry.isSkill)
    .map((entry) => entry.name)
  return skillNames.sort((left, right) => left.localeCompare(right, 'en'))
}

export async function hashSkillDirectory(
  definition: BundledSkillPackDefinition,
  skillDirectory: string
): Promise<string> {
  return hashPackDirectory(
    definition,
    skillDirectory,
    await listPackFiles(definition, skillDirectory)
  )
}

const CONCURRENT_COPY_RETRY_DELAYS_MS = [25, 75]

async function copySkillDirectoryWithRetry(
  skillSourceDirectory: string,
  destinationDirectory: string,
  manifestFileName: string
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await copyPath(skillSourceDirectory, destinationDirectory, {
        recursive: true,
        force: true,
        errorOnExist: false,
        filter: (source) =>
          !shouldSkipPackFile(path.relative(skillSourceDirectory, source), manifestFileName)
      })
      return
    } catch (error) {
      const code = getErrnoCode(error)
      const isTransient = code === 'ENOENT' || code === 'EEXIST' || code === 'ENOTEMPTY'
      if (
        attempt >= CONCURRENT_COPY_RETRY_DELAYS_MS.length ||
        !isTransient ||
        !(await pathExists(skillSourceDirectory))
      ) {
        throw error
      }
      await new Promise<void>((resolve) =>
        setTimeout(resolve, CONCURRENT_COPY_RETRY_DELAYS_MS[attempt])
      )
    }
  }
}

export async function copyBundledSkillPack(
  definition: BundledSkillPackDefinition,
  sourceDirectory: string,
  targetDirectory: string,
  skillNames?: readonly string[]
): Promise<void> {
  const canonicalTargetDirectory = await resolveCanonicalSkillDirectory(targetDirectory)
  await mkdir(canonicalTargetDirectory, { recursive: true })
  const names = [
    ...new Set(skillNames ? [...skillNames] : await listBundledSkillNames(sourceDirectory))
  ]
  await Promise.all(
    names.map(async (skillName) => {
      const skillSourceDirectory = path.join(sourceDirectory, skillName)
      const destinationDirectory = path.join(canonicalTargetDirectory, skillName)
      try {
        const existing = await lstat(destinationDirectory)
        if (existing.isSymbolicLink() || !existing.isDirectory()) {
          await rm(destinationDirectory, { force: true })
        }
      } catch {
        // Destination does not exist yet.
      }
      await copySkillDirectoryWithRetry(
        skillSourceDirectory,
        destinationDirectory,
        definition.manifestFileName
      )
    })
  )
}

export async function pruneBundledSkillPack(
  targetDirectory: string,
  skillNames: readonly string[]
): Promise<void> {
  const canonicalTargetDirectory = await resolveCanonicalSkillDirectory(targetDirectory)
  const uniqueSkillNames = [...new Set(skillNames)]
  await Promise.all(
    uniqueSkillNames.map((skillName) => {
      const normalized = path.basename(skillName)
      if (!normalized || normalized === '.' || normalized === '..' || normalized !== skillName) {
        return Promise.resolve()
      }
      return rm(path.join(canonicalTargetDirectory, normalized), {
        recursive: true,
        force: true
      })
    })
  )
}

export async function findMissingBundledSkill(
  definition: BundledSkillPackDefinition,
  sourceDirectory: string
): Promise<string | null> {
  const missingSkill = (
    await Promise.all(
      definition.skillNames.map(async (skillName) => ({
        skillName,
        exists: await pathExists(path.join(sourceDirectory, skillName, 'SKILL.md'))
      }))
    )
  ).find((skill) => !skill.exists)
  return missingSkill?.skillName ?? null
}

export async function assertBundledSkillPackExists(
  definition: BundledSkillPackDefinition,
  sourceDirectory: string
): Promise<void> {
  const missingSkillName = await findMissingBundledSkill(definition, sourceDirectory)
  if (missingSkillName) {
    throw new Error(
      `Bundled ${definition.label} is missing ${missingSkillName} at ${sourceDirectory}.`
    )
  }
}

export async function writeManifest(
  definition: BundledSkillPackDefinition,
  target: BundledSkillPackTarget,
  targetDirectory: string,
  packageHash: string,
  orcaVersion: string,
  skillHashes?: Record<string, string>
): Promise<void> {
  const manifest: BundledSkillPackManifest = {
    schemaVersion: 1,
    skillPackId: definition.id,
    source: 'app-bundle',
    packageHash,
    ...(skillHashes ? { skillHashes } : {}),
    providerTarget: target.providerTarget,
    installedAt: new Date().toISOString(),
    orcaVersion
  }
  const canonicalTargetDirectory = await resolveCanonicalSkillDirectory(targetDirectory)
  await mkdir(canonicalTargetDirectory, { recursive: true })
  await writePluginFileAtomically(
    getTargetManifestPath(definition, canonicalTargetDirectory),
    `${JSON.stringify(manifest, null, 2)}\n`,
    {
      mode: 0o644
    }
  )
}
