// Local DingTalk Stream connector state per bot, read over RPC and kept fresh on botsChanged.
import { useEffect, useSyncExternalStore } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type {
  BotDingTalkStateView,
  DingTalkTestResult
} from '../../../shared/dingtalk/dingtalk-connector-types'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type {
  BotDingTalkApproveSenderParams,
  BotDingTalkSaveParams,
  BotDingTalkTestParams
} from '../../../shared/rpc-contract/bots-dingtalk-params'
import { botHostTarget, botRefKey, type BotRef } from './bot-hosts'
import { emitBotsChangedWindowEvent, onBotsChanged } from './bots-changed-window-event'

export type BotDingTalkResult<T> = { ok: true; value: T } | { ok: false; error: string }

export type BotDingTalkView =
  | { status: 'loading' }
  | { status: 'ready'; dingtalk: BotDingTalkStateView }
  | { status: 'failed'; error: string }

const LOADING: BotDingTalkView = { status: 'loading' }
const views = new Map<string, BotDingTalkView>()
const latestRequest = new Map<string, number>()
const listeners = new Set<() => void>()

function notify(): void {
  listeners.forEach((listener) => listener())
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

type BotDingTalkRpcMethod =
  | 'bots.dingtalk.state'
  | 'bots.dingtalk.test'
  | 'bots.dingtalk.save'
  | 'bots.dingtalk.connect'
  | 'bots.dingtalk.disconnect'
  | 'bots.dingtalk.remove'
  | 'bots.dingtalk.approveSender'

async function rpcCall<T>(
  hostId: ExecutionHostId,
  method: BotDingTalkRpcMethod,
  params?: unknown,
  timeoutMs = 20_000
): Promise<BotDingTalkResult<T>> {
  try {
    const value = await callRuntimeRpc<T, BotDingTalkRpcMethod>(
      botHostTarget(hostId),
      method,
      params,
      { timeoutMs }
    )
    return { ok: true, value }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

export function botDingTalkCalls(hostId: ExecutionHostId) {
  return {
    state: (args: { botId: string }) =>
      rpcCall<BotDingTalkStateView>(hostId, 'bots.dingtalk.state', args),
    test: (args: BotDingTalkTestParams) =>
      rpcCall<DingTalkTestResult>(hostId, 'bots.dingtalk.test', args, 25_000),
    save: (args: BotDingTalkSaveParams) =>
      rpcCall<BotDingTalkStateView>(hostId, 'bots.dingtalk.save', args, 25_000),
    connect: (args: { botId: string }) =>
      rpcCall<BotDingTalkStateView>(hostId, 'bots.dingtalk.connect', args),
    disconnect: (args: { botId: string }) =>
      rpcCall<BotDingTalkStateView>(hostId, 'bots.dingtalk.disconnect', args),
    remove: (args: { botId: string }) =>
      rpcCall<{ ok: true }>(hostId, 'bots.dingtalk.remove', args),
    approveSender: (args: BotDingTalkApproveSenderParams) =>
      rpcCall<BotDingTalkStateView>(hostId, 'bots.dingtalk.approveSender', args)
  }
}

export function readBotDingTalk(bot: BotRef): BotDingTalkView {
  return views.get(botRefKey(bot)) ?? LOADING
}

export function setBotDingTalkState(bot: BotRef, state: BotDingTalkStateView): void {
  const key = botRefKey(bot)
  latestRequest.set(key, (latestRequest.get(key) ?? 0) + 1)
  views.set(key, { status: 'ready', dingtalk: state })
  notify()
}

export function clearBotDingTalkState(bot: BotRef): void {
  const key = botRefKey(bot)
  latestRequest.set(key, (latestRequest.get(key) ?? 0) + 1)
  views.delete(key)
  notify()
}

export async function refreshBotDingTalk(
  bot: BotRef,
  background = false
): Promise<BotDingTalkView> {
  const key = botRefKey(bot)
  const request = (latestRequest.get(key) ?? 0) + 1
  latestRequest.set(key, request)
  const result = await botDingTalkCalls(bot.hostId).state({ botId: bot.id })
  const next: BotDingTalkView = result.ok
    ? { status: 'ready', dingtalk: result.value }
    : { status: 'failed', error: result.error }
  const keepReady = background && next.status === 'failed' && views.get(key)?.status === 'ready'
  if (latestRequest.get(key) === request && !keepReady) {
    views.set(key, next)
    notify()
  }
  return readBotDingTalk(bot)
}

export async function saveAndNotifyDingTalk(
  bot: BotRef,
  params: BotDingTalkSaveParams
): Promise<BotDingTalkResult<BotDingTalkStateView>> {
  const result = await botDingTalkCalls(bot.hostId).save(params)
  if (result.ok) {
    setBotDingTalkState(bot, result.value)
    emitBotsChangedWindowEvent(bot.hostId, { kinds: ['bot'] })
  }
  return result
}

export async function toggleDingTalkConnection(
  bot: BotRef,
  connect: boolean
): Promise<BotDingTalkResult<BotDingTalkStateView>> {
  const calls = botDingTalkCalls(bot.hostId)
  const result = connect
    ? await calls.connect({ botId: bot.id })
    : await calls.disconnect({ botId: bot.id })
  if (result.ok) {
    setBotDingTalkState(bot, result.value)
    emitBotsChangedWindowEvent(bot.hostId, { kinds: ['bot'] })
  }
  return result
}

export async function removeDingTalkConfig(bot: BotRef): Promise<BotDingTalkResult<{ ok: true }>> {
  const result = await botDingTalkCalls(bot.hostId).remove({ botId: bot.id })
  if (result.ok) {
    clearBotDingTalkState(bot)
    emitBotsChangedWindowEvent(bot.hostId, { kinds: ['bot'] })
  }
  return result
}

export async function approveDingTalkSender(
  bot: BotRef,
  params: BotDingTalkApproveSenderParams
): Promise<BotDingTalkResult<BotDingTalkStateView>> {
  const result = await botDingTalkCalls(bot.hostId).approveSender(params)
  if (result.ok) {
    setBotDingTalkState(bot, result.value)
    emitBotsChangedWindowEvent(bot.hostId, { kinds: ['bot'] })
  }
  return result
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBotDingTalk(bot: BotRef | null, enabled = true): BotDingTalkView {
  const id = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const view = useSyncExternalStore(
    subscribe,
    () => (id !== null && hostId !== null && enabled ? readBotDingTalk({ id, hostId }) : LOADING),
    () => LOADING
  )

  useEffect(() => {
    if (id === null || hostId === null || !enabled) {
      return
    }
    const ref = { id, hostId }
    void refreshBotDingTalk(ref, true)
    return onBotsChanged(
      () => {
        void refreshBotDingTalk(ref, true)
      },
      hostId,
      { botId: id, kinds: ['bot'] }
    )
  }, [id, hostId, enabled])

  return view
}
