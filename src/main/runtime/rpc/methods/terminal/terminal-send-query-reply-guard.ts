import { InvalidArgumentError } from '../../core'
import { isTerminalQueryReply } from '../../../../../shared/terminal/protocol/queries/terminal-query-reply'

export function assertValidTerminalQueryReply(
  params: {
    inputKind?: string
    text?: string
    enter?: unknown
    interrupt?: unknown
    agentPrompt?: unknown
    requireAgentStatus?: unknown
    client?: { type?: string; id?: string }
  },
  clientId: string | undefined,
  queryReplyClientId: string | undefined
): void {
  if (
    params.inputKind === 'query-reply' &&
    (!params.text ||
      !isTerminalQueryReply(params.text) ||
      params.enter === true ||
      params.interrupt === true ||
      params.agentPrompt === true ||
      params.requireAgentStatus !== undefined ||
      params.client?.type !== 'mobile' ||
      !queryReplyClientId ||
      (clientId !== undefined && params.client.id !== clientId))
  ) {
    throw new InvalidArgumentError('Invalid terminal query reply')
  }
}
