import { describe, expect, it } from 'vitest'
import {
  getLinkedWorkItemSuggestedName,
  getLinkedWorkItemWorkspaceName,
  getWorkspaceIntentName,
  slugifyForWorkspaceName
} from './workspace-name'

describe('getWorkspaceIntentName', () => {
  it('uses explicit user intent for linked issues without copying long titles', () => {
    expect(
      getWorkspaceIntentName({
        sourceText: 'https://github.com/mvanhorn/cli-printing-press/issues/2635 and fix it',
        workItem: {
          type: 'issue',
          number: 2635,
          title:
            "scorer/dogfood: live acceptance can't authenticate via the CLI's config/cookie credentials (scoped-home is env-only)"
        }
      })
    ).toEqual({
      displayName: 'Fix Issue 2635',
      seedName: 'fix-issue-2635'
    })
  })

  it('defaults PR and MR work to review-oriented identities', () => {
    expect(
      getWorkspaceIntentName({
        sourceText: 'https://github.com/acme/app/pull/1234 and check whether this is safe',
        workItem: {
          type: 'pr',
          number: 1234,
          title: 'Refactor account settings panel'
        }
      })
    ).toEqual({
      displayName: 'Review PR 1234',
      seedName: 'review-pr-1234'
    })
    expect(
      getWorkspaceIntentName({
        sourceText: 'fix https://gitlab.com/acme/app/-/merge_requests/77',
        workItem: {
          type: 'mr',
          provider: 'gitlab',
          number: 77,
          title: 'Resolve sync race'
        }
      })
    ).toEqual({
      displayName: 'Fix MR 77',
      seedName: 'fix-mr-77'
    })
  })

  it('does not treat an auto-generated slug as explicit user intent', () => {
    expect(
      getWorkspaceIntentName({
        sourceText: 'issue-123-fix-navbar',
        workItem: {
          type: 'issue',
          number: 456,
          title: 'Make importer handle archived rows'
        }
      })
    ).toEqual({
      displayName: 'Issue 456 Make Importer Handle',
      seedName: 'issue-456-make-importer-handle'
    })
  })

  it('uses yunxiao identifiers without duplicating them in the subject', () => {
    expect(
      getWorkspaceIntentName({
        workItem: {
          type: 'issue',
          provider: 'yunxiao',
          number: 0,
          title: 'DFHIS-31650 精神病上报接口对接',
          yunxiaoIdentifier: 'DFHIS-31650'
        }
      })
    ).toEqual({
      displayName: 'DFHIS-31650 精神病上报接口对接',
      seedName: 'dfhis-31650'
    })
  })
})

function nameFor(number: number, title: string): string | undefined {
  return getWorkspaceIntentName({ workItem: { type: 'issue', number, title } })?.seedName
}

describe('getWorkspaceIntentName work item titles', () => {
  it('keeps the subject when a URL comes early in the title', () => {
    expect(nameFor(42, 'Fix redirect to https://example.com/login')).toBe('issue-42-fix-redirect')
    expect(nameFor(42, 'Broken link HTTPS://example.org/help')).toBe('issue-42-broken-link')
    expect(nameFor(42, 'Docs https://example.com: fix typo')).toBe('issue-42-docs-fix-typo')
  })

  it('keeps title numbers that equal the issue number', () => {
    expect(nameFor(18, 'Node 18.2 support in CI')).toBe('issue-18-node-18.2-support')
  })

  it('drops references to the issue itself', () => {
    expect(nameFor(18, 'Issue 18 fix crash')).toBe('issue-18-fix-crash')
    expect(nameFor(18, 'Fix crash !18')).toBe('issue-18-fix-crash')
    expect(nameFor(18, '18 - Fix crash')).toBe('issue-18-fix-crash')
    expect(nameFor(18, 'issue-18 cleanup')).toBe('issue-18-cleanup')
    expect(nameFor(18, 'Support Issue 18 docs')).toBe('issue-18-support-docs')
    expect(nameFor(18, 'Issue 18')).toBe('issue-18')
    expect(nameFor(18, 'Fix crash (18)')).toBe('issue-18-fix-crash')
  })

  it('keeps references to other numbers', () => {
    expect(nameFor(18, 'Issue 180 crash')).toBe('issue-18-issue-180-crash')
    expect(nameFor(18, 'Upgrade to Python 3.18')).toBe('issue-18-upgrade-python-3.18')
    expect(nameFor(18, 'Support Node.js (22)')).toBe('issue-18-support-node.js-22')
  })

  it('drops the Linear key wherever it appears in the title', () => {
    const name = getWorkspaceIntentName({
      workItem: { type: 'issue', number: 18, title: 'Fix crash ENG-18', linearIdentifier: 'ENG-18' }
    })
    expect(name?.seedName).toBe('eng-18-fix-crash')
  })

  it('keeps a Type::member title whole when naming a workspace from an issue', () => {
    // Why: the "Bug:" prefix strip ate everything up to the first colon of `::`, so opposite issues got the same name.
    const name = (title: string) =>
      getWorkspaceIntentName({ workItem: { type: 'issue', number: 42, title } })?.seedName
    expect(name('Disable Cache::flush()')).toBe('issue-42-disable-cache-flush')
    expect(name('Bug: Fix login')).toBe('issue-42-fix-login')
  })

  it('keeps a host:port issue title whole when naming a workspace from an issue', () => {
    // Why: the "Bug:" prefix strip ate `Allow localhost:` and left only the port and the rest.
    const name = (title: string) =>
      getWorkspaceIntentName({ workItem: { type: 'issue', number: 42, title } })?.seedName
    expect(name('Allow localhost:3000 in CORS')).toBe(name('Allow localhost 3000 in CORS'))
    expect(name('Proxy api.example.com:8443')).toBe(name('Proxy api.example.com 8443'))
    expect(name('Bug:404 on refresh')).toBe(name('Bug: 404 on refresh'))
  })
})

describe('getLinkedWorkItemWorkspaceName', () => {
  it.each(['#123 Fix login', 'Fix #123 login', 'Fix (#123) login', 'Fix login #123'])(
    'removes the linked issue reference from %s',
    (title) => {
      const item = { type: 'issue', number: 123, title } as const
      expect(getLinkedWorkItemWorkspaceName(item)).toEqual({
        displayName: 'Fix login',
        seedName: 'fix-login'
      })
      expect(getLinkedWorkItemSuggestedName(item)).toBe('fix-login')
    }
  )

  it.each([
    [12, 'Upgrade C#12 analyzer', 'Upgrade C#12 analyzer'],
    [123, 'owner/repo#123 x', 'owner/repo#123 x'],
    [12, 'Café#12 x', 'Café#12 x'],
    [123, 'Revert #4500', 'Revert #4500'],
    [123, '#123 Revert #4500', 'Revert #4500'],
    [123, 'Fix login crash (#123)', 'Fix login crash'],
    [123, 'Support Node.js (22)', 'Support Node.js (22)'],
    [123, 'Fix login crash (123)', 'Fix login crash']
  ])('#%i %s -> %s', (number, title, displayName) => {
    expect(getLinkedWorkItemWorkspaceName({ type: 'issue', number, title }).displayName).toBe(
      displayName
    )
  })

  it('falls back to the item identity when the title slug has no letters', () => {
    expect(getLinkedWorkItemWorkspaceName({ type: 'pr', number: 11729, title: '测试' })).toEqual({
      displayName: '测试',
      seedName: 'pr-11729'
    })
    expect(
      getLinkedWorkItemWorkspaceName({ type: 'issue', number: 18, title: 'Исправить баг' })
    ).toEqual({
      displayName: 'Исправить баг',
      seedName: 'issue-18'
    })
    expect(
      getLinkedWorkItemWorkspaceName({ type: 'issue', number: 18, title: '修復 2 個問題' })
    ).toEqual({
      displayName: '修復 2 個問題',
      seedName: 'issue-18'
    })
  })
})

describe('slugifyForWorkspaceName', () => {
  it.each([
    ['Café fix', 'cafe-fix'],
    ['Cafe\u0301 fix', 'cafe-fix'],
    ['Café’s menu', 'cafes-menu'],
    ['Cafe\u0301’s menu', 'cafes-menu'],
    ['Straße cleanup', 'strasse-cleanup'],
    ['Łódź parser', 'lodz-parser'],
    ['Fix 日本語 bug', 'fix-bug'],
    ['Fix й bug', 'fix-bug'],
    ['Исправить баг', '']
  ])('%s -> %s', (input, slug) => {
    expect(slugifyForWorkspaceName(input)).toBe(slug)
  })
})
