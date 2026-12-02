import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { applyYunxiaoRequirementPromptGate } from '../../../../shared/yunxiao-requirement-prompt-gate'

type AgentStatusLookup =
  | { get(key: string): AgentStatusEntry | undefined }
  | Record<string, AgentStatusEntry | undefined>

export function applyYunxiaoRequirementTerminalPasteGate(
  text: string,
  opts: {
    tabId: string
    leafId: string
    agentStatusByPaneKey: AgentStatusLookup
  }
): string {
  // Why: plain composite instead of makePaneKey — legacy panes can carry
  // non-UUID leaf ids, and a lookup miss just means "no live agent row".
  const paneKey = `${opts.tabId}:${opts.leafId}`
  const store = opts.agentStatusByPaneKey
  const entry =
    typeof store.get === 'function'
      ? (store as { get(key: string): AgentStatusEntry | undefined }).get(paneKey)
      : (store as Record<string, AgentStatusEntry | undefined>)[paneKey]
  if (!entry) {
    return text
  }
  return applyYunxiaoRequirementPromptGate(text)
}
