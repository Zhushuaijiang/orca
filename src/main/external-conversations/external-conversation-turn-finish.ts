import type { ConnectorTurnOrigin } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import type { ConnectorWorkLink } from '../../shared/connector-work-link-contract'
import type { EndedChatTurn } from './external-conversation-ended-turn'
import type { ConversationEvent } from './external-conversation-event-types'
import { promptRaisedBy } from './external-conversation-prompt-audience'
import type { ConversationReplyFill } from './external-conversation-reply-fill'
import type { SlackMirrorTurn } from './slack-mirror'
import {
  endAdoptedTurn,
  endMirroredTurn,
  endRepliedTurn,
  legacyTurnWords,
  readOnce,
  turnFailure,
  turnReply,
  type ChatTurnEnd
} from './external-conversation-turn-ends'
import { isConversationReport } from './external-conversation-turn-opener'

export type FinishChatTurnParams = {
  end: ChatTurnEnd
  link: ExternalConversationLink
  origin: ConnectorTurnOrigin
  heard: boolean
  adopted: boolean
  shared: boolean
  mirrored: SlackMirrorTurn | null | undefined
  live: () => boolean
  promptsAudience: () => boolean
  replyFill: () => ConversationReplyFill | null | undefined
  nextLinks: () => Promise<ConnectorWorkLink[]>
  checkWorkers: () => Promise<unknown>
  emit: (event: ConversationEvent) => void
}

/** Dispatches an ended chat turn (mirrored, adopted, shared-unheard, or full async read). */
export function dispatchChatTurnEnd(params: FinishChatTurnParams): void {
  const { end, mirrored, heard, adopted, shared } = params
  if (mirrored && !heard) {
    endMirroredTurn(end, mirrored)
    return
  }
  if (adopted && !heard) {
    end.leave.settle()
    endAdoptedTurn(end, params.promptsAudience)
    return
  }
  if (shared && !heard) {
    end.leave.settle()
    return
  }
  void end.news.readTurn().then((turn) => finishChatTurn(turn, params))
}

/** Resolves an ended turn's journal content and emits its final connector event if still live. */
export async function finishChatTurn(
  turn: EndedChatTurn,
  params: FinishChatTurnParams
): Promise<void> {
  const { end, link, origin, heard, shared, mirrored, live } = params
  const reply = turnReply(link, turn)
  const links = readOnce(params.nextLinks)
  const replied = await endRepliedTurn(end, turn, link, links, params.replyFill())
  if (replied === 'told') {
    return
  }
  const words = legacyTurnWords(turn, link, replied, reply)
  // Mail finishing what its conversation asked woke the chat, so the answer goes back there.
  const opener = turn.opener ?? turn.latestOpener
  const reported =
    origin === 'local' && !shared && Boolean(opener && isConversationReport(opener.body))
  if (!heard && !reported) {
    if (link.bot && promptRaisedBy(link, turn.opener ?? null) === 'orca') {
      endAdoptedTurn(end, params.promptsAudience, turn)
    }
    return end.leave.settle()
  }
  const [workLinks] = await Promise.all([links(), params.checkWorkers()])
  if (!live()) {
    return
  }
  ;(mirrored ? mirrored.release : params.emit)({
    ...end.ended,
    ...end.turnFor(turn),
    origin: reported ? 'delivery' : origin,
    ...(words ? { lastAssistantMessage: words } : {}),
    ...turnFailure(end, turn),
    ...(workLinks.length > 0 ? { links: workLinks } : {})
  })
  end.leave.settle(mirrored ? 'held' : 'end')
}
