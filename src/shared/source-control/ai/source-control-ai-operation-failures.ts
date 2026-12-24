import { listCommitMessageAgentCapabilities } from './generation/commit-message-agent-spec'
import {
  textGenerationFailure,
  type TextGenerationFailureCode,
  type TextGenerationFailureFields
} from '../../text-generation/text-generation-failure-copy'
import type { AiTextOperation } from './settings/source-control-ai-settings-types'

const COMMAND_TEMPLATE_EMPTY = {
  commitMessage: 'commandTemplateEmptyCommitMessage',
  pullRequest: 'commandTemplateEmptyPullRequest',
  branchName: 'commandTemplateEmptyBranchName',
  conversationName: 'commandTemplateEmptyChatName',
  dictationCleanup: 'commandTemplateEmptyDictationCleanup'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

const AGENT_CANNOT_GENERATE = {
  commitMessage: 'agentCannotGenerateCommitMessage',
  pullRequest: 'agentCannotGeneratePullRequest',
  branchName: 'agentCannotGenerateBranchName',
  conversationName: 'agentCannotGenerateChatName',
  dictationCleanup: 'agentCannotGenerateDictationCleanup'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

// Each failure names the settings page where the action's agent is chosen.
const AGENT_UNSUPPORTED = {
  commitMessage: 'sourceControlAgentUnsupported',
  pullRequest: 'sourceControlAgentUnsupported',
  branchName: 'sourceControlAgentUnsupported',
  conversationName: 'chatNameAgentUnsupported',
  dictationCleanup: 'dictationCleanupAgentUnsupported'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

const CUSTOM_COMMAND_EMPTY = {
  commitMessage: 'sourceControlCustomCommandEmpty',
  pullRequest: 'sourceControlCustomCommandEmpty',
  branchName: 'sourceControlCustomCommandEmpty',
  conversationName: 'chatNameCustomCommandEmpty',
  // The custom command is set under Source Control AI for every action that isn't a chat name.
  dictationCleanup: 'sourceControlCustomCommandEmpty'
} as const satisfies Record<AiTextOperation, TextGenerationFailureCode>

function supportedAgentLabels(operation: AiTextOperation): string {
  return listCommitMessageAgentCapabilities(operation)
    .map((capability) => capability.label)
    .join(', ')
}

export type SourceControlAiOperationFailure = { ok: false } & TextGenerationFailureFields

function resolveFailure(failure: TextGenerationFailureFields): SourceControlAiOperationFailure {
  return { ok: false, ...failure }
}

export function commandTemplateEmptyFailure(
  operation: AiTextOperation
): SourceControlAiOperationFailure {
  return resolveFailure(textGenerationFailure(COMMAND_TEMPLATE_EMPTY[operation]))
}

export function unsupportedSourceControlAiAgentFailure(
  operation: AiTextOperation
): SourceControlAiOperationFailure {
  return resolveFailure(
    textGenerationFailure(AGENT_UNSUPPORTED[operation], {
      agents: supportedAgentLabels(operation)
    })
  )
}

export function customCommandEmptyFailure(
  operation: AiTextOperation
): SourceControlAiOperationFailure {
  return resolveFailure(textGenerationFailure(CUSTOM_COMMAND_EMPTY[operation]))
}

export function agentCannotGenerateFailure(
  operation: AiTextOperation,
  agent: string
): SourceControlAiOperationFailure {
  return resolveFailure(
    textGenerationFailure(AGENT_CANNOT_GENERATE[operation], {
      agent,
      agents: supportedAgentLabels(operation)
    })
  )
}

export function noModelForAgentFailure(label: string): SourceControlAiOperationFailure {
  return resolveFailure(textGenerationFailure('noModelForAgent', { label }))
}
