import './rpc/dispatch/testing/unused-default-rpc-methods.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from './orca-runtime'
import { OrcaRuntimeRpcServer } from './rpc/server/runtime-rpc'
import { readRuntimeMetadata } from './rpc/server/runtime-metadata'
import { openFramedSession, sleep } from './rpc/server/runtime-rpc-test-harness'
import { STATUS_METHODS } from './rpc/methods/host-management/status'

class TestRpcServer extends OrcaRuntimeRpcServer {
  getDispatcher() {
    return this.parts.dispatcher
  }
}

describe('OrcaRuntimeRpcServer auxiliary keepalives', () => {
  it.each(['orchestration.workerStart', 'auxiliary.generate', 'auxiliary.route', 'auxiliary.auto'])(
    'emits keepalives while %s blocks',
    async (method) => {
      const userDataPath = mkdtempSync(join(tmpdir(), 'orca-runtime-rpc-'))
      const runtime = new OrcaRuntimeService()
      const server = new TestRpcServer({
        runtime,
        userDataPath,
        keepaliveIntervalMs: 30,
        methods: STATUS_METHODS
      })
      const dispatch = server.getDispatcher()
      vi.spyOn(dispatch, 'dispatch').mockImplementation(async (request) => {
        // ast-grep-ignore: test-no-real-time-wait -- holds mock dispatch open across real keepaliveIntervalMs ticks
        await sleep(120)
        return {
          id: request.id,
          ok: true,
          result: { dispatch: { id: 'dispatch_1' } },
          _meta: { runtimeId: runtime.parts.host.getRuntimeId() }
        }
      })
      await server.start()

      try {
        const metadata = readRuntimeMetadata(userDataPath)
        const session = openFramedSession(metadata!.transports[0]!.endpoint, {
          id: 'req_worker_start',
          authToken: metadata!.authToken,
          method,
          params:
            method === 'orchestration.workerStart'
              ? { task: 'task_1', timeoutMs: 60_000 }
              : { worktree: 'path:/tmp/worktree-a', task: 'research', prompt: 'Read-only analysis' }
        })
        await session.done

        expect(
          session.frames.filter((frame) => frame._keepalive === true).length
        ).toBeGreaterThanOrEqual(2)
        expect(session.frames.filter((frame) => frame.ok !== undefined)).toHaveLength(1)
      } finally {
        await server.stop()
        rmSync(userDataPath, { recursive: true, force: true })
      }
    }
  )
})
