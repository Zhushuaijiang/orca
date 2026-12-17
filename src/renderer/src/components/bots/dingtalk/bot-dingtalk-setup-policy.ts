import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type {
  DingTalkAccessMode,
  DingTalkTestErrorCode
} from '../../../../../shared/dingtalk/dingtalk-connector-types'

/**
 * Any transition into or fresh save of `any_member` requires an explicit high-risk double confirmation
 * because any organization member could trigger local tools/commands on this computer.
 */
export function requiresAnyMemberConfirmation(
  previousMode: DingTalkAccessMode | undefined,
  nextMode: DingTalkAccessMode
): boolean {
  return nextMode === 'any_member' && previousMode !== 'any_member'
}

export function parseGroupIdsInput(raw: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const token of raw.split(/[\n,，\s]+/)) {
    const trimmed = token.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

export function formatDingTalkTestError(
  code: DingTalkTestErrorCode,
  fallbackMessage: string,
  t: Translate = translate
): string {
  switch (code) {
    case 'auth_failed':
      return t(
        'bots.dingtalk.test.errorAuthFailed',
        'Authentication failed. Verify that Client ID (AppKey) and Client Secret (AppSecret) match your DingTalk enterprise internal app.'
      )
    case 'stream_not_enabled':
      return t(
        'bots.dingtalk.test.errorStreamNotEnabled',
        'Stream mode is not enabled on this DingTalk robot. Enable Stream mode under Robot settings in the DingTalk Open Platform.'
      )
    case 'network_error':
      return t(
        'bots.dingtalk.test.errorNetwork',
        'Could not reach DingTalk OpenAPI. Check your network or proxy settings and try again.'
      )
    case 'credential_missing':
      return t(
        'bots.dingtalk.test.errorCredentialMissing',
        'No saved Client Secret found for this bot. Enter the Client Secret to test.'
      )
    case 'invalid_input':
      return fallbackMessage || t('bots.dingtalk.test.errorInvalidInput', 'Invalid credentials.')
  }
}
