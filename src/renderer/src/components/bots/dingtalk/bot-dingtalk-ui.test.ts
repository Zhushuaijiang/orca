import { describe, expect, it } from 'vitest'
import type { Bot, BotDingTalk } from '../../../../../shared/bot-types'
import type { BotDingTalkStateView } from '../../../../../shared/dingtalk/dingtalk-connector-types'
import { botConnectorEntries } from '../connectors/bot-connector-entries'
import { connectorSummary } from '../../settings/bots/BotSettingsGroups'
import { dingTalkCardFace } from './bot-dingtalk-card-face'
import {
  formatDingTalkTestError,
  parseGroupIdsInput,
  requiresAnyMemberConfirmation
} from './bot-dingtalk-setup-policy'
import { parseDingTalkMemberQuery } from './use-dingtalk-who-can-ask'

const IDENTITY_T = (_key: string, fallback?: string, values?: Record<string, unknown>): string => {
  let out = fallback ?? _key
  if (values) {
    for (const [k, v] of Object.entries(values)) {
      out = out.split(`{{${k}}}`).join(String(v))
    }
  }
  return out
}

function makeBot(id: string, dingtalk: BotDingTalk | null = null): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fixture containing fields read by connector entries and summary.
  return {
    id,
    name: `Bot ${id}`,
    hostId: 'local',
    folder: `/tmp/${id}`,
    folderWorkspaceId: `ws-${id}`,
    agent: 'claude',
    members: [],
    dingtalk,
    slack: null,
    slackApps: [],
    linear: null,
    linearWorkspaces: [],
    github: null,
    google: null,
    paused: false,
    createdAt: 1,
    updatedAt: 1
  } as unknown as Bot
}

function makeState(overrides: Partial<BotDingTalkStateView> = {}): BotDingTalkStateView {
  return {
    configured: true,
    appName: '研发助手',
    clientIdMasked: 'ding****5678',
    accessMode: 'allowlist',
    status: 'connected',
    storageProtection: 'os_keyring',
    recentUnauthorized: [],
    knownGroups: [],
    ...overrides
  }
}

describe('dingTalkCardFace', () => {
  const config: BotDingTalk = {
    clientId: 'ding12345678',
    appName: '研发助手',
    accessMode: 'allowlist',
    connectedAt: 1
  }

  it('renders connected face with masked Client ID subtitle and flags unauthorized arrivals', () => {
    const clean = dingTalkCardFace(config, { status: 'ready', dingtalk: makeState() }, IDENTITY_T)
    expect(clean.status).toEqual({ label: 'Connected', tone: 'connected' })
    expect(clean.checking).toBe(false)
    expect(clean.next).toBeNull()
    expect(clean.needsOwner).toBe(false)
    expect(clean.storageWarning).toBe(false)
    expect(clean.description).toBe('研发助手 · Client ID: ding****5678 · Local Stream')

    const withVisitor = dingTalkCardFace(
      config,
      {
        status: 'ready',
        dingtalk: makeState({
          storageProtection: 'file_acl_only',
          recentUnauthorized: [{ staffId: 's-1', nick: '王五', at: 10 }]
        })
      },
      IDENTITY_T
    )
    expect(withVisitor.needsOwner).toBe(true)
    expect(withVisitor.storageWarning).toBe(true)
  })

  it('surfaces spinner for connecting/reconnecting, update fix for auth_failed, and connect fix for disconnected', () => {
    const reconnecting = dingTalkCardFace(
      config,
      { status: 'ready', dingtalk: makeState({ status: 'reconnecting' }) },
      IDENTITY_T
    )
    expect(reconnecting.checking).toBe(true)
    expect(reconnecting.status?.tone).toBe('warning')

    const authFailed = dingTalkCardFace(
      config,
      {
        status: 'ready',
        dingtalk: makeState({ status: 'auth_failed', lastError: 'Invalid clientSecret' })
      },
      IDENTITY_T
    )
    expect(authFailed.status?.tone).toBe('attention')
    expect(authFailed.next).toBe('update')
    expect(authFailed.needsOwner).toBe(true)
    expect(authFailed.description).toBe('Invalid clientSecret')

    const disconnected = dingTalkCardFace(
      config,
      { status: 'ready', dingtalk: makeState({ status: 'disconnected' }) },
      IDENTITY_T
    )
    expect(disconnected.status?.tone).toBe('neutral')
    expect(disconnected.next).toBe('connect')

    // P1-3: connection error triggers reconnect (bots.dingtalk.connect), while RPC load failure triggers retry (refresh).
    const connError = dingTalkCardFace(
      config,
      { status: 'ready', dingtalk: makeState({ status: 'error', lastError: 'Socket dropped' }) },
      IDENTITY_T
    )
    expect(connError.status?.tone).toBe('attention')
    expect(connError.next).toBe('reconnect')

    const loadFailed = dingTalkCardFace(
      config,
      { status: 'failed', error: 'IPC timeout' },
      IDENTITY_T
    )
    expect(loadFailed.status?.tone).toBe('neutral')
    expect(loadFailed.next).toBe('retry')
  })
})

describe('BotSettingsGroups connectorSummary', () => {
  it('never falls through to Slack copy for dingtalk when 0, 1, or multiple bots are bound', () => {
    const none = connectorSummary('dingtalk', [makeBot('b1', null)], false)
    expect(none).not.toContain('Slack')
    expect(none).toBe('No bots on DingTalk yet')

    const one = connectorSummary(
      'dingtalk',
      [
        makeBot('b1', {
          clientId: 'ding-1',
          appName: '东昉研发助手',
          accessMode: 'allowlist',
          connectedAt: 1
        })
      ],
      false
    )
    expect(one).toContain('东昉研发助手')
    expect(one).not.toContain('Slack')

    const two = connectorSummary(
      'dingtalk',
      [
        makeBot('b1', {
          clientId: 'ding-1',
          appName: 'A',
          accessMode: 'allowlist',
          connectedAt: 1
        }),
        makeBot('b2', { clientId: 'ding-2', appName: 'B', accessMode: 'allowlist', connectedAt: 2 })
      ],
      false
    )
    expect(two).toBe('2 bots')
  })
})

describe('botConnectorEntries dingtalk integration', () => {
  it('emits dingtalk entry and propagates needsOwner from live state', () => {
    const bot = makeBot('b-dt', {
      clientId: 'ding-client-1',
      appName: '钉钉助手',
      accessMode: 'allowlist',
      connectedAt: 1
    })
    const entries = botConnectorEntries(
      bot,
      {
        slack: { status: 'loading' },
        dingtalk: { status: 'ready', dingtalk: makeState({ status: 'auth_failed' }) },
        linear: { status: 'off' },
        github: { status: 'off' },
        google: { status: 'loading' },
        composio: { status: null, connections: null, error: null },
        tools: { status: 'loading' }
      },
      IDENTITY_T
    )
    const dtEntry = entries.find((entry) => entry.kind === 'dingtalk')
    expect(dtEntry).toBeDefined()
    expect(dtEntry?.needsOwner).toBe(true)
  })
})

describe('DingTalk setup policy & member parsing', () => {
  it('requires explicit confirmation only when enabling any_member mode', () => {
    expect(requiresAnyMemberConfirmation(undefined, 'allowlist')).toBe(false)
    expect(requiresAnyMemberConfirmation(undefined, 'any_member')).toBe(true)
    expect(requiresAnyMemberConfirmation('allowlist', 'any_member')).toBe(true)
    expect(requiresAnyMemberConfirmation('any_member', 'any_member')).toBe(false)
    expect(requiresAnyMemberConfirmation('any_member', 'allowlist')).toBe(false)
  })

  it('deduplicates group IDs and parses staffId + display name input', () => {
    expect(parseGroupIdsInput('cidA, cidB\ncidA，  cidC ')).toEqual(['cidA', 'cidB', 'cidC'])
    expect(parseDingTalkMemberQuery('012345 张三')).toEqual({
      id: '012345',
      name: '张三',
      handle: '012345'
    })
    expect(parseDingTalkMemberQuery('staff_99')).toEqual({
      id: 'staff_99',
      name: 'staff_99',
      handle: 'staff_99'
    })
    expect(parseDingTalkMemberQuery('   ')).toBeNull()
    expect(formatDingTalkTestError('stream_not_enabled', '', IDENTITY_T)).toContain('Stream mode')
  })
})
