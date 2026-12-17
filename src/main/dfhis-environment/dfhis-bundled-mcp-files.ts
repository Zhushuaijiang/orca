import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, mkdir, realpath, rm, rmdir, unlink } from 'node:fs/promises'
import { copyPath } from '../../shared/copy-path'
import { homedir } from 'node:os'
import path from 'node:path'
import { UNIVERSAL_AGENT_SKILL_HOME_DIRECTORY } from '../../shared/agent-skill-home-directories'
import { writePluginFileAtomically } from '../plugins/installation/plugin-atomic-file-write'
import {
  getBundledSkillPackPath,
  getTargetManifestPath,
  hashPackDirectory,
  hashSkillDirectory,
  readManifest,
  shouldSkipPackFile
} from '../skill-packs/bundled-skill-pack-files'
import {
  getErrnoCode,
  skillPackTargetLockKey,
  withSerializedSkillPackOperation
} from '../skill-packs/skill-pack-path-serialization'
import { DFHIS_BUNDLED_SKILL_PACK } from './dfhis-workflow-pack-targets'

export type LegacyGeminiMirrorPolicy = 'none' | 'retire-if-exists' | 'sync-if-exists'

export type DfHisBundledMcpSkillRef = {
  readonly skillName: string
  readonly serverScriptName: string
  readonly registerScriptName?: string
  readonly requiredRelativeFiles?: readonly string[]
  readonly legacyGeminiMirror: LegacyGeminiMirrorPolicy
}

export async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath, constants.F_OK)
    return true
  } catch {
    return false
  }
}

const getUniversalSkillsRoot = (home: string): string =>
  path.join(home, ...UNIVERSAL_AGENT_SKILL_HOME_DIRECTORY)

const getUniversalSkillDir = (skillName: string, home: string): string =>
  path.join(getUniversalSkillsRoot(home), skillName)

export const getBundledMcpScriptPath = (
  spec: Pick<DfHisBundledMcpSkillRef, 'skillName' | 'serverScriptName'>,
  home = homedir()
): string => path.join(getUniversalSkillDir(spec.skillName, home), 'scripts', spec.serverScriptName)

export const getBundledMcpRegisterScriptPath = (
  spec: Pick<DfHisBundledMcpSkillRef, 'skillName' | 'registerScriptName'>,
  home = homedir()
): string =>
  path.join(
    getUniversalSkillDir(spec.skillName, home),
    'scripts',
    spec.registerScriptName ?? 'register_mcp.py'
  )

function isEnoentError(error: unknown): boolean {
  return getErrnoCode(error) === 'ENOENT'
}

async function copyCleanSkillDirectory(sourceDir: string, targetDir: string): Promise<void> {
  const stagingDir = `${targetDir}.staging-${process.pid}-${randomUUID()}`
  try {
    await mkdir(path.dirname(targetDir), { recursive: true })
    await copyPath(sourceDir, stagingDir, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(sourceDir, src)
        return !rel || !shouldSkipPackFile(rel, DFHIS_BUNDLED_SKILL_PACK.manifestFileName)
      }
    })
    await rm(targetDir, { recursive: true, force: true })
    await copyPath(stagingDir, targetDir, { recursive: true })
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

async function refreshPackManifestAfterSelfHeal(
  universalSkillsRoot: string,
  skillName: string,
  healedSkillDir: string
): Promise<void> {
  const existing = await readManifest(DFHIS_BUNDLED_SKILL_PACK, universalSkillsRoot)
  if (!existing) {
    return
  }
  const skillHash = await hashSkillDirectory(DFHIS_BUNDLED_SKILL_PACK, healedSkillDir)
  const skillHashes = existing.skillHashes
    ? { ...existing.skillHashes, [skillName]: skillHash }
    : undefined
  const packageHash = await hashPackDirectory(DFHIS_BUNDLED_SKILL_PACK, universalSkillsRoot)
  const updated = {
    ...existing,
    packageHash,
    ...(skillHashes ? { skillHashes } : {})
  }
  await writePluginFileAtomically(
    getTargetManifestPath(DFHIS_BUNDLED_SKILL_PACK, universalSkillsRoot),
    `${JSON.stringify(updated, null, 2)}\n`,
    { mode: 0o644 }
  )
}

function normalizePathForComparison(targetPath: string): string {
  return process.platform === 'win32' ? targetPath.toLowerCase() : targetPath
}

async function reconcileLegacyGeminiMirror(
  spec: DfHisBundledMcpSkillRef,
  homeDirectory: string,
  targetSkillDir: string,
  scriptPath: string
): Promise<void> {
  if (spec.legacyGeminiMirror === 'none') {
    return
  }
  const legacySkillDir = path.join(homeDirectory, '.gemini', 'skills', spec.skillName)
  if (spec.legacyGeminiMirror === 'retire-if-exists') {
    // Only retire the legacy mirror once canonical SKILL.md and MCP script are both verified.
    if (
      !(await fileExists(path.join(targetSkillDir, 'SKILL.md'))) ||
      !(await fileExists(scriptPath))
    ) {
      return
    }
    const stat = await lstat(legacySkillDir).catch(() => null)
    if (!stat) {
      return
    }
    if (stat.isSymbolicLink()) {
      try {
        await unlink(legacySkillDir)
      } catch (error: unknown) {
        if (isEnoentError(error)) {
          return
        }
        if (process.platform === 'win32') {
          await rmdir(legacySkillDir).catch((rmdirError: unknown) => {
            if (!isEnoentError(rmdirError)) {
              throw rmdirError
            }
          })
        } else {
          throw error
        }
      }
      return
    }
    if (stat.isDirectory()) {
      const [legacyReal, canonicalReal] = await Promise.all([
        realpath(legacySkillDir).catch((error: unknown) => {
          if (isEnoentError(error)) {
            return null
          }
          throw error
        }),
        realpath(targetSkillDir)
      ])
      if (
        legacyReal &&
        normalizePathForComparison(legacyReal) !== normalizePathForComparison(canonicalReal)
      ) {
        await rm(legacySkillDir, { recursive: true, force: true })
      }
    }
    return
  }

  const geminiHome = path.join(homeDirectory, '.gemini')
  if (await fileExists(geminiHome)) {
    const sourceHash = await hashSkillDirectory(DFHIS_BUNDLED_SKILL_PACK, targetSkillDir)
    const geminiHash = (await fileExists(path.join(legacySkillDir, 'SKILL.md')))
      ? await hashSkillDirectory(DFHIS_BUNDLED_SKILL_PACK, legacySkillDir).catch(() => null)
      : null
    if (geminiHash !== sourceHash) {
      await copyCleanSkillDirectory(targetSkillDir, legacySkillDir)
    }
  }
}

function getRequiredSkillRelativeFiles(spec: DfHisBundledMcpSkillRef): string[] {
  const entryRel = path.join('scripts', spec.serverScriptName)
  const extra = (spec.requiredRelativeFiles ?? []).map((rel) => rel.split('/').join(path.sep))
  return [...new Set([entryRel, ...extra])]
}

async function findMissingFilesInSkillDir(
  spec: DfHisBundledMcpSkillRef,
  skillDir: string
): Promise<string[]> {
  const missing: string[] = []
  for (const rel of getRequiredSkillRelativeFiles(spec)) {
    if (!(await fileExists(path.join(skillDir, rel)))) {
      missing.push(rel)
    }
  }
  return missing
}

export async function findMissingBundledMcpFiles(
  spec: DfHisBundledMcpSkillRef,
  homeDirectory = homedir()
): Promise<string[]> {
  return findMissingFilesInSkillDir(spec, getUniversalSkillDir(spec.skillName, homeDirectory))
}

export async function ensureBundledSkillMcpFilesPresent(
  spec: DfHisBundledMcpSkillRef,
  homeDirectory: string,
  bundledPackDir?: string
): Promise<boolean> {
  const universalSkillsRoot = getUniversalSkillsRoot(homeDirectory)
  const targetSkillDir = getUniversalSkillDir(spec.skillName, homeDirectory)
  const scriptPath = getBundledMcpScriptPath(spec, homeDirectory)
  const targetKey = await skillPackTargetLockKey(universalSkillsRoot)
  return withSerializedSkillPackOperation(targetKey, async () => {
    if ((await findMissingFilesInSkillDir(spec, targetSkillDir)).length > 0) {
      const fallbackRoot = bundledPackDir ?? getBundledSkillPackPath(DFHIS_BUNDLED_SKILL_PACK)
      const bundledSkillDir = path.join(fallbackRoot, spec.skillName)
      if ((await findMissingFilesInSkillDir(spec, bundledSkillDir)).length === 0) {
        await copyCleanSkillDirectory(bundledSkillDir, targetSkillDir)
        await refreshPackManifestAfterSelfHeal(universalSkillsRoot, spec.skillName, targetSkillDir)
      }
    }
    if ((await findMissingFilesInSkillDir(spec, targetSkillDir)).length > 0) {
      return false
    }
    await reconcileLegacyGeminiMirror(spec, homeDirectory, targetSkillDir, scriptPath)
    return true
  })
}
