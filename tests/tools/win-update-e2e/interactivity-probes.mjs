// Require typed commands to write filesystem sentinels, proving shell execution without WebGL buffer access.

import { existsSync, statSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { sendCtrlC, runShellCommand } from './app-driver.mjs'

const POLL_MS = 500
const TRANSIENT_READ_CODES = new Set(['ENOENT', 'EBUSY', 'EPERM', 'EACCES'])

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitForFile(filePath, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      return true
    }
    await delay(POLL_MS)
  }
  return existsSync(filePath)
}

async function waitForFileContaining(filePath, token, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      // Retry while Windows holds an exclusive write handle or flushes Set-Content.
      if (readFileSync(filePath, 'utf8').includes(token)) {
        return true
      }
    } catch (error) {
      if (!TRANSIENT_READ_CODES.has(error?.code)) {
        throw error
      }
    }
    await delay(POLL_MS)
  }
  try {
    return readFileSync(filePath, 'utf8').includes(token)
  } catch (error) {
    if (TRANSIENT_READ_CODES.has(error?.code)) {
      return false
    }
    throw error
  }
}

async function waitForHeartbeatStopped(heartbeatFile, quietMs = 2000, timeoutMs = 12_000) {
  const deadline = Date.now() + timeoutMs
  let lastMtime = fileMtimeMs(heartbeatFile)
  let stableSince = Date.now()
  while (Date.now() < deadline) {
    await delay(POLL_MS)
    const current = fileMtimeMs(heartbeatFile)
    if (current !== lastMtime) {
      lastMtime = current
      stableSince = Date.now()
    } else if (Date.now() - stableSince >= quietMs) {
      return true
    }
  }
  return fileMtimeMs(heartbeatFile) === lastMtime && Date.now() - stableSince >= quietMs
}

// Type a unique-token file command and require matching contents to prove input execution.
export async function probeEcho(page, runDir, label = 'echo') {
  const token = `${label.toUpperCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const file = path.join(runDir, `${label}-${token}.txt`)
  await runShellCommand(page, `Set-Content -LiteralPath '${file}' -Value '${token}'`)
  return waitForFileContaining(file, token, 15_000)
}

/** Latest mtime (ms) of a file, or 0 if absent. */
export function fileMtimeMs(filePath) {
  try {
    return statSync(filePath).mtimeMs
  } catch {
    return 0
  }
}

// Sample heartbeat mtime twice Poll apart; require advancement for live streaming.
export async function probeHeartbeatAdvancing(heartbeatFile) {
  // PowerShell can take seconds to start on a busy runner.
  await waitForFile(heartbeatFile, 15_000)
  const first = fileMtimeMs(heartbeatFile)
  await delay(1500)
  const second = fileMtimeMs(heartbeatFile)
  return second > first && second > 0
}

// Require Ctrl+C to stop heartbeat AND restore an executing prompt; silence alone could mean a hang.
export async function probeCtrlCInterruptsMarker(page, runDir, heartbeatFile) {
  await sendCtrlC(page)
  const heartbeatStopped = await waitForHeartbeatStopped(heartbeatFile)
  const promptReturned = await probeEcho(page, runDir, 'post-interrupt')
  if (!heartbeatStopped || !promptReturned) {
    console.log(
      `[win-update-e2e] ctrl-c probe: heartbeatStopped=${heartbeatStopped} promptReturned=${promptReturned}`
    )
  }
  return heartbeatStopped && promptReturned
}

// For cold restore, start/interrupt a fresh loop and require a follow-up prompt sentinel.
export async function probeCtrlCOnFreshLoop(page, runDir) {
  const heartbeatFile = path.join(runDir, `fresh-loop-${Date.now()}.txt`)
  if (existsSync(heartbeatFile)) {
    rmSync(heartbeatFile)
  }
  await runShellCommand(
    page,
    `while($true){ [System.IO.File]::WriteAllText('${heartbeatFile}',(Get-Date).ToString('o')); Start-Sleep -Milliseconds 500 }`
  )
  // Let the loop spin up and prove it is actually running before interrupting.
  const running = await probeHeartbeatAdvancing(heartbeatFile)
  if (!running) {
    return false
  }
  return probeCtrlCInterruptsMarker(page, runDir, heartbeatFile)
}
