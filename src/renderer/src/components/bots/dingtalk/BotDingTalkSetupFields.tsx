import React, { useId } from 'react'
import { ChevronDown, ChevronRight, Eye, EyeOff, ShieldAlert } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import type { DingTalkAccessMode } from '../../../../../shared/dingtalk/dingtalk-connector-types'

export type BotDingTalkSetupFieldsProps = {
  botName: string
  editing: boolean
  guideOpen: boolean
  onGuideOpenChange: (open: boolean) => void
  appName: string
  onAppNameChange: (value: string) => void
  clientId: string
  onClientIdChange: (value: string) => void
  clientSecret: string
  onClientSecretChange: (value: string) => void
  showSecret: boolean
  onToggleShowSecret: () => void
  canUseSavedSecret: boolean
  accessMode: DingTalkAccessMode
  onSelectAccessMode: (mode: DingTalkAccessMode) => void
  ownerStaffId: string
  onOwnerStaffIdChange: (value: string) => void
  groupIdsText: string
  onGroupIdsTextChange: (value: string) => void
}

export function BotDingTalkSetupFields(props: BotDingTalkSetupFieldsProps): React.JSX.Element {
  const t = useTranslate()
  const appNameId = useId()
  const clientIdInputId = useId()
  const clientSecretId = useId()
  const ownerStaffInputId = useId()
  const groupAllowlistId = useId()

  return (
    <>
      <Collapsible open={props.guideOpen} onOpenChange={props.onGuideOpenChange}>
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2">
          <CollapsibleTrigger variant="row">
            <span className="text-xs font-medium text-foreground">
              {t('bots.dingtalk.setup.guideTitle', '3-step DingTalk Open Platform setup')}
            </span>
            {props.guideOpen ? (
              <ChevronDown className="size-3.5 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-3.5 text-muted-foreground" />
            )}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ol className="mt-2 list-decimal space-y-1 pl-4 text-xs leading-5 text-muted-foreground">
              <li>
                {t(
                  'bots.dingtalk.setup.guideStep1',
                  'Open DingTalk Open Platform → Enterprise Internal App → Create App & add Robot capability.'
                )}
              </li>
              <li>
                {t(
                  'bots.dingtalk.setup.guideStep2',
                  'In Robot settings, choose Stream Mode for message receiving and publish the app version.'
                )}
              </li>
              <li>
                {t(
                  'bots.dingtalk.setup.guideStep3',
                  'Copy Client ID (AppKey) and Client Secret (AppSecret) from Credentials & Basic Info below.'
                )}
              </li>
            </ol>
          </CollapsibleContent>
        </div>
      </Collapsible>

      <div className="grid gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={appNameId}>
            {t('bots.dingtalk.setup.appNameLabel', 'App / Robot name')}
          </Label>
          <Input
            id={appNameId}
            value={props.appName}
            onChange={(event) => props.onAppNameChange(event.target.value)}
            placeholder={props.botName}
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={clientIdInputId}>
            {t('bots.dingtalk.setup.clientIdLabel', 'Client ID (AppKey)')}
          </Label>
          <Input
            id={clientIdInputId}
            variant="code"
            value={props.clientId}
            onChange={(event) => props.onClientIdChange(event.target.value)}
            placeholder={t('bots.dingtalk.setup.clientIdPlaceholder', 'dingxxxxxxxxxxxxxxxx')}
            autoComplete="off"
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={clientSecretId}>
            {t('bots.dingtalk.setup.clientSecretLabel', 'Client Secret (AppSecret)')}
          </Label>
          <div className="relative">
            <Input
              id={clientSecretId}
              type={props.showSecret ? 'text' : 'password'}
              variant="code"
              adornment="trailing"
              value={props.clientSecret}
              onChange={(event) => props.onClientSecretChange(event.target.value)}
              placeholder={
                props.editing
                  ? t(
                      'bots.dingtalk.setup.keepSavedSecretPlaceholder',
                      'Leave blank to keep saved Client Secret'
                    )
                  : t('bots.dingtalk.setup.clientSecretPlaceholder', 'Paste Client Secret')
              }
              autoComplete="new-password"
              required={!props.canUseSavedSecret}
            />
            <button
              type="button"
              aria-label={
                props.showSecret
                  ? t('bots.dingtalk.setup.hideSecret', 'Hide Client Secret')
                  : t('bots.dingtalk.setup.showSecret', 'Show Client Secret')
              }
              onClick={props.onToggleShowSecret}
              className="absolute top-1/2 right-2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              {props.showSecret ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label>{t('bots.dingtalk.setup.accessPolicyLabel', 'Access policy')}</Label>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => props.onSelectAccessMode('allowlist')}
              aria-pressed={props.accessMode === 'allowlist'}
              className={
                props.accessMode === 'allowlist'
                  ? 'rounded-md border border-primary bg-primary/5 px-3 py-2 text-left text-xs'
                  : 'rounded-md border border-border px-3 py-2 text-left text-xs hover:bg-accent/40'
              }
            >
              <div className="font-medium text-foreground">
                {t('bots.dingtalk.setup.policyAllowlistTitle', 'Authorized members only')}
              </div>
              <div className="mt-0.5 text-muted-foreground">
                {t(
                  'bots.dingtalk.setup.policyAllowlistDesc',
                  'Recommended. Strangers are silently ignored.'
                )}
              </div>
            </button>
            <button
              type="button"
              onClick={() => props.onSelectAccessMode('any_member')}
              aria-pressed={props.accessMode === 'any_member'}
              className={
                props.accessMode === 'any_member'
                  ? 'rounded-md border border-destructive/60 bg-destructive/5 px-3 py-2 text-left text-xs'
                  : 'rounded-md border border-border px-3 py-2 text-left text-xs hover:bg-accent/40'
              }
            >
              <div className="flex items-center gap-1 font-medium text-foreground">
                <ShieldAlert className="size-3.5 text-destructive" aria-hidden />
                {t('bots.dingtalk.setup.policyAnyMemberTitle', 'Anyone in organization')}
              </div>
              <div className="mt-0.5 text-muted-foreground">
                {t(
                  'bots.dingtalk.setup.policyAnyMemberDesc',
                  'High risk: any org colleague can invoke local tools.'
                )}
              </div>
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={ownerStaffInputId}>
            {t('bots.dingtalk.setup.ownerStaffIdLabel', 'Owner staffId (optional)')}
          </Label>
          <Input
            id={ownerStaffInputId}
            variant="code"
            value={props.ownerStaffId}
            onChange={(event) => props.onOwnerStaffIdChange(event.target.value)}
            placeholder={t('bots.dingtalk.setup.ownerStaffIdPlaceholder', 'e.g. 0123456789')}
          />
          <p className="text-xs text-muted-foreground">
            {t(
              'bots.dingtalk.setup.ownerStaffIdHint',
              'Not sure? Leave blank, message the bot once in DingTalk after connecting, and click "Set as owner" on the card.'
            )}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={groupAllowlistId}>
            {t(
              'bots.dingtalk.setup.groupAllowlistLabel',
              'Allowed group IDs (optional, one per line)'
            )}
          </Label>
          <textarea
            id={groupAllowlistId}
            rows={2}
            value={props.groupIdsText}
            onChange={(event) => props.onGroupIdsTextChange(event.target.value)}
            placeholder={t(
              'bots.dingtalk.setup.groupAllowlistPlaceholder',
              'Leave empty to respond in any group where @mentioned'
            )}
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 font-mono text-xs text-foreground placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          />
        </div>
      </div>
    </>
  )
}
