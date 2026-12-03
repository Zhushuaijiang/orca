export const DINGTALK_CONNECTION_STATUSES = [
  'disconnected',
  'connecting',
  'connected',
  'reconnecting',
  'auth_failed',
  'error'
] as const
export type DingTalkConnectionStatus = (typeof DINGTALK_CONNECTION_STATUSES)[number]

export const DINGTALK_STORAGE_PROTECTIONS = ['os_keyring', 'file_acl_only', 'none'] as const
export type DingTalkStorageProtection = (typeof DINGTALK_STORAGE_PROTECTIONS)[number]

export const DINGTALK_ACCESS_MODES = ['allowlist', 'any_member'] as const
export type DingTalkAccessMode = (typeof DINGTALK_ACCESS_MODES)[number]

export type DingTalkUnauthorizedAttempt = {
  staffId: string
  nick?: string
  groupId?: string
  groupTitle?: string
  at: number
}

export type DingTalkKnownGroup = {
  openConversationId: string
  title?: string
  updatedAt: number
}

export type BotDingTalkStateView = {
  configured: boolean
  appName?: string
  clientIdMasked?: string
  robotCode?: string
  ownerStaffId?: string
  accessMode?: DingTalkAccessMode
  allowedGroupIds?: string[]
  disconnected?: boolean
  status: DingTalkConnectionStatus
  storageProtection: DingTalkStorageProtection
  lastError?: string
  lastConnectedAt?: number
  recentUnauthorized: DingTalkUnauthorizedAttempt[]
  knownGroups: DingTalkKnownGroup[]
}

export type DingTalkTestErrorCode =
  | 'auth_failed'
  | 'network_error'
  | 'invalid_input'
  | 'stream_not_enabled'
  | 'credential_missing'

export type DingTalkTestResult =
  | { ok: true; appName?: string }
  | { ok: false; code: DingTalkTestErrorCode; message: string }

export const DINGTALK_MAX_FILE_BYTES = 20 * 1024 * 1024

export function maskDingTalkClientId(clientId: string): string {
  const trimmed = clientId.trim()
  if (trimmed.length <= 8) {
    return trimmed.length <= 2 ? '****' : `${trimmed.slice(0, 2)}****`
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`
}
