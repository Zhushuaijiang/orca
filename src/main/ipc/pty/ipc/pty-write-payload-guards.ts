import type { NumberedInput } from '#shared/terminal/input/numbered-input'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'

export type PtyWritePayload = Partial<NumberedInput> & {
  id: string
  data: string
  inputKind: TerminalInputKind
  requireWriteSettlement?: true | 'typing'
  /** The startup-dialog card this choice was clicked on; refused unless the screen still reads as it. */
  requireStartupDialog?: string
}

export type PtyViewportClaimPayload = { id: string; cols: number; rows: number }

export function isPtyWritePayload(value: unknown): value is PtyWritePayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    (value as { id: string }).id.length > 0 &&
    typeof (value as { data?: unknown }).data === 'string' &&
    (!('requireStartupDialog' in value) ||
      value.requireStartupDialog === undefined ||
      typeof value.requireStartupDialog === 'string')
  )
}

export function isPtyViewportClaimPayload(value: unknown): value is PtyViewportClaimPayload {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { id?: unknown }).id === 'string' &&
    (value as { id: string }).id.length > 0 &&
    typeof (value as { cols?: unknown }).cols === 'number' &&
    Number.isFinite((value as { cols: number }).cols) &&
    typeof (value as { rows?: unknown }).rows === 'number' &&
    Number.isFinite((value as { rows: number }).rows) &&
    (value as { cols: number }).cols > 0 &&
    (value as { rows: number }).rows > 0
  )
}
