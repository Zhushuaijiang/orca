import { runProcess } from '@orca/process-host'
import path from 'node:path'
import { getAppEnvironment } from '../../shared/app-environment'
import { readDfHisEnvironmentConfig } from '../dfhis-environment/config'

const DIRECT_ARCHIVE_SCRIPT_RELATIVE_PATH = path.join(
  'dfhis',
  'yunxiao-requirement-archiver',
  'scripts',
  'run_direct_archive.py'
)

export type DirectArchivePayload = {
  ok?: boolean
  work_item_id?: string
  message?: string
  error?: string
}

function getDirectArchiveScriptPath(): string {
  return getAppEnvironment().isPackaged()
    ? path.join(process.resourcesPath, DIRECT_ARCHIVE_SCRIPT_RELATIVE_PATH)
    : path.join(process.cwd(), 'resources', DIRECT_ARCHIVE_SCRIPT_RELATIVE_PATH)
}

function pythonCommandCandidates(): readonly { command: string; args: readonly string[] }[] {
  return process.platform === 'win32'
    ? [
        { command: 'py', args: ['-3'] },
        { command: 'python', args: [] }
      ]
    : [
        { command: 'python3', args: [] },
        { command: 'python', args: [] }
      ]
}

function parseDirectArchivePayload(stdout: string): DirectArchivePayload {
  const parsed: unknown = JSON.parse(stdout)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {}
  }
  const payload: DirectArchivePayload = {}
  if ('ok' in parsed && typeof parsed.ok === 'boolean') {
    payload.ok = parsed.ok
  }
  if ('work_item_id' in parsed && typeof parsed.work_item_id === 'string') {
    payload.work_item_id = parsed.work_item_id
  }
  if ('message' in parsed && typeof parsed.message === 'string') {
    payload.message = parsed.message
  }
  if ('error' in parsed && typeof parsed.error === 'string') {
    payload.error = parsed.error
  }
  return payload
}

async function runPythonJson(
  candidate: { command: string; args: readonly string[] },
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<DirectArchivePayload> {
  const result = await runProcess({
    program: candidate.command,
    args: [...candidate.args, ...args],
    env,
    timeoutMs
  })
  if (result.timedOut) {
    throw new Error(result.stderr.trim() || result.stdout.trim() || 'Python archive timed out')
  }
  if (result.code !== 0) {
    throw new Error(
      result.stderr.trim() || result.stdout.trim() || `Python exited with ${result.code}`
    )
  }
  return parseDirectArchivePayload(result.stdout)
}

export async function runDirectYunxiaoArchive(target: string): Promise<DirectArchivePayload> {
  const config = await readDfHisEnvironmentConfig()
  const scriptPath = getDirectArchiveScriptPath()
  const env = {
    ...process.env,
    YUNXIAO_ACCESS_TOKEN: process.env.YUNXIAO_ACCESS_TOKEN || config.yunxiaoAccessToken,
    YUNXIAO_MCP_URL: process.env.YUNXIAO_MCP_URL || config.yunxiaoMcpUrl,
    YUNXIAO_ARCHIVE_WORKSPACE: process.env.YUNXIAO_ARCHIVE_WORKSPACE || config.archiveWorkspacePath
  }
  const args = [scriptPath, target, '--json']
  let lastError: Error | null = null
  for (const candidate of pythonCommandCandidates()) {
    try {
      return await runPythonJson(candidate, args, env, 1_800_000)
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
    }
  }
  throw lastError ?? new Error('No Python 3 command is available.')
}
