import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, chmod, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

const BACKUP_DIR_RELATIVE = path.join('.cache', 'his-mcp-backups')

export type ManagedMcpTargetClient = 'antigravity' | 'gemini' | 'codex'

export type ManagedMcpTargetResult = {
  client: ManagedMcpTargetClient
  target: string
  status: string
  changed: boolean
  backupPath?: string
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath, constants.F_OK)
    return true
  } catch {
    return false
  }
}

export async function isExistingDirectory(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isDirectory()
  } catch {
    return false
  }
}

export async function isExistingFile(targetPath: string): Promise<boolean> {
  try {
    return (await stat(targetPath)).isFile()
  } catch {
    return false
  }
}

export async function createAtomicConfigBackup(
  homeDirectory: string,
  filePath: string
): Promise<string> {
  const backupDir = path.join(homeDirectory, BACKUP_DIR_RELATIVE)
  await mkdir(backupDir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await chmod(backupDir, 0o700)
  }

  const relativePath = path.relative(homeDirectory, filePath)
  const label = relativePath.startsWith('..') ? path.basename(filePath) : relativePath
  const safeName =
    label
      .replaceAll('\\', '/')
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'config'
  const rawBytes = await readFile(filePath)
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')

  for (let attempt = 0; attempt < 32; attempt += 1) {
    const suffix = randomUUID().slice(0, 8)
    const backupPath = path.join(backupDir, `${stamp}_${process.pid}_${suffix}_${safeName}.bak`)
    try {
      await writeFile(backupPath, rawBytes, { flag: 'wx', mode: 0o600 })
      if (process.platform !== 'win32') {
        await chmod(backupPath, 0o600)
      }
      return backupPath
    } catch (error: unknown) {
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        error.code === 'EEXIST'
      ) {
        continue
      }
      throw error
    }
  }
  throw new Error(`Unable to allocate unique backup path in ${backupDir}`)
}

export async function writeConfigTextAtomically(filePath: string, content: string): Promise<void> {
  const parentDir = path.dirname(filePath)
  await mkdir(parentDir, { recursive: true })
  let existingMode: number | undefined
  if (process.platform !== 'win32') {
    const info = await stat(filePath).catch(() => null)
    existingMode = info ? info.mode & 0o777 : 0o644
  }
  const tempPath = `${filePath}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`
  try {
    await writeFile(tempPath, content, {
      encoding: 'utf8',
      flag: 'wx',
      ...(existingMode !== undefined ? { mode: existingMode } : {})
    })
    if (existingMode !== undefined) {
      await chmod(tempPath, existingMode)
    }
    await rename(tempPath, filePath)
  } finally {
    if (await pathExists(tempPath)) {
      await rm(tempPath, { force: true }).catch(() => undefined)
    }
  }
}
