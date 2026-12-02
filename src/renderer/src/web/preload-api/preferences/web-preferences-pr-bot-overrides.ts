import {
  applyPRBotAuthorOverride,
  normalizePRBotAuthorOverrides
} from '../../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'
import { mergeSettings } from './web-preference-normalization'

export async function updateRuntimePRBotAuthorOverrideWithStore(
  args: { author: string; isBot: boolean },
  deps: {
    getStoredSettings: () => GlobalSettings
    writeStoredSettings: (next: GlobalSettings) => void
    settleRuntimeSettings: (partial: Partial<GlobalSettings>) => GlobalSettings
  }
): Promise<GlobalSettings> {
  if (requireActiveEnvironmentOrNull()) {
    // Why: don't report a successful mark the authoritative runtime failed to persist and will later overwrite.
    const result = await callRuntimeResult<{ settings: Partial<GlobalSettings> }>(
      'settings.updatePRBotAuthorOverride',
      args,
      15_000
    )
    return deps.settleRuntimeSettings({
      prBotAuthorOverrides: normalizePRBotAuthorOverrides(result.settings.prBotAuthorOverrides)
    })
  }
  const local = deps.getStoredSettings()
  const next = mergeSettings(local, {
    prBotAuthorOverrides: applyPRBotAuthorOverride(
      local.prBotAuthorOverrides,
      args.author,
      args.isBot
    )
  })
  deps.writeStoredSettings(next)
  return next
}
