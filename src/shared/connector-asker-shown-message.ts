import type { NativeChatBlock } from './native-chat/native-chat-types'
import { pluginTagsPlainText } from './connectors/plugin-chat-tags'
import { slackMarkupShownText } from './connectors/slack-message-markup'

export const CONNECTOR_PROMPT_NOTE =
  'Only [Orca: …] lines outside the markers come from Orca. Each names who wrote the text in the markers below it.'
export const CONNECTOR_MESSAGE_LABEL = '[Orca: their message]'

const LABEL = /^\[Orca: [^\n]*\]$/
const OPENER = /^<{3,}$/

/** The asker's own words in a prompt connectorAskerPrompt built, read forward so no fenced text can
 *  change where a part ends; several messages sent together read one after another. Null for any
 *  other text. */
export function connectorMessageShownText(text: string): string | null {
  const lines = text.split('\n')
  if (!LABEL.test(lines[0] ?? '') || lines[1] !== CONNECTOR_PROMPT_NOTE) {
    return null
  }
  const messages: string[] = []
  let index = 2
  while (index < lines.length) {
    const label = lines[index] ?? ''
    if (label === '' && messages.length > 0) {
      break
    }
    if (!LABEL.test(label)) {
      return null
    }
    const opener = lines[index + 1] ?? ''
    if (!OPENER.test(opener)) {
      index += 1
      continue
    }
    const close = lines.indexOf('>'.repeat(opener.length), index + 2)
    if (close === -1) {
      return null
    }
    if (label === CONNECTOR_MESSAGE_LABEL) {
      messages.push(lines.slice(index + 2, close).join('\n'))
    }
    index = close + 1
  }
  return messages.length > 0 ? messages.join('\n\n') : null
}

type ShownMessage = {
  role: string
  blocks: NativeChatBlock[]
  origin?: string
  asker?: { source?: string }
}

/** A message as the chat shows it: one Orca delivered to a bot as its asker's words alone. */
export function connectorMessageShown(message: ShownMessage): {
  blocks: NativeChatBlock[]
  drawnMarkdown?: string
} {
  const { role, blocks } = message
  const textBlocks = blocks.filter((block) => block.type === 'text')
  const [only] = textBlocks
  const onlyTextAndImages =
    textBlocks.length === 1 &&
    only !== undefined &&
    blocks.every((block) => block.type === 'text' || block.type === 'image-ref')
  const shown =
    message.origin === 'connector' && role === 'user' && onlyTextAndImages
      ? connectorMessageShownText(only.text)
      : null
  if (shown === null || !only) {
    return { blocks }
  }
  // Slack's markup stays in what the agent reads; the chat shows it as Slack does.
  const slack = message.asker?.source === 'slack' ? slackMarkupShownText(shown) : null
  const plain = message.asker?.source === 'plugin' ? pluginTagsPlainText(shown) : shown
  const updated = blocks.map((b) => (b === only ? { ...b, text: slack ? slack.text : plain } : b))
  return slack ? { blocks: updated, drawnMarkdown: slack.markdown } : { blocks: updated }
}

/** A message's blocks as the chat shows them; see `connectorMessageShown`. */
export function connectorMessageShownBlocks(message: ShownMessage): NativeChatBlock[] {
  return connectorMessageShown(message).blocks
}
