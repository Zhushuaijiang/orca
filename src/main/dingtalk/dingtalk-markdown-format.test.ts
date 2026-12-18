import { describe, expect, it } from 'vitest'
import {
  adaptMarkdownForDingTalk,
  convertTablesForDingTalk,
  extractDingTalkTitle,
  redactDingTalkSecrets,
  splitDingTalkMarkdown
} from './dingtalk-markdown-format'

describe('dingtalk-markdown-format', () => {
  it('redacts query tokens, bearer headers, and explicit secrets', () => {
    const raw =
      'POST https://oapi.dingtalk.com/media/upload?access_token=tok_123&ticket=tkt_456&session=ses_789 Authorization: Bearer b_secret secret=mySecretValue99'
    const redacted = redactDingTalkSecrets(raw, ['mySecretValue99'])
    expect(redacted).not.toContain('tok_123')
    expect(redacted).not.toContain('tkt_456')
    expect(redacted).not.toContain('ses_789')
    expect(redacted).not.toContain('b_secret')
    expect(redacted).not.toContain('mySecretValue99')
    expect(redacted).toContain('access_token=[REDACTED]')
    expect(redacted).toContain('ticket=[REDACTED]')
    expect(redacted).toContain('session=[REDACTED]')
    expect(redacted).toContain('Bearer [REDACTED]')

    const ossRaw =
      'https://oss.example.com/a?Signature=s1&OSSAccessKeyId=k1&x-oss-signature=s2&x-oss-security-token=t1&auth_key=k2&token=t2&dd_token=t3&security-token=t4'
    const ossRedacted = redactDingTalkSecrets(ossRaw)
    for (const leaked of ['=s1', '=k1', '=s2', '=t1', '=k2', '=t2', '=t3', '=t4']) {
      expect(ossRedacted).not.toContain(leaked)
    }
  })

  it('extracts concise single-line title and caps length with ellipsis', () => {
    expect(extractDingTalkTitle('\n### **部署完成** `v1.2`\n正文')).toBe('部署完成 v1.2')
    expect(extractDingTalkTitle('   \n  ')).toBe('Orca 回复')

    const long = `# ${'甲'.repeat(50)}`
    const title = extractDingTalkTitle(long)
    expect(title.length).toBe(40)
    expect(title.endsWith('…')).toBe(true)
  })

  it('converts GFM tables outside code fences while preserving tables inside code fences', () => {
    const input = [
      '| 服务 | 状态 |',
      '| --- | :---: |',
      '| API | 正常 |',
      '| DB | 告警 |',
      '',
      '```markdown',
      '| keep | table |',
      '| --- | --- |',
      '| yes | inside |',
      '```'
    ].join('\n')

    const out = convertTablesForDingTalk(input)
    expect(out).toContain('- **服务**: API · **状态**: 正常')
    expect(out).toContain('- **服务**: DB · **状态**: 告警')
    expect(out).toContain('```markdown\n| keep | table |\n| --- | --- |\n| yes | inside |\n```')
  })

  it('redacts local filesystem paths in group mode only', () => {
    const text = 'Checked /Users/alice/work/repo/src/index.ts and fixed it.'
    const groupOut = adaptMarkdownForDingTalk(text, { group: true })
    const dmOut = adaptMarkdownForDingTalk(text, { group: false })
    expect(groupOut).not.toContain('/Users/alice')
    expect(dmOut).toContain('/Users/alice/work/repo/src/index.ts')
  })

  it('splits long markdown with balanced code fences and respects UTF-8 byte budget', () => {
    const lines = ['```ts']
    for (let i = 0; i < 20; i += 1) {
      lines.push(`const line_${i} = "这是一段中文测试内容_${i}";`)
    }
    lines.push('```')
    const markdown = lines.join('\n')

    const chunks = splitDingTalkMarkdown(markdown, 200, 300)
    expect(chunks.length).toBeGreaterThan(2)
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(200)
      expect(Buffer.byteLength(chunk, 'utf8')).toBeLessThanOrEqual(300)
      const fenceCount = (chunk.match(/^```/gm) ?? []).length
      expect(fenceCount % 2).toBe(0)
    }
    expect(chunks[1]).toMatch(/^```ts\n/)
  })
})
