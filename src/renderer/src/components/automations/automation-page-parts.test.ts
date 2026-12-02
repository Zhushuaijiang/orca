import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import { formatAutomationRelativeTime, getAutomationRunStatusLabel } from './automation-page-parts'

describe('formatAutomationRelativeTime', () => {
  it('moves to the next unit when rounding reaches it', () => {
    const now = Date.UTC(2026, 0, 15, 12)
    expect(formatAutomationRelativeTime(now + 3_585_000, now, undefined, 'en')).toBe('in 1h')
    expect(formatAutomationRelativeTime(now - 85_500_000, now, undefined, 'en')).toBe('1d ago')
  })
})

describe('automation page parts', () => {
  it('labels empty Yunxiao todo pool skips as no actionable items', () => {
    const run = {
      error: 'No matching actionable Yunxiao todo pool items are available.'
    } satisfies Pick<AutomationRun, 'error'>

    expect(getAutomationRunStatusLabel('skipped_precheck', run)).toBe('No actionable items')
  })

  it('labels legacy empty Yunxiao todo pool skips as no actionable items', () => {
    const run = {
      error: 'No matching Yunxiao todo pool items are queued.'
    } satisfies Pick<AutomationRun, 'error'>

    expect(getAutomationRunStatusLabel('skipped_precheck', run)).toBe('No actionable items')
  })

  it('keeps generic precheck skips distinct from empty queue skips', () => {
    const run = {
      error: 'Precheck exited with code 1.'
    } satisfies Pick<AutomationRun, 'error'>

    expect(getAutomationRunStatusLabel('skipped_precheck', run)).toBe('Precheck skipped')
    expect(getAutomationRunStatusLabel('skipped_precheck')).toBe('Precheck skipped')
  })
})
