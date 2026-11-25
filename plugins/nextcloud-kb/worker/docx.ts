// Dependency-free .docx (OOXML) text & table extractor for Node trusted-worker.
// Parses the ZIP central directory directly and inflates word/document.xml via node:zlib.

import { inflateRawSync } from 'node:zlib'

const MAX_DOCX_ARCHIVE_BYTES = 20 * 1024 * 1024
const MAX_DOCX_XML_BYTES = 20 * 1024 * 1024

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_DIR_SIGNATURE = 0x02014b50
const LOCAL_FILE_SIGNATURE = 0x04034b50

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

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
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

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.byteLength - 65557)
  for (let offset = bytes.byteLength - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) {
      const commentLen = view.getUint16(offset + 20, true)
      if (offset + 22 + commentLen === bytes.byteLength) {
        return offset
      }
    }
  }
  return -1
}

/** Extract one entry from a ZIP archive by name (case-insensitive fallback). */
export function extractZipEntry(bytes: Uint8Array, targetName: string): Uint8Array | null {
  if (bytes.byteLength < 22) {
    throw new Error('无效的 ZIP 归档（文件过短）')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findEocdOffset(bytes, view)
  if (eocdOffset === -1) {
    throw new Error('无效的 ZIP 归档（未找到目录尾记录）')
  }

  const entryCount = view.getUint16(eocdOffset + 10, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  const wantLower = targetName.toLowerCase()

  let cursor = cdOffset
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > bytes.byteLength || view.getUint32(cursor, true) !== CENTRAL_DIR_SIGNATURE) {
      throw new Error('ZIP 中央目录损坏')
    }
    const compressionMethod = view.getUint16(cursor + 10, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)

    const nameStart = cursor + 46
    const name = decodeUtf8(bytes.subarray(nameStart, nameStart + nameLen))
    cursor = nameStart + nameLen + extraLen + commentLen

    if (name !== targetName && name.toLowerCase() !== wantLower) {
      continue
    }
    if (uncompressedSize > MAX_DOCX_XML_BYTES) {
      throw new Error(`文档 XML 解压体积过大（${uncompressedSize} 字节）`)
    }
    if (
      localHeaderOffset + 30 > bytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_SIGNATURE
    ) {
      throw new Error('ZIP 本地文件头损坏')
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true)
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      throw new Error('ZIP 数据区越界')
    }
    const compressed = bytes.subarray(dataStart, dataEnd)
    if (compressionMethod === 0) {
      return compressed
    }
    if (compressionMethod === 8) {
      return inflateRawSync(compressed, { maxOutputLength: MAX_DOCX_XML_BYTES })
    }
    throw new Error(`不支持的 ZIP 压缩方式：${compressionMethod}`)
  }
  return null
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
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${header.map(() => '---').join(' | ')} |`
  ]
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
        skipDepth += isClosing ? -1 : 1
        if (skipDepth < 0) {
          skipDepth = 0
        }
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
          if (tables.length > 0) {
            const parentCell = tables[tables.length - 1].currentCell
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

    if (name === 'w:tr' && tables.length > 0) {
      const frame = tables[tables.length - 1]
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

    if (name === 'w:tc' && tables.length > 0) {
      const frame = tables[tables.length - 1]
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

    if (name === 'w:p') {
      if (isClosing) {
        const raw = paragraphParts.join('').replace(/[ \t]+\n/g, '\n').trim()
        if (raw !== '') {
          const currentTable = tables[tables.length - 1]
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
    throw new Error(`.docx 文件过大（${bytes.byteLength} 字节，上限 ${MAX_DOCX_ARCHIVE_BYTES} 字节）`)
  }
  const docXmlBytes = extractZipEntry(bytes, 'word/document.xml')
  if (!docXmlBytes) {
    throw new Error('归档中缺少 word/document.xml')
  }
  return parseDocumentXml(decodeUtf8(docXmlBytes))
}
