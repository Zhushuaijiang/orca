// `orca plugin test` runs these in plain Node against the transpiled sources,
// exactly as Orca's worker would load them. Fixtures are verbatim responses
// captured from a real Nextcloud 35 server.

import { test, assert } from 'orca/testing'
import { deflateRawSync } from 'node:zlib'
import { extractDocxText, isDocxPath, parseDocumentXml } from './docx'
import { propfindRootXml } from './fixtures/propfind-root-fixture'
import { searchMarketJson } from './fixtures/search-market-fixture'
import {
  bytesToBase64,
  encodeDavPath,
  isTextPath,
  listDirectory,
  normalizeServerUrl,
  parsePropfindBody,
  parseSearchCursor,
  parseSearchPayload,
  readFile,
  searchFiles,
  writeFile,
  type FetchLike,
  type NextcloudConnection
} from './nextcloud'

const connection: NextcloudConnection = {
  serverUrl: 'http://192.168.1.10:18100',
  username: 'ncadmin',
  appPassword: 'test-token'
}

function response(
  body: string,
  init: { status?: number; headers?: Record<string, string> } = {}
): Response {
  return new Response(body, {
    status: init.status ?? 200,
    headers: init.headers
  })
}

function errorCode(error: unknown): unknown {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
}

test('normalizeServerUrl adds scheme and strips trailing slashes', () => {
  assert.equal(normalizeServerUrl('192.168.1.10:18100/'), 'http://192.168.1.10:18100')
  assert.equal(normalizeServerUrl('https://nc.example.org///'), 'https://nc.example.org')
})

test('encodeDavPath encodes each segment but not the slashes', () => {
  assert.equal(
    encodeDavPath('/东昉协作/部署 手册.md'),
    '%E4%B8%9C%E6%98%89%E5%8D%8F%E4%BD%9C/%E9%83%A8%E7%BD%B2%20%E6%89%8B%E5%86%8C.md'
  )
  assert.equal(encodeDavPath('/'), '')
})

test('parsePropfindBody decodes entries and sorts folders first', () => {
  const entries = parsePropfindBody(propfindRootXml, 'ncadmin', '/')
  assert.equal(entries.length, 5)
  assert.deepEqual(
    entries.map((entry) => entry.name).sort(),
    ['README.md', '东昉协作', '市场支持', '部署手册.md', '架构图.png'].sort()
  )
  assert.deepEqual(
    entries.slice(0, 2).map((entry) => entry.dir),
    [true, true]
  )
  assert.deepEqual(
    entries.slice(2).map((entry) => entry.dir),
    [false, false, false]
  )
  // Pinyin order within the two Chinese file names is stable across ICU builds.
  assert.ok(
    entries.findIndex((e) => e.name === '部署手册.md') <
      entries.findIndex((e) => e.name === '架构图.png')
  )
  assert.equal(entries[0].fileId, '14290')
  const readme = entries.find((entry) => entry.name === 'README.md')
  assert.equal(readme?.dir, false)
  assert.equal(readme?.size, 512)
  assert.equal(readme?.etag, 'deadbeef01')
  assert.notEqual(readme?.modifiedMs, null)
})

test('listDirectory sends PROPFIND Depth 1 with basic auth and parses the body', async () => {
  const seen: { url?: string; init?: RequestInit } = {}
  const fetchLike: FetchLike = (url, init) => {
    seen.url = url
    seen.init = init
    return Promise.resolve(
      response(propfindRootXml, { headers: { 'Content-Type': 'application/xml' } })
    )
  }
  const entries = await listDirectory(fetchLike, connection, '/')
  assert.equal(seen.url, 'http://192.168.1.10:18100/remote.php/dav/files/ncadmin/')
  assert.equal(seen.init?.method, 'PROPFIND')
  const headers = new Headers(seen.init?.headers)
  assert.equal(headers.get('Depth'), '1')
  assert.match(headers.get('Authorization') ?? '', /^Basic /)
  assert.equal(entries.length, 5)
})

test('listDirectory maps 401 to an invalid_params error', async () => {
  const fetchLike: FetchLike = () => Promise.resolve(response('', { status: 401 }))
  await assert.rejects(
    () => listDirectory(fetchLike, connection, '/'),
    (error: unknown) => errorCode(error) === 'invalid_params'
  )
})

test('parseSearchPayload maps entries and keeps entries without a path', () => {
  const entries = parseSearchPayload(JSON.parse(searchMarketJson))
  assert.equal(entries.length, 3)
  assert.equal(entries[0].name, '02_行业资料与市场参考')
  assert.equal(entries[0].dir, true)
  assert.equal(entries[1].path, '/东昉数智/部署手册.md')
  assert.equal(entries[2].path, '')
})

test('parseSearchCursor reads the rel=next link cursor', () => {
  assert.equal(
    parseSearchCursor(
      '<http://nc/ocs/v2.php/search/providers/files/search?term=x&cursor=41>; rel="next", <http://nc/?cursor=1>; rel="first"'
    ),
    '41'
  )
  assert.equal(parseSearchCursor(null), null)
  assert.equal(parseSearchCursor('<http://nc/?cursor=1>; rel="first"'), null)
})

test('searchFiles passes term and cursor and returns paged entries', async () => {
  let seenUrl = ''
  const fetchLike: FetchLike = (url) => {
    seenUrl = url
    return Promise.resolve(
      response(searchMarketJson, {
        headers: {
          'Content-Type': 'application/json',
          Link: '<http://192.168.1.10:18100/ocs/v2.php/search/providers/files/search?term=%E5%B8%82%E5%9C%BA&cursor=41>; rel="next"'
        }
      })
    )
  }
  const result = await searchFiles(fetchLike, connection, '市场', '13')
  assert.equal(
    seenUrl,
    'http://192.168.1.10:18100/ocs/v2.php/search/providers/files/search?term=%E5%B8%82%E5%9C%BA&cursor=13'
  )
  assert.equal(result.entries.length, 3)
  assert.equal(result.cursor, '41')
})

test('writeFile sends If-Match and maps 412 to a conflict error', async () => {
  const seen: { ifMatch?: string } = {}
  const okFetch: FetchLike = (_url, init) => {
    seen.ifMatch = new Headers(init.headers).get('If-Match') ?? undefined
    return Promise.resolve(response('', { headers: { 'OC-ETag': '"new-etag"' } }))
  }
  const result = await writeFile(okFetch, connection, '/东昉协作/部署 手册.md', 'hello', 'old-etag')
  assert.equal(seen.ifMatch, '"old-etag"')
  assert.equal(result.etag, 'new-etag')

  const conflictFetch: FetchLike = () => Promise.resolve(response('', { status: 412 }))
  await assert.rejects(
    () => writeFile(conflictFetch, connection, '/a.md', 'hello', 'old-etag'),
    (error: unknown) => errorCode(error) === 'conflict'
  )
})

test('writeFile omits If-Match when creating without a base etag', async () => {
  const seen: Headers[] = []
  const fetchLike: FetchLike = (_url, init) => {
    seen.push(new Headers(init.headers))
    return Promise.resolve(response(''))
  }
  await writeFile(fetchLike, connection, '/新文件.md', 'hello', null)
  assert.equal(seen[0]?.has('If-Match') ?? false, false)
})

test('isTextPath matches common text and code extensions', () => {
  assert.equal(isTextPath('/docs/手册.md'), true)
  assert.equal(isTextPath('/src/main.ts'), true)
  assert.equal(isTextPath('/.gitignore'), true)
  assert.equal(isTextPath('/a/b/架构图.png'), false)
  assert.equal(isTextPath('/a/b/发布包.zip'), false)
})

test('bytesToBase64 encodes files larger than V8 spread-argument limits', () => {
  const bytes = new Uint8Array(300_000).fill(65)
  assert.equal(bytesToBase64(bytes), 'QUFB'.repeat(100_000))
})

function buildMinimalZip(
  entries: { name: string; data: Uint8Array; deflate?: boolean }[]
): Uint8Array {
  const encoder = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name)
    const method = entry.deflate ? 8 : 0
    const body = entry.deflate ? deflateRawSync(entry.data) : entry.data

    const local = new Uint8Array(30 + nameBytes.length + body.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, method, true)
    lv.setUint32(18, body.length, true)
    lv.setUint32(22, entry.data.length, true)
    lv.setUint16(26, nameBytes.length, true)
    local.set(nameBytes, 30)
    local.set(body, 30 + nameBytes.length)
    locals.push(local)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, method, true)
    cv.setUint32(20, body.length, true)
    cv.setUint32(24, entry.data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint32(42, offset, true)
    central.set(nameBytes, 46)
    centrals.push(central)

    offset += local.length
  }

  const cdSize = centrals.reduce((n, c) => n + c.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, cdSize, true)
  ev.setUint32(16, offset, true)

  const out = new Uint8Array(offset + cdSize + eocd.length)
  let pos = 0
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}

test('parseDocumentXml renders headings, paragraphs, tables and skips deleted/fallback nodes', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
                xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">
      <w:body>
        <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>接口规范</w:t></w:r></w:p>
        <w:p>
          <w:r><w:t>说明 &amp; 示例</w:t></w:r>
          <w:del><w:r><w:delText>已删除文本</w:delText></w:r></w:del>
          <w:r><w:instrText>TOC \\o "1-3"</w:instrText></w:r>
          <mc:AlternateContent>
            <mc:Choice><w:r><w:t>（正文）</w:t></w:r></mc:Choice>
            <mc:Fallback><w:r><w:t>（重复回退）</w:t></w:r></mc:Fallback>
          </mc:AlternateContent>
        </w:p>
        <w:tbl>
          <w:tr>
            <w:tc><w:p><w:r><w:t>字段</w:t></w:r></w:p></w:tc>
            <w:tc><w:p><w:r><w:t>说明</w:t></w:r></w:p></w:tc>
          </w:tr>
          <w:tr>
            <w:tc><w:p><w:r><w:t>code</w:t></w:r></w:p></w:tc>
            <w:tc>
              <w:p><w:r><w:t>A|B</w:t></w:r></w:p>
              <w:p><w:r><w:t>第二行</w:t></w:r></w:p>
            </w:tc>
          </w:tr>
        </w:tbl>
      </w:body>
    </w:document>`

  const text = parseDocumentXml(xml)
  assert.equal(
    text,
    [
      '# 接口规范',
      '说明 & 示例（正文）',
      '| 字段 | 说明 |\n| --- | --- |\n| code | A\\|B<br>第二行 |'
    ].join('\n\n')
  )
})

test('readFile extracts text from deflated .docx archives and reports errors on corrupt files', async () => {
  assert.equal(isDocxPath('/docs/接口.DOCX'), true)
  assert.equal(isDocxPath('/docs/接口.pdf'), false)

  const docXml =
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:body><w:p><w:pPr><w:pStyle w:val="2"/></w:pPr><w:r><w:t>手麻接口</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>药品字典</w:t></w:r></w:p></w:body></w:document>'
  const zipBytes = buildMinimalZip([
    { name: 'word/document.xml', data: new TextEncoder().encode(docXml), deflate: true }
  ])

  assert.equal(extractDocxText(zipBytes), '## 手麻接口\n\n药品字典')

  const okFetch: FetchLike = () =>
    Promise.resolve(
      new Response(zipBytes.slice().buffer, {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'OC-ETag': '"docx-etag"'
        }
      })
    )
  const result = await readFile(okFetch, connection, '/docs/手麻.docx', 512 * 1024)
  assert.equal(result.kind, 'text')
  if (result.kind === 'text') {
    assert.equal(result.text, '## 手麻接口\n\n药品字典')
    assert.equal(result.truncated, false)
    assert.equal(result.etag, 'docx-etag')
  }

  const badFetch: FetchLike = () => Promise.resolve(response('not-a-zip'))
  await assert.rejects(
    () => readFile(badFetch, connection, '/docs/坏文件.docx', 512 * 1024),
    (error: unknown) => errorCode(error) === 'action_failed'
  )
})
