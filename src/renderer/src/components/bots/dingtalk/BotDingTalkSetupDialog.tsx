import React, { useState } from 'react'
import { CheckCircle2, Loader2, TriangleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { DingTalkIcon } from '@/components/icons/DingTalkIcon'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { useTranslate } from '@/i18n/use-translate'
import { botDingTalkCalls, saveAndNotifyDingTalk } from '@/lib/bot-dingtalk-state'
import type { Bot } from '../../../../../shared/bot-types'
import type { DingTalkAccessMode } from '../../../../../shared/dingtalk/dingtalk-connector-types'
import { BotAppBrandLogo } from '../apps/BotAppBrandLogo'
import {
  formatDingTalkTestError,
  parseGroupIdsInput,
  requiresAnyMemberConfirmation
} from './bot-dingtalk-setup-policy'
import { BotDingTalkSetupFields } from './BotDingTalkSetupFields'

type TestFeedback = { kind: 'ok'; message: string } | { kind: 'error'; message: string } | null

export function BotDingTalkSetupDialog({
  bot,
  open,
  onOpenChange,
  onSaved
}: {
  bot: Bot
  open: boolean
  onOpenChange: (open: boolean) => void
  onSaved?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const confirm = useConfirmationDialog()
  const existing = bot.dingtalk ?? null
  const editing = existing !== null

  const [guideOpen, setGuideOpen] = useState(!editing)
  const [appName, setAppName] = useState(existing?.appName ?? bot.name)
  const [clientId, setClientId] = useState(existing?.clientId ?? '')
  const [clientSecret, setClientSecret] = useState('')
  const [showSecret, setShowSecret] = useState(false)
  const [accessMode, setAccessMode] = useState<DingTalkAccessMode>(
    existing?.accessMode ?? 'allowlist'
  )
  const [anyMemberConfirmed, setAnyMemberConfirmed] = useState(
    existing?.accessMode === 'any_member'
  )
  const [ownerStaffId, setOwnerStaffId] = useState(existing?.ownerStaffId ?? '')
  const [groupIdsText, setGroupIdsText] = useState((existing?.allowedGroupIds ?? []).join('\n'))
  const [testing, setTesting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testFeedback, setTestFeedback] = useState<TestFeedback>(null)
  const [saveError, setSaveError] = useState<string | null>(null)

  const confirmAnyMemberRisk = async (): Promise<boolean> =>
    confirm({
      title: t(
        'bots.dingtalk.setup.anyMemberConfirmTitle',
        'Allow anyone in your DingTalk organization?'
      ),
      description: t(
        'bots.dingtalk.setup.anyMemberConfirmDescription',
        'Any colleague in your DingTalk organization will be able to ask {{name}} to run tools, read files, and execute commands on this computer. Keep "Authorized members only" unless you explicitly trust the entire organization.',
        { name: bot.name }
      ),
      confirmLabel: t(
        'bots.dingtalk.setup.anyMemberConfirmAction',
        'Enable for entire organization'
      ),
      confirmVariant: 'destructive'
    })

  const selectAccessMode = async (next: DingTalkAccessMode): Promise<void> => {
    if (next === accessMode) {
      return
    }
    if (requiresAnyMemberConfirmation(accessMode, next) && !anyMemberConfirmed) {
      const ok = await confirmAnyMemberRisk()
      if (!ok) {
        return
      }
      setAnyMemberConfirmed(true)
    }
    setAccessMode(next)
  }

  const trimmedClientId = clientId.trim()
  const trimmedSecret = clientSecret.trim()
  const canUseSavedSecret =
    existing !== null && trimmedClientId === existing.clientId && trimmedSecret === ''
  const canTest = trimmedClientId.length > 0 && (trimmedSecret.length > 0 || canUseSavedSecret)
  const canSave = appName.trim().length > 0 && canTest

  const runTest = async (): Promise<void> => {
    if (!canTest || testing) {
      return
    }
    setTesting(true)
    setTestFeedback(null)
    const result = await botDingTalkCalls(bot.hostId).test({
      botId: bot.id,
      clientId: trimmedClientId,
      ...(trimmedSecret ? { clientSecret: trimmedSecret } : {}),
      ...(canUseSavedSecret ? { useSavedSecret: true } : {})
    })
    setTesting(false)
    if (!result.ok) {
      setTestFeedback({ kind: 'error', message: result.error })
      return
    }
    if (result.value.ok) {
      setTestFeedback({
        kind: 'ok',
        message: t(
          'bots.dingtalk.test.success',
          'Connection verified: DingTalk Stream gateway and access token succeeded.'
        )
      })
      return
    }
    setTestFeedback({
      kind: 'error',
      message: formatDingTalkTestError(result.value.code, result.value.message, t)
    })
  }

  const runSave = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault()
    if (!canSave || saving) {
      return
    }
    if (requiresAnyMemberConfirmation(existing?.accessMode, accessMode) && !anyMemberConfirmed) {
      const ok = await confirmAnyMemberRisk()
      if (!ok) {
        return
      }
      setAnyMemberConfirmed(true)
    }
    setSaving(true)
    setSaveError(null)
    const allowedGroupIds = parseGroupIdsInput(groupIdsText)
    const result = await saveAndNotifyDingTalk(bot, {
      botId: bot.id,
      appName: appName.trim(),
      clientId: trimmedClientId,
      ...(trimmedSecret ? { clientSecret: trimmedSecret } : {}),
      ownerStaffId: ownerStaffId.trim() || null,
      accessMode,
      allowedGroupIds,
      disconnected: false
    })
    setSaving(false)
    if (!result.ok) {
      setSaveError(result.error)
      return
    }
    toast.success(
      t('bots.dingtalk.setup.savedToast', 'DingTalk Stream connector saved and connecting.')
    )
    onSaved?.()
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <BotAppBrandLogo app={{ id: 'dingtalk', Icon: DingTalkIcon }} size="md" />
            <div className="min-w-0">
              <DialogTitle>
                {editing
                  ? t('bots.dingtalk.setup.editTitle', 'Edit DingTalk connection')
                  : t('bots.dingtalk.setup.title', 'Connect DingTalk (Stream Mode)')}
              </DialogTitle>
              <DialogDescription>
                {t(
                  'bots.dingtalk.setup.subtitle',
                  'Connects directly from this computer to DingTalk Stream. No Orca Cloud sign-in or public callback URL required.'
                )}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={(event) => void runSave(event)} className="space-y-4">
          <BotDingTalkSetupFields
            botName={bot.name}
            editing={editing}
            guideOpen={guideOpen}
            onGuideOpenChange={setGuideOpen}
            appName={appName}
            onAppNameChange={setAppName}
            clientId={clientId}
            onClientIdChange={(value) => {
              setClientId(value)
              setTestFeedback(null)
            }}
            clientSecret={clientSecret}
            onClientSecretChange={(value) => {
              setClientSecret(value)
              setTestFeedback(null)
            }}
            showSecret={showSecret}
            onToggleShowSecret={() => setShowSecret((value) => !value)}
            canUseSavedSecret={canUseSavedSecret}
            accessMode={accessMode}
            onSelectAccessMode={(mode) => void selectAccessMode(mode)}
            ownerStaffId={ownerStaffId}
            onOwnerStaffIdChange={setOwnerStaffId}
            groupIdsText={groupIdsText}
            onGroupIdsTextChange={setGroupIdsText}
          />

          {testFeedback ? (
            <div
              role="status"
              className={
                testFeedback.kind === 'ok'
                  ? 'flex items-start gap-2 rounded-md border border-status-success/40 bg-status-success/10 px-3 py-2 text-xs text-foreground'
                  : 'flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground'
              }
            >
              {testFeedback.kind === 'ok' ? (
                <CheckCircle2
                  className="mt-0.5 size-3.5 shrink-0 text-status-success"
                  aria-hidden
                />
              ) : (
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
              )}
              <span>{testFeedback.message}</span>
            </div>
          ) : null}

          {saveError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-foreground"
            >
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
              <span>{saveError}</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canTest || testing || saving}
              onClick={() => void runTest()}
            >
              {testing ? <Loader2 className="animate-spin" /> : null}
              {t('bots.dingtalk.setup.testButton', 'Test connection')}
            </Button>
            <Button type="submit" size="sm" disabled={!canSave || saving}>
              {saving ? <Loader2 className="animate-spin" /> : null}
              {t('bots.dingtalk.setup.saveButton', 'Save & connect')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
