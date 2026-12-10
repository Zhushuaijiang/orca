#!/usr/bin/env node
import crypto from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const DEFAULT_FAMILIES_PATH = path.resolve(__dirname, '../references/parameter-families.json')
const DEFAULT_CATALOG_PATH = path.resolve(
  __dirname,
  '../../his-workflow-harness/references/company-environments.json'
)

const ENVIRONMENT_DEFAULT_REDIS = {
  'local-152': { host: '192.168.1.154', port: 6379 },
  'local-development': { host: '192.168.1.54', port: 6379 },
  'local-199': { host: '192.168.199.102', port: 6379 },
  'local-prerelease': { host: '192.168.199.102', port: 6379 }
}

export function loadParameterFamilies(filePath = DEFAULT_FAMILIES_PATH) {
  const resolved = path.resolve(filePath)
  const data = JSON.parse(readFileSync(resolved, 'utf8'))
  if (data?.schemaVersion !== 1 || !data.families || typeof data.families !== 'object') {
    throw new Error(`Invalid parameter-families config at ${resolved}`)
  }
  return data
}

export function candidateScopes(scope, fallbackStrategy = 'app_prefix2_00', defaultScope = '00') {
  if (fallbackStrategy === 'exact') {
    return scope ? [String(scope)] : defaultScope ? [String(defaultScope)] : []
  }
  const candidates = []
  const normalized = scope ? String(scope).trim() : ''
  if (normalized) {
    candidates.push(normalized)
    if (normalized.length >= 2) {
      const prefix2 = normalized.slice(0, 2)
      if (!candidates.includes(prefix2)) {
        candidates.push(prefix2)
      }
    }
  }
  if (defaultScope && !candidates.includes(defaultScope)) {
    candidates.push(defaultScope)
  }
  return candidates
}

export function resolveFallbackRow(rows, scope, familyConfig) {
  const strategy = familyConfig.fallbackStrategy ?? 'app_prefix2_00'
  const defaultScope = familyConfig.defaultScope ?? '00'
  if (!familyConfig.scopeColumn) {
    if (!rows || rows.length === 0) {
      return { hitRow: null, effectiveValue: null, resolvedScope: null, candidates: [] }
    }
    return {
      hitRow: rows[0],
      effectiveValue: rows[0].value ?? null,
      resolvedScope: null,
      candidates: []
    }
  }
  const candidates = candidateScopes(scope, strategy, defaultScope)
  for (const candidate of candidates) {
    const matches = (rows ?? []).filter((row) => String(row.scope ?? '') === candidate)
    if (matches.length > 1) {
      throw new Error(
        `Duplicate parameter rows found for scope=${candidate}, key=${matches[0]?.key ?? ''}`
      )
    }
    if (matches.length === 1) {
      return {
        hitRow: matches[0],
        effectiveValue: matches[0].value ?? null,
        resolvedScope: candidate,
        candidates
      }
    }
  }
  return { hitRow: null, effectiveValue: null, resolvedScope: null, candidates }
}

export function expandTemplate(template, vars) {
  return String(template ?? '').replace(/\$\{(\w+)\}/g, (_, name) =>
    vars[name] !== undefined && vars[name] !== null ? String(vars[name]) : ''
  )
}

export function buildRedisKeysForSpec(spec, familyConfig) {
  const keys = []
  const primary = expandTemplate(familyConfig.redis?.keyTemplate, {
    key: spec.key,
    scope: spec.scope ?? familyConfig.defaultScope ?? '00'
  })
  if (primary) {
    keys.push(primary)
  }
  for (const extra of familyConfig.redis?.extraKeyTemplates ?? []) {
    const expanded = expandTemplate(extra, {
      key: spec.key,
      scope: spec.scope ?? familyConfig.defaultScope ?? '00'
    })
    if (expanded && !keys.includes(expanded)) {
      keys.push(expanded)
    }
  }
  return keys
}

export function deterministicPrimaryKey(scope, key) {
  const digest = crypto
    .createHash('sha256')
    .update(`${scope ?? '00'}|${key}`)
    .digest('hex')
  return `ps${digest.slice(0, 18)}`
}

/**
 * Spring Data Redis (RedisUtil.hSet) serializes Java Strings as JSON strings (e.g. "\"1\"").
 * Normalize JSON-quoted scalar strings before comparing against DB/target values.
 */
export function normalizeRedisCachedValue(raw) {
  if (raw === null || raw === undefined) {
    return null
  }
  const str = String(raw)
  if (str.length >= 2 && str.startsWith('"') && str.endsWith('"')) {
    try {
      const parsed = JSON.parse(str)
      if (
        typeof parsed === 'string' ||
        typeof parsed === 'number' ||
        typeof parsed === 'boolean'
      ) {
        return String(parsed)
      }
    } catch {
      // fall through
    }
  }
  return str
}

/**
 * Zero-dependency RESP2 Redis client over node:net supporting nested arrays and bulk strings.
 */
function encodeRespCommand(args) {
  const parts = [`*${args.length}\r\n`]
  for (const arg of args) {
    const str = String(arg ?? '')
    const byteLen = Buffer.byteLength(str, 'utf8')
    parts.push(`$${byteLen}\r\n${str}\r\n`)
  }
  return Buffer.from(parts.join(''), 'utf8')
}

export function parseRespBuffer(buffer, offset = 0) {
  if (offset >= buffer.length) {
    return null
  }
  const prefix = String.fromCharCode(buffer[offset])
  const lineEnd = buffer.indexOf('\r\n', offset)
  if (lineEnd === -1) {
    return null
  }
  const header = buffer.subarray(offset + 1, lineEnd).toString('utf8')
  const nextOffset = lineEnd + 2

  if (prefix === '+') {
    return { value: header, nextOffset }
  }
  if (prefix === '-') {
    const error = new Error(`Redis error: ${header}`)
    error.isRedisError = true
    return { error, nextOffset }
  }
  if (prefix === ':') {
    return { value: Number.parseInt(header, 10), nextOffset }
  }
  if (prefix === '$') {
    const len = Number.parseInt(header, 10)
    if (len === -1) {
      return { value: null, nextOffset }
    }
    const end = nextOffset + len
    if (buffer.length < end + 2) {
      return null
    }
    const value = buffer.subarray(nextOffset, end).toString('utf8')
    return { value, nextOffset: end + 2 }
  }
  if (prefix === '*') {
    const count = Number.parseInt(header, 10)
    if (count === -1) {
      return { value: null, nextOffset }
    }
    const items = []
    let cursor = nextOffset
    for (let i = 0; i < count; i += 1) {
      const parsed = parseRespBuffer(buffer, cursor)
      if (!parsed) {
        return null
      }
      if (parsed.error) {
        return parsed
      }
      items.push(parsed.value)
      cursor = parsed.nextOffset
    }
    return { value: items, nextOffset: cursor }
  }
  throw new Error(`Unsupported RESP prefix: ${prefix}`)
}

export function createNetRedisAdapter(config) {
  const host = config.host
  const port = Number(config.port || 6379)
  const password = config.password || null
  const db = config.db !== undefined && config.db !== null ? Number(config.db) : null
  const timeoutMs = Number(config.timeoutMs || 5000)

  async function executeCommands(commands) {
    if (!host) {
      throw new Error('REDIS_HOST is not configured for the target environment.')
    }
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host, port })
      let buffer = Buffer.alloc(0)
      const queue = []
      if (password) {
        queue.push({ args: ['AUTH', password], internal: 'auth' })
      }
      if (db !== null && !Number.isNaN(db) && db > 0) {
        queue.push({ args: ['SELECT', String(db)], internal: 'select' })
      }
      for (const cmd of commands) {
        queue.push({ args: cmd, internal: null })
      }

      const responses = []
      let currentIdx = 0
      let settled = false

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          socket.destroy()
          reject(new Error(`Redis request timed out after ${timeoutMs}ms (${host}:${port})`))
        }
      }, timeoutMs)

      function finish(err, result) {
        if (settled) {
          return
        }
        settled = true
        clearTimeout(timer)
        socket.end()
        socket.destroy()
        if (err) {
          reject(err)
        } else {
          resolve(result)
        }
      }

      socket.on('error', (err) => finish(err))
      socket.on('connect', () => {
        if (queue.length === 0) {
          finish(null, [])
          return
        }
        const payload = Buffer.concat(queue.map((item) => encodeRespCommand(item.args)))
        socket.write(payload)
      })
      socket.on('data', (chunk) => {
        buffer = Buffer.concat([buffer, chunk])
        while (currentIdx < queue.length) {
          let parsed
          try {
            parsed = parseRespBuffer(buffer, 0)
          } catch (err) {
            finish(err)
            return
          }
          if (!parsed) {
            break
          }
          buffer = buffer.subarray(parsed.nextOffset)
          const item = queue[currentIdx]
          currentIdx += 1
          if (parsed.error) {
            // If AUTH is sent to a Redis instance without requirepass, tolerate NOAUTH/ERR Client sent AUTH
            if (
              item.internal === 'auth' &&
              /Client sent AUTH, but no password is set|without any password configured/i.test(
                parsed.error.message
              )
            ) {
              continue
            }
            finish(parsed.error)
            return
          }
          if (!item.internal) {
            responses.push(parsed.value)
          }
        }
        if (currentIdx >= queue.length) {
          finish(null, responses)
        }
      })
    })
  }

  return {
    async del(keys) {
      const list = (Array.isArray(keys) ? keys : [keys]).filter(Boolean)
      if (list.length === 0) {
        return 0
      }
      const [res] = await executeCommands([['DEL', ...list]])
      return Number(res ?? 0)
    },
    async hdel(key, fields) {
      const list = (Array.isArray(fields) ? fields : [fields]).filter(Boolean)
      if (!key || list.length === 0) {
        return 0
      }
      const [res] = await executeCommands([['HDEL', key, ...list]])
      return Number(res ?? 0)
    },
    async hgetall(key) {
      const [res] = await executeCommands([['HGETALL', key]])
      const map = {}
      if (Array.isArray(res)) {
        for (let i = 0; i < res.length; i += 2) {
          map[String(res[i])] = res[i + 1] !== null && res[i + 1] !== undefined ? String(res[i + 1]) : null
        }
      }
      return map
    },
    async exists(key) {
      const [res] = await executeCommands([['EXISTS', key]])
      return Number(res ?? 0) > 0
    }
  }
}

function assertSafeIdentifier(identifier, label) {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(String(identifier ?? ''))) {
    throw new Error(`Unsafe SQL identifier for ${label}: ${identifier}`)
  }
  return identifier
}

function runSubprocessWithInput(argv, inputText, env = process.env) {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => (stdout += String(chunk)))
    child.stderr?.on('data', (chunk) => (stderr += String(chunk)))
    child.on('error', (error) =>
      resolve({ ok: false, code: null, stdout, stderr, error: error.message })
    )
    child.on('close', (code) => resolve({ ok: code === 0, code, stdout, stderr, error: null }))
    if (inputText !== null && inputText !== undefined) {
      child.stdin?.write(inputText)
    }
    child.stdin?.end()
  })
}

const PYTHON_PG_WORKER = `
import sys, json

payload = json.loads(sys.stdin.read())
conn_cfg = payload["connection"]
op = payload["operation"]
family = payload["family"]

conn = None
driver = None
try:
    import psycopg2
    driver = "psycopg2"
    conn = psycopg2.connect(
        host=conn_cfg["host"],
        port=int(conn_cfg.get("port") or 5432),
        dbname=conn_cfg["database"],
        user=conn_cfg["user"],
        password=conn_cfg["password"],
        connect_timeout=8
    )
except ImportError:
    import psycopg
    driver = "psycopg"
    conn = psycopg.connect(
        host=conn_cfg["host"],
        port=int(conn_cfg.get("port") or 5432),
        dbname=conn_cfg["database"],
        user=conn_cfg["user"],
        password=conn_cfg["password"],
        connect_timeout=8
    )

schema = family["schema"]
table = family["table"]
pk_col = family["primaryKeyColumn"]
key_col = family["keyColumn"]
scope_col = family.get("scopeColumn")
val_col = family["valueColumn"]
qualified = f"{schema}.{table}"

try:
    cur = conn.cursor()
    if op == "queryRows":
        key = payload["key"]
        if scope_col:
            sql = f"SELECT {pk_col}, {scope_col}, {key_col}, {val_col} FROM {qualified} WHERE {key_col} = %s ORDER BY {scope_col}"
            cur.execute(sql, (key,))
            rows = [
                {"primaryKey": r[0], "scope": r[1], "key": r[2], "value": r[3]}
                for r in cur.fetchall()
            ]
        else:
            sql = f"SELECT {pk_col}, {key_col}, {val_col} FROM {qualified} WHERE {key_col} = %s"
            cur.execute(sql, (key,))
            rows = [
                {"primaryKey": r[0], "scope": None, "key": r[1], "value": r[2]}
                for r in cur.fetchall()
            ]
        print(json.dumps({"ok": True, "driver": driver, "rows": rows}))
    elif op == "updateRow":
        key = payload["key"]
        scope = payload.get("scope")
        value = payload["value"]
        if scope_col:
            sql = f"UPDATE {qualified} SET {val_col} = %s WHERE {scope_col} = %s AND {key_col} = %s"
            cur.execute(sql, (value, scope, key))
        else:
            sql = f"UPDATE {qualified} SET {val_col} = %s WHERE {key_col} = %s"
            cur.execute(sql, (value, key))
        rowcount = cur.rowcount
        conn.commit()
        print(json.dumps({"ok": True, "driver": driver, "rowCount": rowcount}))
    elif op == "insertRow":
        pk = payload["primaryKey"]
        key = payload["key"]
        scope = payload.get("scope") or "00"
        value = payload["value"]
        if scope_col and table == "gy_canshu":
            sql = f"""
                INSERT INTO {qualified}
                ({pk_col}, {scope_col}, {key_col}, canshums, {val_col}, queshengzhi, xitongbz, chuangjiansj, xiugaisj)
                VALUES (%s, %s, %s, %s, %s, %s, 0, now(), now())
            """
            cur.execute(sql, (pk, scope, key, payload.get("description") or key, value, value))
        elif scope_col:
            sql = f"INSERT INTO {qualified} ({pk_col}, {scope_col}, {key_col}, {val_col}) VALUES (%s, %s, %s, %s)"
            cur.execute(sql, (pk, scope, key, value))
        else:
            sql = f"INSERT INTO {qualified} ({pk_col}, {key_col}, {val_col}) VALUES (%s, %s, %s)"
            cur.execute(sql, (pk, key, value))
        rowcount = cur.rowcount
        conn.commit()
        print(json.dumps({"ok": True, "driver": driver, "rowCount": rowcount}))
    elif op == "deleteRow":
        pk = payload.get("primaryKey")
        key = payload["key"]
        scope = payload.get("scope")
        if pk:
            sql = f"DELETE FROM {qualified} WHERE {pk_col} = %s AND {key_col} = %s"
            cur.execute(sql, (pk, key))
        elif scope_col:
            sql = f"DELETE FROM {qualified} WHERE {scope_col} = %s AND {key_col} = %s"
            cur.execute(sql, (scope, key))
        else:
            sql = f"DELETE FROM {qualified} WHERE {key_col} = %s"
            cur.execute(sql, (key,))
        rowcount = cur.rowcount
        conn.commit()
        print(json.dumps({"ok": True, "driver": driver, "rowCount": rowcount}))
    else:
        raise ValueError(f"Unsupported operation: {op}")
finally:
    if conn is not None:
        conn.close()
`

export function createPostgresAdapter(pgConfig) {
  function validateFamilyIdentifiers(familyConfig) {
    assertSafeIdentifier(familyConfig.schema, 'schema')
    assertSafeIdentifier(familyConfig.table, 'table')
    assertSafeIdentifier(familyConfig.primaryKeyColumn, 'primaryKeyColumn')
    assertSafeIdentifier(familyConfig.keyColumn, 'keyColumn')
    if (familyConfig.scopeColumn) {
      assertSafeIdentifier(familyConfig.scopeColumn, 'scopeColumn')
    }
    assertSafeIdentifier(familyConfig.valueColumn, 'valueColumn')
  }

  async function runPgOperation(operation, familyConfig, params) {
    validateFamilyIdentifiers(familyConfig)
    if (!pgConfig?.host || !pgConfig?.user || !pgConfig?.password) {
      throw new Error(
        'PostgreSQL credentials (PGHOST/PGUSER/PGPASSWORD) are missing for the selected environment.'
      )
    }
    const payload = JSON.stringify({
      connection: {
        host: pgConfig.host,
        port: Number(pgConfig.port || 5432),
        database: pgConfig.database || 'df_his',
        user: pgConfig.user,
        password: pgConfig.password
      },
      operation,
      family: familyConfig,
      ...params
    })
    const res = await runSubprocessWithInput(['python3', '-c', PYTHON_PG_WORKER], payload)
    if (!res.ok) {
      throw new Error(
        `PostgreSQL ${operation} failed on ${pgConfig.host}:${pgConfig.port || 5432}/${pgConfig.database || 'df_his'}: ${res.stderr.trim() || res.error || `exit ${res.code}`}`
      )
    }
    return JSON.parse(res.stdout.trim())
  }

  return {
    async queryRows(familyConfig, key) {
      const res = await runPgOperation('queryRows', familyConfig, { key })
      return res.rows ?? []
    },
    async updateRow(familyConfig, { scope, key, value }) {
      const res = await runPgOperation('updateRow', familyConfig, { scope, key, value })
      return Number(res.rowCount ?? 0)
    },
    async insertRow(familyConfig, { primaryKey, scope, key, value, description }) {
      const res = await runPgOperation('insertRow', familyConfig, {
        primaryKey,
        scope,
        key,
        value,
        description
      })
      return Number(res.rowCount ?? 0)
    },
    async deleteRow(familyConfig, { primaryKey, scope, key }) {
      const res = await runPgOperation('deleteRow', familyConfig, { primaryKey, scope, key })
      return Number(res.rowCount ?? 0)
    }
  }
}

export function createInMemoryAdapters(initialState = {}) {
  const tables = new Map()
  const redisHashes = new Map()

  for (const [tableName, rows] of Object.entries(initialState.tables ?? {})) {
    tables.set(
      tableName,
      rows.map((r) => ({ ...r }))
    )
  }
  for (const [redisKey, hashObj] of Object.entries(initialState.redis ?? {})) {
    redisHashes.set(redisKey, { ...hashObj })
  }

  function tableRows(familyConfig) {
    const id = `${familyConfig.schema}.${familyConfig.table}`
    if (!tables.has(id)) {
      tables.set(id, [])
    }
    return tables.get(id)
  }

  const dbAdapter = {
    async queryRows(familyConfig, key) {
      return tableRows(familyConfig)
        .filter((r) => r.key === key)
        .map((r) => ({ ...r }))
    },
    async updateRow(familyConfig, { scope, key, value }) {
      const rows = tableRows(familyConfig)
      let count = 0
      for (const row of rows) {
        const scopeMatches = familyConfig.scopeColumn ? String(row.scope) === String(scope) : true
        if (row.key === key && scopeMatches) {
          row.value = String(value)
          count += 1
        }
      }
      return count
    },
    async insertRow(familyConfig, { primaryKey, scope, key, value }) {
      const rows = tableRows(familyConfig)
      rows.push({
        primaryKey: primaryKey ?? deterministicPrimaryKey(scope, key),
        scope: familyConfig.scopeColumn ? String(scope ?? '00') : null,
        key: String(key),
        value: String(value)
      })
      return 1
    },
    async deleteRow(familyConfig, { primaryKey, scope, key }) {
      const rows = tableRows(familyConfig)
      const before = rows.length
      const remaining = rows.filter((r) => {
        if (primaryKey) {
          return !(r.primaryKey === primaryKey && r.key === key)
        }
        if (familyConfig.scopeColumn) {
          return !(r.scope === scope && r.key === key)
        }
        return r.key !== key
      })
      tables.set(`${familyConfig.schema}.${familyConfig.table}`, remaining)
      return before - remaining.length
    }
  }

  const redisAdapter = {
    async del(keys) {
      const list = Array.isArray(keys) ? keys : [keys]
      let count = 0
      for (const k of list) {
        if (redisHashes.delete(k)) {
          count += 1
        }
      }
      return count
    },
    async hdel(key, fields) {
      const hash = redisHashes.get(key)
      if (!hash) {
        return 0
      }
      let count = 0
      for (const f of Array.isArray(fields) ? fields : [fields]) {
        if (f in hash) {
          delete hash[f]
          count += 1
        }
      }
      if (Object.keys(hash).length === 0) {
        redisHashes.delete(key)
      }
      return count
    },
    async hgetall(key) {
      return { ...(redisHashes.get(key) ?? {}) }
    },
    async exists(key) {
      const hash = redisHashes.get(key)
      return Boolean(hash && Object.keys(hash).length > 0)
    },
    setHashForTest(key, hashObj) {
      redisHashes.set(key, { ...hashObj })
    }
  }

  return { dbAdapter, redisAdapter, tables, redisHashes }
}

export async function probeVerifyApi({ familyConfig, spec, apiBaseUrl, authToken, fetchImpl = fetch }) {
  if (!apiBaseUrl || !familyConfig.verifyApi?.path) {
    return { status: 'skipped_no_api_url', value: null }
  }
  if (!authToken) {
    return { status: 'skipped_no_token', value: null }
  }
  const baseUrl = String(apiBaseUrl).replace(/\/+$/, '')
  const url = new URL(`${baseUrl}${familyConfig.verifyApi.path}`)
  for (const [paramName, tmpl] of Object.entries(familyConfig.verifyApi.queryParams ?? {})) {
    url.searchParams.set(
      paramName,
      expandTemplate(tmpl, {
        scope: spec.scope ?? familyConfig.defaultScope ?? '00',
        key: spec.key,
        defaultValue: spec.defaultValue ?? ''
      })
    )
  }
  const headers = {
    Accept: 'application/json',
    Authorization: authToken.startsWith('Bearer ') ? authToken : `Bearer ${authToken}`,
    token: authToken.replace(/^Bearer\s+/i, '')
  }
  const response = await fetchImpl(url.toString(), {
    method: familyConfig.verifyApi.method ?? 'POST',
    headers,
    signal: AbortSignal.timeout(10000)
  })
  if (response.status === 401 || response.status === 403) {
    return { status: `http_${response.status}_auth_rejected`, value: null }
  }
  if (!response.ok) {
    throw new Error(`Parameter verify API returned HTTP ${response.status} for ${spec.key}`)
  }
  const body = await response.json()
  const value =
    body && typeof body === 'object' && 'returnData' in body ? body.returnData : body
  return {
    status: 'verified',
    value: value !== null && value !== undefined ? String(value) : null
  }
}

export async function inspectParameter({
  familyId = 'gy_canshu',
  familiesConfig,
  spec,
  dbAdapter,
  redisAdapter,
  apiBaseUrl = null,
  authToken = null,
  fetchImpl = fetch
}) {
  const familyConfig = familiesConfig.families[familyId]
  if (!familyConfig) {
    throw new Error(`Unknown parameter family: ${familyId}`)
  }
  const scope = spec.scope ?? familyConfig.defaultScope ?? '00'
  const rows = await dbAdapter.queryRows(familyConfig, spec.key)
  const resolution = resolveFallbackRow(rows, scope, familyConfig)
  const redisKeys = buildRedisKeysForSpec({ ...spec, scope }, familyConfig)
  const redisState = {}
  for (const rKey of redisKeys) {
    redisState[rKey] = await redisAdapter.hgetall(rKey)
  }
  const apiProbe = await probeVerifyApi({
    familyConfig,
    spec: { ...spec, scope },
    apiBaseUrl,
    authToken,
    fetchImpl
  })
  return {
    family: familyId,
    key: spec.key,
    requestedScope: scope,
    resolvedScope: resolution.resolvedScope,
    effectiveDbValue: resolution.effectiveValue,
    candidateScopes: resolution.candidates,
    rows,
    redisKeys,
    redisState,
    apiProbe,
    browserCacheHint: familyConfig.browserCache ?? null
  }
}

export async function verifyParameterState({
  familyId = 'gy_canshu',
  familiesConfig,
  spec,
  dbAdapter,
  redisAdapter,
  apiBaseUrl = null,
  authToken = null,
  requireApiVerify = false,
  fetchImpl = fetch
}) {
  const state = await inspectParameter({
    familyId,
    familiesConfig,
    spec,
    dbAdapter,
    redisAdapter,
    apiBaseUrl,
    authToken,
    fetchImpl
  })
  const expected = spec.value !== undefined && spec.value !== null ? String(spec.value) : null
  const mismatches = []

  if (expected !== null && String(state.effectiveDbValue ?? '') !== expected) {
    mismatches.push(
      `DB effective value mismatch for ${spec.key} (scope=${state.requestedScope}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(state.effectiveDbValue)}`
    )
  }

  // Check every Redis hash field on the parameter key for stale values
  for (const [rKey, hashMap] of Object.entries(state.redisState)) {
    for (const [field, cachedVal] of Object.entries(hashMap)) {
      const normalizedCached = normalizeRedisCachedValue(cachedVal)
      if (expected !== null && String(normalizedCached ?? '') !== expected) {
        mismatches.push(
          `Redis stale cache detected in ${rKey}[${field}]: expected ${JSON.stringify(expected)} (or evicted), got ${JSON.stringify(cachedVal)} (normalized=${JSON.stringify(normalizedCached)})`
        )
      }
    }
  }

  if (requireApiVerify && state.apiProbe.status !== 'verified') {
    mismatches.push(
      `API verification was required for ${spec.key} but status was ${state.apiProbe.status}`
    )
  }
  if (
    state.apiProbe.status === 'verified' &&
    expected !== null &&
    String(state.apiProbe.value ?? '') !== expected
  ) {
    mismatches.push(
      `API returnData mismatch for ${spec.key}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(state.apiProbe.value)}`
    )
  }

  return {
    ok: mismatches.length === 0,
    mismatches,
    state
  }
}

export async function snapshotParameters({
  specs,
  familiesConfig,
  dbAdapter,
  redisAdapter,
  snapshotFile,
  environmentId = null
}) {
  let existingSnapshot = null
  if (snapshotFile && existsSync(snapshotFile)) {
    try {
      existingSnapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'))
    } catch {
      existingSnapshot = null
    }
  }

  const items = []
  for (const spec of specs) {
    const familyId = spec.family ?? familiesConfig.defaultFamily ?? 'gy_canshu'
    const familyConfig = familiesConfig.families[familyId]
    if (!familyConfig) {
      throw new Error(`Unknown parameter family: ${familyId}`)
    }
    const scope = spec.scope ?? familyConfig.defaultScope ?? '00'
    // Preserve baseline entry if already snapshotted and not yet restored
    const prior = (existingSnapshot?.items ?? []).find(
      (item) =>
        item.family === familyId &&
        item.key === spec.key &&
        String(item.requestedScope ?? '') === String(scope) &&
        !existingSnapshot?.restoredAt
    )
    if (prior) {
      items.push(prior)
      continue
    }

    const inspection = await inspectParameter({
      familyId,
      familiesConfig,
      spec: { ...spec, scope },
      dbAdapter,
      redisAdapter
    })
    items.push({
      family: familyId,
      key: spec.key,
      requestedScope: scope,
      resolvedScope: inspection.resolvedScope,
      existed: inspection.rows.length > 0,
      beforeEffectiveValue: inspection.effectiveDbValue,
      beforeRows: inspection.rows,
      beforeRedisState: inspection.redisState,
      insertedRow: null
    })
  }

  const snapshot = {
    schemaVersion: 1,
    environmentId,
    createdAt: existingSnapshot?.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    restoredAt: null,
    verifiedRestore: false,
    items
  }

  if (snapshotFile) {
    await mkdir(path.dirname(path.resolve(snapshotFile)), { recursive: true })
    await writeFile(path.resolve(snapshotFile), `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
  }
  return snapshot
}

export async function applyParamSpecs({
  specs,
  familiesConfig,
  dbAdapter,
  redisAdapter,
  snapshotFile,
  environmentId = null,
  allowInsert = false,
  apiBaseUrl = null,
  authToken = null,
  requireApiVerify = false,
  fetchImpl = fetch
}) {
  if (!snapshotFile) {
    throw new Error('applyParamSpecs requires a --snapshot-file path to guarantee rollback safety.')
  }
  const snapshot = await snapshotParameters({
    specs,
    familiesConfig,
    dbAdapter,
    redisAdapter,
    snapshotFile,
    environmentId
  })

  const applied = []
  for (const spec of specs) {
    if (spec.value === undefined || spec.value === null) {
      throw new Error(`Parameter spec for ${spec.key} is missing target value.`)
    }
    const familyId = spec.family ?? familiesConfig.defaultFamily ?? 'gy_canshu'
    const familyConfig = familiesConfig.families[familyId]
    const requestedScope = spec.scope ?? familyConfig.defaultScope ?? '00'
    const snapshotItem = snapshot.items.find(
      (i) =>
        i.family === familyId &&
        i.key === spec.key &&
        String(i.requestedScope ?? '') === String(requestedScope)
    )

    const currentRows = await dbAdapter.queryRows(familyConfig, spec.key)
    const resolution = resolveFallbackRow(currentRows, requestedScope, familyConfig)

    let mutatedScope = null
    let mutationType = null
    if (resolution.hitRow && (!spec.forceScope || resolution.resolvedScope === requestedScope)) {
      mutatedScope = resolution.resolvedScope
      const count = await dbAdapter.updateRow(familyConfig, {
        scope: mutatedScope,
        key: spec.key,
        value: String(spec.value)
      })
      if (count === 0) {
        throw new Error(`Failed to update row for ${spec.key} (scope=${mutatedScope})`)
      }
      mutationType = 'update'
    } else if (allowInsert || spec.allowInsert) {
      mutatedScope = requestedScope
      const primaryKey = deterministicPrimaryKey(mutatedScope, spec.key)
      await dbAdapter.insertRow(familyConfig, {
        primaryKey,
        scope: mutatedScope,
        key: spec.key,
        value: String(spec.value),
        description: spec.description ?? spec.key
      })
      if (snapshotItem && !snapshotItem.insertedRow) {
        snapshotItem.insertedRow = {
          primaryKey,
          scope: mutatedScope,
          key: spec.key
        }
      }
      mutationType = 'insert'
    } else {
      throw new Error(
        `Parameter ${spec.key} does not exist in ${familyConfig.schema}.${familyConfig.table} for candidate scopes [${resolution.candidates.join(', ')}]. Pass --allow-insert to seed a temporary row.`
      )
    }

    // Evict Redis full key so all cached application scopes (00, prefix2, hospitalCode) are invalidated
    const redisKeys = buildRedisKeysForSpec({ ...spec, scope: requestedScope }, familyConfig)
    const evictedCount = await redisAdapter.del(redisKeys)

    // Verify consistency immediately after mutation + cache eviction
    const verification = await verifyParameterState({
      familyId,
      familiesConfig,
      spec: { ...spec, scope: requestedScope },
      dbAdapter,
      redisAdapter,
      apiBaseUrl,
      authToken,
      requireApiVerify,
      fetchImpl
    })
    if (!verification.ok) {
      throw new Error(
        `Parameter verification failed after apply for ${spec.key}: ${verification.mismatches.join('; ')}`
      )
    }

    applied.push({
      family: familyId,
      key: spec.key,
      requestedScope,
      mutatedScope,
      mutationType,
      beforeValue: snapshotItem?.beforeEffectiveValue ?? null,
      afterValue: String(spec.value),
      redisKeysEvicted: redisKeys,
      redisDeletedCount: evictedCount,
      apiVerifyStatus: verification.state.apiProbe.status,
      browserCacheHint: familyConfig.browserCache ?? null,
      verified: true
    })
  }

  snapshot.updatedAt = new Date().toISOString()
  await writeFile(path.resolve(snapshotFile), `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')

  return {
    ok: true,
    action: 'apply',
    environmentId,
    snapshotFile: path.resolve(snapshotFile),
    applied
  }
}

export async function restoreParamSnapshot({
  snapshotFile,
  familiesConfig,
  dbAdapter,
  redisAdapter,
  apiBaseUrl = null,
  authToken = null,
  fetchImpl = fetch
}) {
  const resolvedPath = path.resolve(snapshotFile)
  if (!existsSync(resolvedPath)) {
    throw new Error(`Snapshot file does not exist: ${resolvedPath}`)
  }
  const snapshot = JSON.parse(readFileSync(resolvedPath, 'utf8'))
  const restored = []

  for (const item of snapshot.items ?? []) {
    const familyId = item.family ?? familiesConfig.defaultFamily ?? 'gy_canshu'
    const familyConfig = familiesConfig.families[familyId]
    if (!familyConfig) {
      throw new Error(`Unknown parameter family in snapshot: ${familyId}`)
    }

    if (item.insertedRow) {
      await dbAdapter.deleteRow(familyConfig, {
        primaryKey: item.insertedRow.primaryKey,
        scope: item.insertedRow.scope,
        key: item.key
      })
    }

    for (const row of item.beforeRows ?? []) {
      await dbAdapter.updateRow(familyConfig, {
        scope: row.scope,
        key: row.key,
        value: row.value
      })
    }

    const redisKeys = buildRedisKeysForSpec(
      { key: item.key, scope: item.requestedScope },
      familyConfig
    )
    const evictedCount = await redisAdapter.del(redisKeys)

    const verification = await verifyParameterState({
      familyId,
      familiesConfig,
      spec: {
        key: item.key,
        scope: item.requestedScope,
        value: item.beforeEffectiveValue
      },
      dbAdapter,
      redisAdapter,
      apiBaseUrl,
      authToken,
      fetchImpl
    })
    if (!verification.ok) {
      throw new Error(
        `Parameter restore verification failed for ${item.key}: ${verification.mismatches.join('; ')}`
      )
    }

    restored.push({
      family: familyId,
      key: item.key,
      requestedScope: item.requestedScope,
      restoredEffectiveValue: item.beforeEffectiveValue,
      deletedTemporaryRow: Boolean(item.insertedRow),
      redisKeysEvicted: redisKeys,
      redisDeletedCount: evictedCount,
      verified: true
    })
  }

  snapshot.restoredAt = new Date().toISOString()
  snapshot.verifiedRestore = true
  await writeFile(resolvedPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')

  return {
    ok: true,
    action: 'restore',
    environmentId: snapshot.environmentId ?? null,
    snapshotFile: resolvedPath,
    restored
  }
}

export function resolveEnvironmentConnection(options = {}, env = process.env) {
  const catalogPath = options.catalog ?? env.HIS_WORKFLOW_CATALOG ?? DEFAULT_CATALOG_PATH
  let catalogEnv = null
  let environmentId = options.environment ?? null
  if (existsSync(catalogPath) && options.environment) {
    const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
    const normalized = String(options.environment).trim().toLowerCase()
    const matches = Object.entries(catalog.environments ?? {}).filter(([id, entry]) =>
      [id, ...(entry.aliases ?? [])].some((a) => String(a).trim().toLowerCase() === normalized)
    )
    if (matches.length === 1) {
      environmentId = matches[0][0]
      catalogEnv = matches[0][1]
    }
  }

  const vars = { ...(catalogEnv?.variables ?? {}), ...env }
  const defaultRedis = environmentId ? ENVIRONMENT_DEFAULT_REDIS[environmentId] : null

  const pgConfig = {
    host: options.pgHost ?? vars.PGHOST ?? null,
    port: Number(options.pgPort ?? vars.PGPORT ?? 5432),
    database: options.pgDatabase ?? vars.PGDATABASE ?? 'df_his',
    user: options.pgUser ?? vars.PGUSER ?? 'df_zhushuju',
    password: vars.PGPASSWORD ?? null
  }

  const redisConfig = {
    host: options.redisHost ?? vars.REDIS_HOST ?? defaultRedis?.host ?? pgConfig.host ?? null,
    port: Number(options.redisPort ?? vars.REDIS_PORT ?? defaultRedis?.port ?? 6379),
    password: vars.REDIS_PASSWORD ?? null,
    db: options.redisDb ?? vars.REDIS_DB ?? 0
  }

  return {
    environmentId: environmentId ?? 'custom',
    pgConfig,
    redisConfig,
    apiBaseUrl: options.apiBaseUrl ?? vars.HIS_API_BASE_URL ?? null,
    authToken: vars.HIS_AUTH_TOKEN ?? null
  }
}

export function parseParamSpecs(options) {
  const specs = []
  if (options.specFile) {
    const raw = JSON.parse(readFileSync(path.resolve(options.specFile), 'utf8'))
    const list = Array.isArray(raw) ? raw : raw.parameters ?? raw.specs ?? []
    for (const item of list) {
      specs.push({
        family: item.family ?? options.family ?? 'gy_canshu',
        key: item.key ?? item.canShuId,
        scope: item.scope ?? item.yingYongId ?? options.yingYongId ?? '00',
        value: item.value ?? item.canShuZhi,
        allowInsert: Boolean(item.allowInsert ?? options.allowInsert),
        forceScope: Boolean(item.forceScope ?? options.forceScope)
      })
    }
  }
  const rawParams = Array.isArray(options.param)
    ? options.param
    : options.param
      ? [options.param]
      : []
  for (const token of rawParams) {
    const eqIndex = String(token).indexOf('=')
    const keyPart = eqIndex >= 0 ? String(token).slice(0, eqIndex) : String(token)
    const valPart = eqIndex >= 0 ? String(token).slice(eqIndex + 1) : null
    // Support optional scope prefix: <yingYongId>:<canShuId>=<value>
    const colonIndex = keyPart.indexOf(':')
    const scope =
      colonIndex >= 0 ? keyPart.slice(0, colonIndex) : options.yingYongId ?? '00'
    const key = colonIndex >= 0 ? keyPart.slice(colonIndex + 1) : keyPart
    specs.push({
      family: options.family ?? 'gy_canshu',
      key,
      scope,
      value: valPart,
      allowInsert: Boolean(options.allowInsert),
      forceScope: Boolean(options.forceScope)
    })
  }
  return specs
}

export async function selftest() {
  const familiesConfig = loadParameterFamilies()
  if (!familiesConfig.families.gy_canshu) {
    throw new Error('Default gy_canshu parameter family is missing.')
  }

  // Test RESP2 parser on nested arrays, bulk strings, integers, and nulls
  const nestedResp = Buffer.from('*2\r\n$1\r\n0\r\n*2\r\n$19\r\nGONGYONG:CANSHUXX:A\r\n$-1\r\n', 'utf8')
  const parsedResp = parseRespBuffer(nestedResp)
  if (
    !parsedResp ||
    parsedResp.value[0] !== '0' ||
    parsedResp.value[1][0] !== 'GONGYONG:CANSHUXX:A' ||
    parsedResp.value[1][1] !== null
  ) {
    throw new Error('RESP2 nested array parser selftest failed.')
  }

  // Test full snapshot -> apply -> stale cache eviction -> idempotent re-apply -> restore lifecycle
  const tempDir = await mkdtemp(path.join(tmpdir(), 'his-param-consistency-'))
  const snapshotFile = path.join(tempDir, 'param-snapshot.json')
  try {
    const { dbAdapter, redisAdapter } = createInMemoryAdapters({
      tables: {
        'df_zhushuju.gy_canshu': [
          {
            primaryKey: 'pk001',
            scope: '00',
            key: '门诊病历_启用医嘱与诊断绑定模式',
            value: '0'
          }
        ]
      },
      redis: {
        'GONGYONG:CANSHUXX:门诊病历_启用医嘱与诊断绑定模式': {
          '00': '0',
          '04': '0',
          '040101': '0'
        }
      }
    })

    // 1. Apply value='1' when queried from hospital scope '040101' (which falls back to '00' in DB)
    const applyRes = await applyParamSpecs({
      specs: [
        {
          family: 'gy_canshu',
          key: '门诊病历_启用医嘱与诊断绑定模式',
          scope: '040101',
          value: '1'
        }
      ],
      familiesConfig,
      dbAdapter,
      redisAdapter,
      snapshotFile,
      environmentId: 'selftest-env'
    })
    if (!applyRes.ok || applyRes.applied[0].mutatedScope !== '00') {
      throw new Error('Fallback scope mutation resolution failed in selftest.')
    }

    // Confirm Redis stale field '040101' was evicted via full key DEL
    const hashAfterApply = await redisAdapter.hgetall(
      'GONGYONG:CANSHUXX:门诊病历_启用医嘱与诊断绑定模式'
    )
    if (Object.keys(hashAfterApply).length !== 0) {
      throw new Error('Redis full-key eviction failed to clear hospital-code hash field.')
    }

    // 2. Simulate JSON-quoted matching cache (Spring Data Redis format "\"1\"") -> must pass
    redisAdapter.setHashForTest('GONGYONG:CANSHUXX:门诊病历_启用医嘱与诊断绑定模式', {
      '040101': '"1"'
    })
    const quotedMatchVerify = await verifyParameterState({
      familyId: 'gy_canshu',
      familiesConfig,
      spec: {
        key: '门诊病历_启用医嘱与诊断绑定模式',
        scope: '040101',
        value: '1'
      },
      dbAdapter,
      redisAdapter
    })
    if (!quotedMatchVerify.ok) {
      throw new Error('verifyParameterState must accept Spring JSON-quoted matching Redis values.')
    }

    // 3. Simulate stale cache corruption ("\"0\"") and confirm verifyParameterState fails closed
    redisAdapter.setHashForTest('GONGYONG:CANSHUXX:门诊病历_启用医嘱与诊断绑定模式', {
      '040101': '"0"'
    })
    const staleVerify = await verifyParameterState({
      familyId: 'gy_canshu',
      familiesConfig,
      spec: {
        key: '门诊病历_启用医嘱与诊断绑定模式',
        scope: '040101',
        value: '1'
      },
      dbAdapter,
      redisAdapter
    })
    if (staleVerify.ok) {
      throw new Error('verifyParameterState must fail when stale Redis hash field exists.')
    }

    // 3. Re-apply value='2' on the same snapshotFile and verify original baseline ('0') is preserved
    await applyParamSpecs({
      specs: [
        {
          family: 'gy_canshu',
          key: '门诊病历_启用医嘱与诊断绑定模式',
          scope: '040101',
          value: '2'
        }
      ],
      familiesConfig,
      dbAdapter,
      redisAdapter,
      snapshotFile,
      environmentId: 'selftest-env'
    })

    // 4. Restore snapshot and confirm DB returns to '0' and Redis is clean
    const restoreRes = await restoreParamSnapshot({
      snapshotFile,
      familiesConfig,
      dbAdapter,
      redisAdapter
    })
    if (!restoreRes.ok || restoreRes.restored[0].restoredEffectiveValue !== '0') {
      throw new Error('Snapshot restore failed to recover original baseline value "0".')
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true })
  }

  return {
    ok: true,
    action: 'selftest',
    summary:
      'Parameter families, RESP2 nested parser, fallback resolution, full-key Redis eviction, stale-cache fail-closed gate, and snapshot/restore passed.'
  }
}

function parseCliArgs(argv) {
  const options = { _: [], param: [] }
  const booleanFlags = new Set([
    'json',
    'allowInsert',
    'forceScope',
    'requireApiVerify',
    'allowMutations'
  ])
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      options._.push(arg)
      continue
    }
    const key = arg.slice(2).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())
    if (booleanFlags.has(key)) {
      options[key] = true
    } else if (key === 'param') {
      options.param.push(argv[++i])
    } else {
      options[key] = argv[++i]
    }
  }
  return options
}

async function main() {
  const options = parseCliArgs(process.argv.slice(2))
  const action = options._[0] ?? 'selftest'

  if (action === 'selftest') {
    const result = await selftest()
    if (options.json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(result.summary)
    }
    return
  }

  const familiesConfig = loadParameterFamilies(options.familiesFile ?? DEFAULT_FAMILIES_PATH)
  const conn = resolveEnvironmentConnection(options)
  const dbAdapter = createPostgresAdapter(conn.pgConfig)
  const redisAdapter = createNetRedisAdapter(conn.redisConfig)
  const specs = parseParamSpecs(options)

  if (action === 'inspect') {
    if (specs.length === 0) {
      throw new Error('inspect requires at least one --param <canShuId> or --spec-file.')
    }
    const results = []
    for (const spec of specs) {
      results.push(
        await inspectParameter({
          familyId: spec.family,
          familiesConfig,
          spec,
          dbAdapter,
          redisAdapter,
          apiBaseUrl: conn.apiBaseUrl,
          authToken: conn.authToken
        })
      )
    }
    console.log(JSON.stringify({ ok: true, action: 'inspect', environmentId: conn.environmentId, results }, null, 2))
    return
  }

  if (action === 'verify') {
    if (specs.length === 0) {
      throw new Error('verify requires at least one --param <canShuId>=<expectedValue> or --spec-file.')
    }
    const results = []
    let allOk = true
    for (const spec of specs) {
      const check = await verifyParameterState({
        familyId: spec.family,
        familiesConfig,
        spec,
        dbAdapter,
        redisAdapter,
        apiBaseUrl: conn.apiBaseUrl,
        authToken: conn.authToken,
        requireApiVerify: Boolean(options.requireApiVerify)
      })
      if (!check.ok) {
        allOk = false
      }
      results.push(check)
    }
    const payload = { ok: allOk, action: 'verify', environmentId: conn.environmentId, results }
    console.log(JSON.stringify(payload, null, 2))
    if (!allOk) {
      process.exitCode = 1
    }
    return
  }

  if (action === 'snapshot') {
    if (!options.snapshotFile) {
      throw new Error('snapshot requires --snapshot-file <path>.')
    }
    const snapshot = await snapshotParameters({
      specs,
      familiesConfig,
      dbAdapter,
      redisAdapter,
      snapshotFile: options.snapshotFile,
      environmentId: conn.environmentId
    })
    console.log(JSON.stringify({ ok: true, action: 'snapshot', snapshotFile: path.resolve(options.snapshotFile), snapshot }, null, 2))
    return
  }

  if (action === 'apply') {
    if (!options.allowMutations) {
      throw new Error('Parameter mutation requires --allow-mutations.')
    }
    const res = await applyParamSpecs({
      specs,
      familiesConfig,
      dbAdapter,
      redisAdapter,
      snapshotFile: options.snapshotFile,
      environmentId: conn.environmentId,
      allowInsert: Boolean(options.allowInsert),
      apiBaseUrl: conn.apiBaseUrl,
      authToken: conn.authToken,
      requireApiVerify: Boolean(options.requireApiVerify)
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (action === 'restore') {
    if (!options.allowMutations) {
      throw new Error('Parameter restore requires --allow-mutations.')
    }
    if (!options.snapshotFile) {
      throw new Error('restore requires --snapshot-file <path>.')
    }
    const res = await restoreParamSnapshot({
      snapshotFile: options.snapshotFile,
      familiesConfig,
      dbAdapter,
      redisAdapter,
      apiBaseUrl: conn.apiBaseUrl,
      authToken: conn.authToken
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  throw new Error(`Unknown action: ${action}. Supported: selftest, inspect, verify, snapshot, apply, restore.`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  })
}
