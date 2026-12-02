import type { GlobalSettingsBase } from './settings/global-settings-base'
import type { AuxiliaryModelSettings } from './auxiliary-model-types'

export type AgentGlobalSettings = GlobalSettingsBase & {
  auxiliaryModels?: AuxiliaryModelSettings
}
