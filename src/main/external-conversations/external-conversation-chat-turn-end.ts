// Turn-end settlement dispatch for ChatTurns once a turn-ended chat news item arrives.
import { slackMirrorMayPost } from '#shared/connectors/slack-mirror-state'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { liveLinkAgent, type ChatNews } from './external-conversation-chat'
import type { ChatTurnsDeps } from './external-conversation-chat-turns-deps'
import type { LinkedConversation } from './external-conversation-links'
import { settleReadTurnEnd } from './external-conversation-origin-turn-end'
import type { PromptTurns } from './external-conversation-prompt-turns'
import { turnLeave } from './external-conversation-thread-leaves'
import type { ToldWorkLinks } from './external-conversation-told-work-links'
import type { TurnDates } from './external-conversation-turn-dates'
import {
  endAdoptedTurn,
  endMirroredTurn,
  readOnce,
  type ChatTurnEnd,
  type SlackMirrorTurn
} from './external-conversation-turn-ends'
import { chatTurnFor, type TurnEndSettler } from './external-conversation-turn-state'
import type { ConversationPane } from './external-conversation-types'
import type { ConversationWorkers } from './external-conversation-workers'
import { emitEndedTurn } from './local-turn-reply-queue'

export function dispatchChatTurnEnd(input: {
  deps: ChatTurnsDeps
  news: Extract<ChatNews, { kind: 'turn-ended' }>
  paneKey: string
  linked: LinkedConversation
  at: ConversationPane
  shared: boolean
  mirrored: SlackMirrorTurn | null | undefined
  live: () => boolean
  turnOf: (paneKey: string) => number | null
  notifySettled: (...links: (ExternalConversationLink | undefined)[]) => void
  startedAt: Map<string, number>
  told: Map<string, boolean>
  dates: TurnDates
  settling: TurnEndSettler
  prompts: PromptTurns
  toldLinks: ToldWorkLinks
  workers: ConversationWorkers
}): void {
  const {
    deps,
    news,
    paneKey,
    linked,
    at,
    shared,
    mirrored,
    live,
    turnOf,
    notifySettled,
    startedAt,
    told,
    dates,
    settling,
    prompts,
    toldLinks,
    workers
  } = input
  // Read with the end's turn id in one tick so both name one turn; its message is read later.
  const origin = deps.chatTurnOrigin(news.sessionId, turnOf(paneKey))
  const ended = {
    kind: 'turn-ended' as const,
    ...at,
    turnId: turnOf(paneKey),
    stopReason: news.outcome,
    at: news.at
  }
  const settle = settling.begin(
    paneKey,
    () => live() && notifySettled(linked.link, deps.linkedFor(paneKey)?.link)
  )
  try {
    startedAt.delete(paneKey)
    dates.endedTurn(paneKey)
    const heard = told.get(paneKey) === true || origin === 'delivery'
    const wasTold = told.delete(paneKey)
    const adopted = prompts.adopted.delete(paneKey)
    const persistedAdopted = linked.link.adoptedTurn
    if (persistedAdopted) {
      deps.keepAdoptedTurn(linked, undefined)
    }
    const end: ChatTurnEnd = {
      ended,
      slackNotice: deps.slackNotice,
      sameThread: (mirror) => {
        const now = deps.linkedFor(paneKey)?.link
        return (
          now?.sessionId === news.sessionId &&
          now.source === 'slack' &&
          now.externalId === linked.link.externalId &&
          now.account === linked.link.account &&
          now.bot?.botId === linked.link.bot?.botId &&
          (!mirror || slackMirrorMayPost({ ...now, mirrorBlocked: undefined }))
        )
      },
      news,
      agent: liveLinkAgent(deps.agentOf, linked.link),
      emit: deps.emit,
      turnFor: chatTurnFor(origin, deps.actsForOf?.(news.sessionId)),
      workersChecked: () => workers.check(paneKey, 'turn-ended'),
      current: live,
      leave: turnLeave(linked.link, ended.turnId, deps.leaveLines, live)
    }
    // Capture confirmed shown async question ids before readTurn() so a new turn cannot clear them.
    const shownAsyncIds = deps.shownAsyncPromptIds?.(paneKey)
    // A synced Orca-typed turn the thread didn't hear posts its reply too.
    if (mirrored && !heard) {
      return settle.track(endMirroredTurn(end, mirrored, linked.link, shownAsyncIds))
    }
    // Someone in the thread spoke during it: the thread mirrors the chat, so it gets the answer
    // whatever opened the turn.
    if (adopted && !heard) {
      end.leave.settle()
      return settle.track(endAdoptedTurn(end, deps.promptsAudience))
    }
    // A turn begun in Orca never reached the conversation, so its end doesn't either.
    if (shared && !wasTold && !heard && !persistedAdopted) {
      end.leave.settle()
      return settle.finish()
    }
    settle.track(
      settleReadTurnEnd({
        end,
        linked,
        origin,
        paneKey,
        heard,
        persistedAdopted,
        mirrored,
        shownAsyncIds,
        links: readOnce(() => toldLinks.next(paneKey, linked.link)),
        emitEndedTurn,
        deps
      })
    )
  } catch (error) {
    settle.finish()
    throw error
  }
}
