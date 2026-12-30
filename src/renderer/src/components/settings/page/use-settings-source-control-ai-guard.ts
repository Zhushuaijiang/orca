import { useCallback, useLayoutEffect, useRef } from 'react'
import type { SourceControlAiSettingsPatch } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings-types'
import { useAppStore } from '../../../store/index'
import { translate } from '@/i18n/i18n'
import { registerSettingsLeaveGuard } from './settings-leave-guard'
import { readSourceControlAiSettings } from '../navigation/settings-navigation-foundations'
import type { SettingsStoreModel } from './use-settings-store-model'

const RESOLVED_WRITE_QUEUE = Promise.resolve()

export type SettingsSourceControlAiGuardModel = Pick<
  SettingsStoreModel,
  | 'closeSettingsPage'
  | 'confirm'
  | 'hasUnsavedBranchPromptChanges'
  | 'hasUnsavedChatPromptChanges'
  | 'hasUnsavedCommitPromptChanges'
  | 'setHasUnsavedBranchPromptChanges'
  | 'setHasUnsavedChatPromptChanges'
  | 'setHasUnsavedCommitPromptChanges'
  | 'setSourceControlAiPromptDiscardSignal'
  | 'settings'
  | 'updateSettingsOrThrow'
> &
  Partial<
    Pick<
      SettingsStoreModel,
      'hasUnsavedAuxiliaryModelChanges' | 'setHasUnsavedAuxiliaryModelChanges'
    >
  >

export function useSettingsSourceControlAiGuard(model: SettingsSourceControlAiGuardModel) {
  const {
    closeSettingsPage,
    confirm,
    hasUnsavedBranchPromptChanges,
    hasUnsavedChatPromptChanges,
    hasUnsavedAuxiliaryModelChanges,
    hasUnsavedCommitPromptChanges,
    setHasUnsavedBranchPromptChanges,
    setHasUnsavedChatPromptChanges,
    setHasUnsavedAuxiliaryModelChanges,
    setHasUnsavedCommitPromptChanges,
    setSourceControlAiPromptDiscardSignal,
    settings,
    updateSettingsOrThrow
  } = model
  const sourceControlAiWriteQueueRef = useRef<Promise<void>>(RESOLVED_WRITE_QUEUE)

  const hasUnsavedSourceControlAiPromptChanges =
    hasUnsavedCommitPromptChanges ||
    hasUnsavedBranchPromptChanges ||
    hasUnsavedChatPromptChanges ||
    hasUnsavedAuxiliaryModelChanges === true
  // The once-registered close guard reads current dirty state through a ref.
  const hasUnsavedSourceControlAiPromptChangesRef = useRef(hasUnsavedSourceControlAiPromptChanges)
  hasUnsavedSourceControlAiPromptChangesRef.current = hasUnsavedSourceControlAiPromptChanges

  const writeSourceControlAiSettingsOrThrow = useCallback(
    (patch: SourceControlAiSettingsPatch): Promise<void> => {
      const next = sourceControlAiWriteQueueRef.current
        .catch(() => undefined)
        .then(async () => {
          const latestSettings = useAppStore.getState().settings ?? settings
          if (!latestSettings) {
            return
          }

          const latestConfig = readSourceControlAiSettings(latestSettings)
          const resolvedPatch = typeof patch === 'function' ? patch(latestConfig) : patch
          await updateSettingsOrThrow({ sourceControlAi: { ...latestConfig, ...resolvedPatch } })
        })
      sourceControlAiWriteQueueRef.current = next
      return next
    },
    [settings, updateSettingsOrThrow]
  )

  const writeSourceControlAiSettings = useCallback(
    (patch: SourceControlAiSettingsPatch): Promise<void> =>
      writeSourceControlAiSettingsOrThrow(patch).catch((error: unknown) => {
        console.error('Failed to update settings:', error)
      }),
    [writeSourceControlAiSettingsOrThrow]
  )

  // Ask without clearing drafts because a later close guard may still veto.
  const promptDiscardSourceControlAiPromptChanges = useCallback(
    (signal?: AbortSignal): Promise<boolean> => {
      return confirm({
        signal,
        title: translate(
          'auto.components.settings.Settings.17bdee4ff1',
          'Discard unsaved AI settings?'
        ),
        description: translate(
          'auto.components.settings.Settings.43b68e10f0',
          'You have unsaved AI settings. Leaving will discard them.'
        ),
        confirmLabel: translate('auto.components.settings.Settings.65358016ea', 'Discard'),
        confirmVariant: 'destructive',
        // Runs on window close/quit and rail menu navigation while a menu or popover may stay open.
        aboveMenus: true
      })
    },
    [confirm]
  )

  const confirmDiscardSourceControlAiPromptChanges = useCallback(
    async (signal?: AbortSignal): Promise<boolean> => {
      if (!hasUnsavedSourceControlAiPromptChanges) {
        return true
      }
      const shouldDiscard = await promptDiscardSourceControlAiPromptChanges(signal)
      if (shouldDiscard) {
        setSourceControlAiPromptDiscardSignal((signal) => signal + 1)
        setHasUnsavedCommitPromptChanges(false)
        setHasUnsavedBranchPromptChanges(false)
        setHasUnsavedChatPromptChanges(false)
        setHasUnsavedAuxiliaryModelChanges?.(false)
      }
      return shouldDiscard
    },
    [
      promptDiscardSourceControlAiPromptChanges,
      hasUnsavedSourceControlAiPromptChanges,
      setSourceControlAiPromptDiscardSignal,
      setHasUnsavedCommitPromptChanges,
      setHasUnsavedBranchPromptChanges,
      setHasUnsavedChatPromptChanges,
      setHasUnsavedAuxiliaryModelChanges
    ]
  )

  // Lets rail navigation outside Settings ask the same discard question before leaving: one registration per
  // mount, always calling the latest committed check so drafts dirtied after mount are still asked about.
  const latestConfirmLeaveRef = useRef(confirmDiscardSourceControlAiPromptChanges)
  useLayoutEffect(() => {
    latestConfirmLeaveRef.current = confirmDiscardSourceControlAiPromptChanges
  })
  useLayoutEffect(
    () => registerSettingsLeaveGuard((signal) => latestConfirmLeaveRef.current(signal)),
    []
  )

  const closeSettingsPageWithPromptGuard = useCallback(async (): Promise<void> => {
    if (!(await confirmDiscardSourceControlAiPromptChanges())) {
      return
    }
    closeSettingsPage()
  }, [closeSettingsPage, confirmDiscardSourceControlAiPromptChanges])

  return {
    hasUnsavedSourceControlAiPromptChanges,
    hasUnsavedSourceControlAiPromptChangesRef,
    writeSourceControlAiSettings,
    writeSourceControlAiSettingsOrThrow,
    promptDiscardSourceControlAiPromptChanges,
    confirmDiscardSourceControlAiPromptChanges,
    closeSettingsPageWithPromptGuard
  }
}
