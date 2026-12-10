// Dependency-free .docx (OOXML) text & table extractor for Node trusted-worker.

import { decodeUtf8, extractZipEntry, MAX_DOCX_ARCHIVE_BYTES } from './docx-zip'
export { extractZipEntry }

const XML_ENTITIES: Record<string, string> = {
  quot: '"',
  amp: '&',
  lt: '<',
  gt: '>',
  apos: "'"
}

export function isDocxPath(path: string): boolean {
  return path.toLowerCase().endsWith('.docx')
}

function xmlDecode(value: string): string {
  return value.replace(/&(quot|amp|lt|gt|apos|#\d+|#x[0-9a-fA-F]+);/g, (match, entity: string) => {
    if (entity in XML_ENTITIES) {
      return XML_ENTITIES[entity]
    }
    if (entity.startsWith('#x')) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
    }
    if (entity.startsWith('#')) {
      return String.fromCodePoint(Number.parseInt(entity.slice(1), 10))
    }
    return match
  })
}

function parseAttr(attrs: string, name: string): string | null {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs)
  return match ? (match[1] ?? match[2] ?? null) : null
}

function headingLevelFromStyle(styleVal: string): number {
  const trimmed = styleVal.trim()
  const match = /^(?:heading|标题\s*)([1-6])$/i.exec(trimmed)
  if (match) {
    return Number(match[1])
  }
  if (/^[1-6]$/.test(trimmed)) {
    return Number(trimmed)
  }
  return 0
}

function escapeTableCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

function formatMarkdownTable(rows: string[][]): string {
  const nonEmptyRows = rows.filter((row) => row.length > 0)
  if (nonEmptyRows.length === 0) {
    return ''
  }
  const colCount = nonEmptyRows.reduce((max, row) => Math.max(max, row.length), 0)
  if (colCount === 0) {
    return ''
  }
  const padRow = (row: string[]): string[] => {
    const padded = row.slice()
    while (padded.length < colCount) {
      padded.push('')
    }
    return padded
  }
  const header = padRow(nonEmptyRows[0])
  const lines = [`| ${header.join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`]
  for (let i = 1; i < nonEmptyRows.length; i++) {
    lines.push(`| ${padRow(nonEmptyRows[i]).join(' | ')} |`)
  }
  return lines.join('\n')
}

type TableFrame = {
  rows: string[][]
  currentRow: string[] | null
  currentCell: string[] | null
}

/** Convert word/document.xml into readable Markdown (headings, paragraphs, tables). */
export function parseDocumentXml(xml: string): string {
  const blocks: string[] = []
  const tables: TableFrame[] = []

  let inParagraph = false
  let paragraphParts: string[] = []
  let headingLevel = 0
  let inTextNode = false
  let skipDepth = 0

  const tokenRe = /<(\/)?([a-zA-Z0-9:_-]+)([^>]*?)(\/)?>|([^<]+)/g
  let match: RegExpExecArray | null

  while ((match = tokenRe.exec(xml)) !== null) {
    const [, closingSlash, rawName, attrs = '', selfClosingSlash, textChunk] = match

    if (textChunk !== undefined) {
      if (skipDepth === 0 && inParagraph && inTextNode) {
        paragraphParts.push(xmlDecode(textChunk))
      }
      continue
    }

    const name = rawName
    const isClosing = closingSlash === '/'
    const isSelfClosing = selfClosingSlash === '/'

    if (name === 'w:del' || name === 'w:instrText' || name === 'mc:Fallback') {
      if (!isSelfClosing) {
        skipDepth = Math.max(0, skipDepth + (isClosing ? -1 : 1))
      }
      continue
    }

    if (skipDepth > 0) {
      continue
    }

    if (name === 'w:tbl') {
      if (isClosing) {
        const frame = tables.pop()
        if (frame) {
          const parentCell = tables.at(-1)?.currentCell
          if (tables.length > 0) {
            if (parentCell) {
              for (const row of frame.rows) {
                const line = row.filter((c) => c !== '').join(' | ')
                if (line !== '') {
                  parentCell.push(line)
                }
              }
            }
          } else {
            const md = formatMarkdownTable(frame.rows)
            if (md !== '') {
              blocks.push(md)
            }
          }
        }
      } else if (!isSelfClosing) {
        tables.push({ rows: [], currentRow: null, currentCell: null })
      }
      continue
    }

    if (name === 'w:tr') {
      const frame = tables.at(-1)
      if (frame) {
        if (isClosing) {
          if (frame.currentRow) {
            frame.rows.push(frame.currentRow)
            frame.currentRow = null
          }
        } else if (!isSelfClosing) {
          frame.currentRow = []
        }
        continue
      }
    }

    if (name === 'w:tc') {
      const frame = tables.at(-1)
      if (frame) {
        if (isClosing) {
          if (frame.currentRow && frame.currentCell) {
            const cellText = escapeTableCell(frame.currentCell.join('<br>').trim())
            frame.currentRow.push(cellText)
          }
          frame.currentCell = null
        } else if (!isSelfClosing) {
          frame.currentCell = []
        }
        continue
      }
    }

    if (name === 'w:p') {
      if (isClosing) {
        const raw = paragraphParts
          .join('')
          .replace(/[ \t]+\n/g, '\n')
          .trim()
        if (raw !== '') {
          const currentTable = tables.at(-1)
          if (currentTable?.currentCell) {
            currentTable.currentCell.push(raw)
          } else if (headingLevel >= 1 && headingLevel <= 6) {
            blocks.push(`${'#'.repeat(headingLevel)} ${raw}`)
          } else {
            blocks.push(raw)
          }
        }
        inParagraph = false
        paragraphParts = []
        headingLevel = 0
        inTextNode = false
      } else if (!isSelfClosing) {
        inParagraph = true
        paragraphParts = []
        headingLevel = 0
        inTextNode = false
      }
      continue
    }

    if (!inParagraph) {
      continue
    }

    if (name === 'w:t') {
      if (!isSelfClosing) {
        inTextNode = !isClosing
      }
      continue
    }

    if (name === 'w:tab' && !isClosing) {
      paragraphParts.push('\t')
      continue
    }

    if ((name === 'w:br' || name === 'w:cr') && !isClosing) {
      paragraphParts.push('\n')
      continue
    }

    if (name === 'w:pStyle' && !isClosing && headingLevel === 0) {
      const val = parseAttr(attrs, 'w:val')
      if (val !== null) {
        headingLevel = headingLevelFromStyle(val)
      }
      continue
    }

    if (name === 'w:outlineLvl' && !isClosing && headingLevel === 0) {
      const val = parseAttr(attrs, 'w:val')
      if (val !== null) {
        const parsed = Number.parseInt(val, 10)
        if (parsed >= 0 && parsed <= 5) {
          headingLevel = parsed + 1
        }
      }
    }
  }

  return blocks.join('\n\n')
}

export function extractDocxText(bytes: Uint8Array): string {
  if (bytes.byteLength > MAX_DOCX_ARCHIVE_BYTES) {
    throw new Error(
      `.docx 文件过大（${bytes.byteLength} 字节，上限 ${MAX_DOCX_ARCHIVE_BYTES} 字节）`
    )
  }
  const docXmlBytes = extractZipEntry(bytes, 'word/document.xml')
  if (!docXmlBytes) {
    throw new Error('归档中缺少 word/document.xml')
  }
  return parseDocumentXml(decodeUtf8(docXmlBytes))
}
