import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareAutomaticRoutingMessage } from '../../../shared/automatic-routing-instructions'
import { HOST_TEST_SESSION as SESSION } from './host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './host/testing/structured-agent-session-queued-message-rig.test-fixture'

let rig: QueuedMessageTestRig | undefined

afterEach(async () => {
  await rig?.dispose()
  rig = undefined
})

describe('automatic routing in native message delivery', () => {
  it('delivers routing instructions while retaining the original user message and receipt', async () => {
    rig = await createQueuedMessageTestRig({
      hostDeps: {
        prepareUserMessage: (record, body) =>
          prepareAutomaticRoutingMessage(body, { automatic: { enabled: true } }, record.provider)
      }
    })
    await rig.send('Review this change.').result
    await vi.waitFor(() => expect(rig!.dispatch).toHaveBeenCalledOnce())
    const delivered = rig.dispatch.mock.calls[0]?.[0].body
    expect(delivered?.blocks).toHaveLength(2)
    expect(delivered?.blocks[1]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('--primary-agent codex')
    })
    const history = await rig.host.history({ sessionId: SESSION, direction: 'tail' })
    if (!history.ok) {
      throw new Error('Journal history unavailable')
    }
    expect(
      history.page.items.some(
        (item) =>
          item.body.kind === 'message' &&
          JSON.stringify(item.body.blocks) ===
            JSON.stringify([{ type: 'text', text: 'Review this change.' }])
      )
    ).toBe(true)
  })

  it('keeps supervised-worker messages outside automatic routing', async () => {
    rig = await createQueuedMessageTestRig({
      hostDeps: {
        prepareUserMessage: (record, body) =>
          prepareAutomaticRoutingMessage(
            body,
            { automatic: { enabled: true } },
            record.provider,
            true
          )
      }
    })
    await rig.send('Worker follow-up.').result
    await vi.waitFor(() => expect(rig!.dispatch).toHaveBeenCalledOnce())
    expect(rig.dispatch.mock.calls[0]?.[0].body.blocks).toEqual([
      { type: 'text', text: 'Worker follow-up.' }
    ])
  })
})
