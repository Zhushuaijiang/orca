#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { triggerAndWaitForJenkins } from './his-jenkins-client.mjs'
import { runDfHisUiSandboxGate } from './dfhis-ui-sandbox-gate.mjs'
import { detectVerifyCommands, resolveProjectRuntime } from './his-project-runtime.mjs'
import {
  executeWorkflow,
  workflowStatePath
} from './his-workflow-orchestrator.mjs'
import {
  assertWorkflowRunIdentity,
  createWorkflowRun,
  loadWorkflowRun,
  resetFailedStagesForResume,
  resetInterruptedAttempts,
  saveWorkflowRun,
  workflowStage
} from './his-workflow-run-state.mjs'
import {
  applyParamSpecs,
  createNetRedisAdapter,
  createPostgresAdapter,
  inspectParameter,
  loadParameterFamilies,
  parseParamSpecs,
  resolveEnvironmentConnection,
  restoreParamSnapshot,
  selftest as paramConsistencySelftest,
  verifyParameterState
} from '../../dfhis-company-environment/scripts/his-param-consistency.mjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const DEFAULT_BUNDLED_CATALOG = path.resolve(__dirname, '../references/company-environments.json')

const READ_ONLY_SQL_START = /^(?:\s|--[^\n]*\n)*(select|with|show|describe|explain)\b/i
const SQL_MUTATION =
  /\b(insert|update|delete|merge|alter|drop|truncate|create|grant|revoke|call|execute)\b/i

function isReadOnlySql(sql) {
  return READ_ONLY_SQL_START.test(sql) && !SQL_MUTATION.test(sql.replace(/--[^\n]*/g, ''))
}

function parseArgs(argv) {
  const options = { _: [], param: [], sqlFile: [] }
  const booleanFlags = new Set([
    'json',
    'allowMutations',
    'allowUiMutations',
    'allowParamInsert',
    'forceScope',
    'requireApiVerify',
    'resume',
    'allowUnverifiedJenkinsBranch',
    'changedOnly',
    'releaseFile'
  ])
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index]
    if (!value.startsWith('--')) {
      options._.push(value)
      continue
    }
    const key = value.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())
    if (booleanFlags.has(key)) {
      options[key] = true
    } else if (key === 'param') {
      options.param.push(argv[++index])
    } else if (key === 'sqlFile') {
      options.sqlFile.push(argv[++index])
    } else {
      options[key] = argv[++index]
    }
  }
  return options
}

function loadCatalog(filePath) {
  const target = filePath ?? (existsSync(DEFAULT_BUNDLED_CATALOG) ? DEFAULT_BUNDLED_CATALOG : null)
  if (!target) {return { schemaVersion: 1, services: {} }}
  const catalog = JSON.parse(readFileSync(path.resolve(target), 'utf8'))
  if (catalog?.schemaVersion !== 1 || !catalog.services || typeof catalog.services !== 'object') {
    throw new Error('HIS workflow catalog must use schemaVersion 1 and contain services.')
  }
  return catalog
}

function selectService(catalog, serviceId, repo) {
  if (serviceId) {
    if (!catalog.services[serviceId]) {throw new Error(`Service ${serviceId} is not in the catalog.`)}
    return { id: serviceId, ...catalog.services[serviceId] }
  }
  const repoName = path.basename(repo).toLowerCase()
  const matches = Object.entries(catalog.services).filter(([, service]) =>
    (service.repoNames ?? []).some((name) => String(name).toLowerCase() === repoName)
  )
  if (matches.length === 1) {return { id: matches[0][0], ...matches[0][1] }}
  return null
}

function selectEnvironment(catalog, selector) {
  if (!selector) {return null}
  const normalized = String(selector).trim().toLowerCase()
  const matches = Object.entries(catalog.environments ?? {}).filter(([id, environment]) =>
    [id, ...(environment.aliases ?? [])].some(
      (name) => String(name).trim().toLowerCase() === normalized
    )
  )
  if (matches.length !== 1)
    {throw new Error(`Environment ${selector} is not uniquely mapped in the catalog.`)}
  return { id: matches[0][0], ...matches[0][1] }
}

function bindServiceEnvironment(service, environment) {
  if (!service || !environment) {return service}
  const binding = service.environments?.[environment.id]
  if (!binding) {return service}
  return { ...service, ...binding, jenkins: { ...service.jenkins, ...binding.jenkins } }
}

function commandText(argv) {
  return argv
    .map((value) => (/^[\w./:=@-]+$/.test(value) ? value : JSON.stringify(value)))
    .join(' ')
}

function runCommand(argv, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(argv[0], argv.slice(1), {
      cwd: options.cwd,
      env: options.env,
      stdio: options.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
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
  })
}

function selectedEnv(runtime, environment) {
  const env = { ...environment?.variables, ...process.env }
  if (runtime.nodeBinPath) {env.PATH = `${runtime.nodeBinPath}${path.delimiter}${env.PATH ?? ''}`}
  return env
}

function uiReviewScriptPath() {
  return path.resolve(__dirname, '../../ui-spec-review/scripts/ui-spec-review.mjs')
}

function paramConsistencyScriptPath() {
  return path.resolve(__dirname, '../../dfhis-company-environment/scripts/his-param-consistency.mjs')
}

function dataChangeCheckerScriptPath() {
  return path.resolve(__dirname, '../../dfhis-data-change-sql/scripts/check_data_change.py')
}

async function collectRequirementSqlFiles(context) {
  const found = new Set()
  for (const explicitFile of context.options.sqlFile ?? []) {
    if (explicitFile) {
      found.add(path.resolve(explicitFile))
    }
  }
  const reqDir = context.options.requirementDir ?? process.env.YUNXIAO_REQUIREMENT_DIR
  if (reqDir) {
    const sqlDir = path.join(path.resolve(reqDir), 'sql')
    if (existsSync(sqlDir)) {
      for (const entry of readdirSync(sqlDir, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.toLowerCase().endsWith('.sql')) {
          found.add(path.join(sqlDir, entry.name))
        }
      }
    }
  }
  if (existsSync(context.repo)) {
    const st = await runCommand(['git', 'status', '--porcelain', '--untracked-files=all'], {
      cwd: context.repo,
      env: process.env,
      capture: true
    })
    if (st.ok) {
      for (const rawLine of st.stdout.split(/\r?\n/)) {
        if (rawLine.length < 4) {continue}
        const statusCode = rawLine.slice(0, 2)
        if (statusCode.includes('D')) {continue}
        let relPath = rawLine.slice(3).trim()
        if (relPath.includes(' -> ')) {relPath = relPath.split(' -> ').pop().trim()}
        relPath = relPath.replace(/^"|"$/g, '')
        if (relPath.toLowerCase().endsWith('.sql')) {
          const abs = path.resolve(context.repo, relPath)
          if (existsSync(abs)) {found.add(abs)}
        }
      }
    }
    const branch = await gitBranch(context.repo)
    if (/^(?:feature|hotfix)-/i.test(branch)) {
      const committed = await runCommand(
        ['git', 'show', '--pretty=', '--name-only', '--diff-filter=AM', 'HEAD'],
        { cwd: context.repo, env: process.env, capture: true }
      )
      if (committed.ok) {
        for (const relPath of committed.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          if (relPath.toLowerCase().endsWith('.sql')) {
            const abs = path.resolve(context.repo, relPath)
            if (existsSync(abs)) {found.add(abs)}
          }
        }
      }
    }
  }
  return [...found].sort()
}

async function runSqlReleaseGate(context, { requireAtLeastOne = false } = {}) {
  const files = await collectRequirementSqlFiles(context)
  if (files.length === 0) {
    if (requireAtLeastOne) {
      throw new Error(
        'sql-gate found no .sql files; pass --sql-file <path>, --requirement-dir <dir>, or run in a worktree with modified .sql files.'
      )
    }
    return []
  }
  const checker = dataChangeCheckerScriptPath()
  if (!existsSync(checker)) {
    throw new Error(`SQL release rules gate script is missing: ${checker}`)
  }
  const argv = ['python3', '-I', checker]
  if (context.options.releaseFile) {argv.push('--release-file')}
  for (const f of files) {
    argv.push('--file', f)
  }
  const res = await runCommand(argv, { cwd: context.repo, env: process.env, capture: true })
  if (!res.ok) {
    const detail = (res.stdout || res.stderr || res.error || `exit ${res.code}`).trim()
    throw new Error(
      `SQL release rules gate (sql-release-developer-rules.md 1.1~6.4) blocked: ${detail}`
    )
  }
  context.sqlGateCheckedFiles = files
  return [
    evidence(
      'database',
      'pass',
      `SQL release rules gate (1.1~6.4) passed (${files.length} SQL file(s): ${files.map((f) => path.basename(f)).join(', ')}).`,
      commandText(argv),
      files[0]
    )
  ]
}

function evidence(type, result, summary, command = null, artifactPath = null) {
  return {
    id: `VE-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    type,
    result,
    summary,
    command,
    artifactPath,
    collectedAt: Date.now()
  }
}

async function commandEvidence(argv, repo, runtime, type, summary, environment = null) {
  const result = await runCommand(argv, {
    cwd: repo,
    env: selectedEnv(runtime, environment),
    capture: true
  })
  if (!result.ok)
    {throw new Error(
      `${summary} failed (${commandText(argv)}): ${result.stderr.trim() || result.error || `exit ${result.code}`}`
    )}
  return evidence(type, 'pass', summary, commandText(argv))
}

async function gitBranch(repo) {
  const result = await runCommand(['git', 'branch', '--show-current'], {
    cwd: repo,
    env: process.env,
    capture: true
  })
  return result.ok ? result.stdout.trim() : ''
}

async function gitHead(repo) {
  const result = await runCommand(['git', 'rev-parse', 'HEAD'], {
    cwd: repo,
    env: process.env,
    capture: true
  })
  return result.ok ? result.stdout.trim() : null
}

async function doctor(context) {
  if (!existsSync(context.repo)) {throw new Error(`Repository does not exist: ${context.repo}`)}
  const results = []
  const git = await runCommand(['git', 'status', '--short', '--branch'], {
    cwd: context.repo,
    env: process.env,
    capture: true
  })
  if (!git.ok) {throw new Error(`Git status failed: ${git.stderr.trim() || git.error}`)}
  results.push(
    evidence('command', 'pass', 'Git repository state inspected.', 'git status --short --branch')
  )
  if (context.runtime.nodeMajor) {
    const node = await runCommand(['node', '--version'], {
      cwd: context.repo,
      env: selectedEnv(context.runtime, context.environment),
      capture: true
    })
    if (!node.ok) {throw new Error(`Node ${context.runtime.nodeMajor} is required but unavailable.`)}
    const actualMajor = Number.parseInt(node.stdout.trim().replace(/^v/, '').split('.')[0], 10)
    if (actualMajor !== context.runtime.nodeMajor)
      {throw new Error(`Expected Node ${context.runtime.nodeMajor}, got ${node.stdout.trim()}.`)}
    results.push(
      evidence(
        'runtime',
        'pass',
        `Node ${node.stdout.trim()} selected from ${context.runtime.nodeSource}.`,
        'node --version'
      )
    )
  }
  return results
}

async function verify(context) {
  const results = await runSqlReleaseGate(context)
  const commands =
    context.service?.verifyCommands ?? detectVerifyCommands(context.repo, context.runtime)
  if (commands.length === 0) {throw new Error('No verification command was detected or configured.')}
  for (const argv of commands) {
    const command = commandText(argv)
    const type = /\b(?:e2e|playwright|cypress|cy:run|test:e2e|test:playwright|screenshot|visual)\b/i.test(command)
      ? 'e2e'
      : argv.includes('build')
        ? 'build'
        : 'passing_test'
    results.push(
      await commandEvidence(
        argv,
        context.repo,
        context.runtime,
        type,
        'Local project verification passed.',
        context.environment
      )
    )
  }
  return results
}

async function uiReview(context) {
  const scanner = uiReviewScriptPath()
  if (!existsSync(scanner)) {
    throw new Error(`UI spec review scanner is missing: ${scanner}`)
  }
  const argv = ['node', scanner, '--repo', context.repo, '--json']
  if (context.options.changedOnly) {argv.push('--changed-only')}
  const result = await runCommand(argv, { cwd: context.repo, env: process.env, capture: true })
  let report = null
  if (result.stdout) {
    try {report = JSON.parse(result.stdout)} catch {report = null}
  }
  if (!report) {
    throw new Error(
      `UI spec review failed to run (${commandText(argv)}): ${result.stderr.trim() || result.error || `exit ${result.code}`}`
    )
  }
  const violationCount = report.violations?.length ?? 0
  if (violationCount > 0) {
    const first = report.violations[0]
    throw new Error(
      `UI spec review gate blocked: ${violationCount} violation(s), e.g. [规范 ${first.specId}/${first.category}] ${first.file}:${first.line} ${first.detail}`
    )
  }
  return [
    evidence(
      'ui',
      'pass',
      `UI spec review passed (${report.scannedFiles ?? 0} files scanned).`,
      commandText(argv)
    )
  ]
}

async function uiE2eSandbox(context) {
  const result = await runDfHisUiSandboxGate(context)
  return [
    evidence(
      'e2e',
      'pass',
      `DFHIS UI verification passed in the ${result.backend} Docker sandbox (${result.image}).`,
      'dfhis-ui-test-delivery run_container_ui_test.py',
      result.manifestPath
    )
  ]
}

async function database(context) {
  const checks = context.service?.databaseChecks ?? context.environment?.databaseChecks ?? []
  if (checks.length === 0)
    {throw new Error('No read-only database checks are configured for this service.')}
  const results = []
  for (const check of checks) {
    if (!isReadOnlySql(check.sql ?? ''))
      {throw new Error(`Database check ${check.name ?? '<unnamed>'} is not read-only.`)}
    const environment = selectedEnv(context.runtime, context.environment)
    const missing = (check.requiredEnv ?? []).filter((name) => !environment[name])
    if (missing.length > 0)
      {throw new Error(
        `Database check ${check.name} is missing environment variables: ${missing.join(', ')}.`
      )}
    const argv = await databaseCommand(check, environment, context.repo)
    await commandEvidence(
      argv,
      context.repo,
      context.runtime,
      'database',
      `Database check passed: ${check.name}.`,
      context.environment
    )
    results.push(
      evidence(
        'database',
        'pass',
        `Database check passed: ${check.name}.`,
        `${check.driver ?? check.command} <redacted connection args> -c <read-only SQL>`
      )
    )
  }
  return results
}

async function databaseCommand(check, environment, repo) {
  if (check.driver !== 'postgres') {
    return [check.command, ...(check.args ?? []), '-c', check.sql]
  }
  const candidates = [
    process.env.PSQL_PATH,
    'psql',
    '/opt/homebrew/opt/libpq/bin/psql',
    '/usr/local/opt/libpq/bin/psql'
  ].filter(Boolean)
  for (const candidate of candidates) {
    const probe = await runCommand([candidate, '--version'], {
      cwd: repo,
      env: environment,
      capture: true
    })
    if (probe.ok) {return [candidate, ...(check.args ?? []), '-c', check.sql]}
  }
  const docker = await runCommand(['docker', 'info'], { cwd: repo, env: environment, capture: true })
  if (docker.ok) {
    return [
      'docker', 'run', '--rm',
      '-e', 'PGHOST', '-e', 'PGPORT', '-e', 'PGDATABASE', '-e', 'PGUSER', '-e', 'PGPASSWORD',
      'postgres:16-alpine', 'psql', '-c', check.sql
    ]
  }
  throw new Error('PostgreSQL check requires psql or a running Docker engine.')
}

async function jenkins(context) {
  if (!context.allowMutations) {throw new Error('Jenkins triggering requires --allow-mutations.')}
  const sqlEvidence = context.sqlGateCheckedFiles ? [] : await runSqlReleaseGate(context)
  const config = {
    ...context.environment?.jenkins,
    ...context.service?.jenkins,
    job: context.options.job ?? context.service?.jenkins?.job
  }
  if (!config.job)
    {throw new Error('No Jenkins job is configured; select a mapped service or pass --job.')}
  const branch = await gitBranch(context.repo)
  if (config.branchMode === 'unknown' && !context.options.allowUnverifiedJenkinsBranch) {
    throw new Error(
      `Jenkins ${config.job} branch selection is unverified; rediscover the job or pass --allow-unverified-jenkins-branch for supervised use.`
    )
  }
  if (config.requiredBranch && config.requiredBranch !== branch) {
    throw new Error(
      `Jenkins ${config.job} is fixed to branch ${config.requiredBranch}; current branch is ${branch}.`
    )
  }
  const build = await triggerAndWaitForJenkins(
    config,
    {
      branch,
      nodeMajor: context.runtime.nodeMajor ?? '',
      runId: context.run.runId
    },
    {
      timeoutMs: Number(context.options.timeoutMs ?? 30 * 60 * 1000),
      env: selectedEnv(context.runtime, context.environment),
      external: workflowStage(context.run, 'jenkins').external,
      onExternalState: async (external) => {
        workflowStage(context.run, 'jenkins').external = external
        await context.persist()
      }
    }
  )
  return [
    ...sqlEvidence,
    evidence('jenkins', 'pass', `Jenkins ${config.job} #${build.number} succeeded.`, build.url)
  ]
}

async function deploy(context) {
  if (!context.allowMutations) {throw new Error('Deployment requires --allow-mutations.')}
  const sqlEvidence = context.sqlGateCheckedFiles ? [] : await runSqlReleaseGate(context)
  const argv = context.service?.deployCommand
  if (!Array.isArray(argv) || argv.length === 0) {
    if (context.service?.jenkins?.performsDeployment) {
      const buildUrl = workflowStage(context.run, 'jenkins').external?.buildUrl ?? null
      return [
        ...sqlEvidence,
        evidence(
          'deployment',
          'pass',
          'Jenkins build-and-publish job completed the deployment.',
          buildUrl
        )
      ]
    }
    throw new Error('No deployment command is configured for this service.')
  }
  return [
    ...sqlEvidence,
    await commandEvidence(
      argv,
      context.repo,
      context.runtime,
      'deployment',
      'Deployment command completed.',
      context.environment
    )
  ]
}

async function deploymentCheck(context) {
  const argv = context.service?.deployCheckCommand
  if (!Array.isArray(argv) || argv.length === 0) {return null}
  return commandEvidence(
    argv,
    context.repo,
    context.runtime,
    'deployment',
    'Deployment recovery check confirmed the target state.',
    context.environment
  )
}

async function rollback(context, cause) {
  const argv = context.service?.rollbackCommand
  if (!Array.isArray(argv) || argv.length === 0) {return false}
  const item = await commandEvidence(
    argv,
    context.repo,
    context.runtime,
    'deployment',
    'Rollback command completed after failed post-deployment verification.',
    context.environment
  )
  context.run.evidence.push(item)
  context.run.recovery.push({
    stage: 'smoke',
    action: 'rollback-completed',
    cause: cause instanceof Error ? cause.message : String(cause),
    at: Date.now()
  })
  await context.persist()
  return true
}

async function smoke(context) {
  const smokeUrls = context.service?.smokeUrls ?? context.environment?.smokeUrls ?? []
  const checks =
    context.service?.smokeChecks ??
    context.environment?.smokeChecks ??
    smokeUrls.map((url) => ({ url }))
  if (checks.length === 0) {throw new Error('No smoke checks are configured for this service.')}
  const results = []
  for (const check of checks) {
    const response = await fetch(check.url, {
      signal: AbortSignal.timeout(Number(context.options.smokeTimeoutMs ?? 15000))
    })
    const accepted = check.expectedStatuses?.includes(response.status) ?? response.ok
    if (!accepted)
      {throw new Error(`Smoke check failed: ${check.url} returned HTTP ${response.status}.`)}
    results.push(
      evidence(
        'smoke',
        'pass',
        `Smoke check passed: ${check.url} returned HTTP ${response.status}.`,
        check.url
      )
    )
  }
  return results
}

function buildParamContext(context) {
  const familiesConfig = loadParameterFamilies(context.options.familiesFile)
  const envVars = selectedEnv(context.runtime, context.environment)
  const conn = resolveEnvironmentConnection(
    {
      ...context.options,
      environment: context.environment?.id ?? context.options.environment,
      catalog: context.options.catalog ?? process.env.HIS_WORKFLOW_CATALOG
    },
    envVars
  )
  const dbAdapter = createPostgresAdapter(conn.pgConfig)
  const redisAdapter = createNetRedisAdapter(conn.redisConfig)
  const specs = parseParamSpecs({
    ...context.options,
    specFile: context.options.paramSpecFile ?? context.options.specFile,
    family: context.options.paramFamily ?? context.options.family,
    allowInsert: Boolean(context.options.allowParamInsert ?? context.options.allowInsert)
  })
  const snapshotFile = path.resolve(
    context.options.paramSnapshotFile ??
      context.options.snapshotFile ??
      path.join(path.dirname(context.statePath), 'param-snapshot.json')
  )
  return { familiesConfig, conn, dbAdapter, redisAdapter, specs, snapshotFile }
}

async function paramInspect(context) {
  const { familiesConfig, conn, dbAdapter, redisAdapter, specs } = buildParamContext(context)
  if (specs.length === 0) {
    throw new Error('param-inspect requires at least one --param <canShuId> or --param-spec-file.')
  }
  const results = []
  for (const spec of specs) {
    const info = await inspectParameter({
      familyId: spec.family,
      familiesConfig,
      spec,
      dbAdapter,
      redisAdapter,
      apiBaseUrl: conn.apiBaseUrl,
      authToken: conn.authToken
    })
    results.push(
      evidence(
        'database',
        'pass',
        `Parameter inspected: ${spec.key} (scope=${info.requestedScope} -> ${info.resolvedScope ?? 'none'}, db=${JSON.stringify(info.effectiveDbValue)}, redisKeys=${info.redisKeys.join(',')}).`,
        `his-param-consistency.mjs inspect --param ${spec.key}`
      )
    )
  }
  return results
}

async function paramVerify(context) {
  const { familiesConfig, conn, dbAdapter, redisAdapter, specs } = buildParamContext(context)
  if (specs.length === 0) {
    throw new Error('param-verify requires at least one --param <canShuId>=<expectedValue> or --param-spec-file.')
  }
  const results = []
  for (const spec of specs) {
    const check = await verifyParameterState({
      familyId: spec.family,
      familiesConfig,
      spec,
      dbAdapter,
      redisAdapter,
      apiBaseUrl: conn.apiBaseUrl,
      authToken: conn.authToken,
      requireApiVerify: Boolean(context.options.requireApiVerify)
    })
    if (!check.ok) {
      throw new Error(`Parameter consistency check failed for ${spec.key}: ${check.mismatches.join('; ')}`)
    }
    results.push(
      evidence(
        'database',
        'pass',
        `Parameter verified consistent (DB + Redis cache): ${spec.key}=${JSON.stringify(spec.value)} (scope=${spec.scope}).`,
        `his-param-consistency.mjs verify --param ${spec.key}=${spec.value}`
      )
    )
  }
  return results
}

async function paramPrepare(context) {
  if (!context.allowMutations) {
    throw new Error('Parameter switching (param-prepare / param-apply) requires --allow-mutations.')
  }
  const { familiesConfig, conn, dbAdapter, redisAdapter, specs, snapshotFile } =
    buildParamContext(context)
  if (specs.length === 0) {
    throw new Error('param-prepare requires at least one --param <canShuId>=<value> or --param-spec-file.')
  }
  const res = await applyParamSpecs({
    specs,
    familiesConfig,
    dbAdapter,
    redisAdapter,
    snapshotFile,
    environmentId: conn.environmentId,
    allowInsert: Boolean(context.options.allowParamInsert ?? context.options.allowInsert),
    apiBaseUrl: conn.apiBaseUrl,
    authToken: conn.authToken,
    requireApiVerify: Boolean(context.options.requireApiVerify)
  })
  context.paramSnapshotFile = res.snapshotFile
  context.paramRestored = false
  return res.applied.map((item) =>
    evidence(
      'database',
      'pass',
      `Parameter switched & cache evicted/verified: ${item.key} (scope=${item.requestedScope}->${item.mutatedScope}) ${JSON.stringify(item.beforeValue)} -> ${JSON.stringify(item.afterValue)} [redis DEL ${item.redisKeysEvicted.join(',')}].`,
      `his-param-consistency.mjs apply --param ${item.requestedScope}:${item.key}=${item.afterValue}`,
      res.snapshotFile
    )
  )
}

async function paramRestore(context) {
  if (!context.allowMutations) {
    throw new Error('Parameter restore requires --allow-mutations.')
  }
  const { familiesConfig, conn, dbAdapter, redisAdapter, snapshotFile } =
    buildParamContext(context)
  const targetSnapshot = context.paramSnapshotFile ?? snapshotFile
  const res = await restoreParamSnapshot({
    snapshotFile: targetSnapshot,
    familiesConfig,
    dbAdapter,
    redisAdapter,
    apiBaseUrl: conn.apiBaseUrl,
    authToken: conn.authToken
  })
  context.paramRestored = true
  return res.restored.map((item) =>
    evidence(
      'database',
      'pass',
      `Parameter restored from snapshot & cache evicted/verified: ${item.key} (scope=${item.requestedScope}) -> ${JSON.stringify(item.restoredEffectiveValue)} [redis DEL ${item.redisKeysEvicted.join(',')}].`,
      `his-param-consistency.mjs restore --snapshot-file ${res.snapshotFile}`,
      res.snapshotFile
    )
  )
}

async function ensureParamRestoredInFinally(context) {
  if (!context.paramSnapshotFile || context.paramRestored) {
    return
  }
  try {
    const items = await paramRestore(context)
    context.run.evidence.push(...items)
    context.run.recovery.push({
      stage: 'param-restore',
      action: 'param-snapshot-restored-in-finally',
      snapshotFile: context.paramSnapshotFile,
      at: Date.now()
    })
    await context.persist()
  } catch (restoreErr) {
    const msg = restoreErr instanceof Error ? restoreErr.message : String(restoreErr)
    context.run.recovery.push({
      stage: 'param-restore',
      action: 'param-snapshot-restore-failed',
      snapshotFile: context.paramSnapshotFile,
      cause: msg,
      at: Date.now()
    })
    context.run.error = context.run.error
      ? `${context.run.error}; param-restore failed: ${msg}`
      : `param-restore failed: ${msg}`
    context.run.status = 'failed'
    await context.persist()
  }
}

async function selftest() {
  if (parseArgs(['--allow-ui-mutations']).allowUiMutations !== true)
    {throw new Error('UI mutation authorization parsing failed.')}
  const parsedParams = parseArgs(['--param', '040101:A=1', '--param', 'B=0'])
  if (parsedParams.param.length !== 2)
    {throw new Error('Repeated --param parsing failed.')}
  const runtime = resolveProjectRuntime(path.join(tmpdir(), 'df-web-example'))
  if (runtime.family !== 'his' || runtime.nodeMajor !== 18)
    {throw new Error('HIS runtime fallback failed.')}
  const e2eRepo = await mkdtemp(path.join(tmpdir(), 'df-web-e2e-'))
  await writeFile(
    path.join(e2eRepo, 'package.json'),
    JSON.stringify({
      name: 'df-web-e2e-example',
      packageManager: 'pnpm@9.0.0',
      scripts: {
        build: 'vite build',
        test: 'vitest run',
        'e2e:screenshot': 'playwright test tests/e2e/his-qiankun-gray.spec.js'
      }
    })
  )
  const e2eCommands = detectVerifyCommands(e2eRepo, resolveProjectRuntime(e2eRepo))
    .map(commandText)
  if (e2eCommands.join(' && ') !== 'pnpm run build && pnpm test && pnpm run e2e:screenshot')
    {throw new Error(`E2E verify command detection failed: ${e2eCommands.join(' && ')}`)}
  const environment = selectEnvironment(
    { environments: { local152: { aliases: ['本地152开发环境'] } } },
    '本地152开发环境'
  )
  if (environment?.id !== 'local152') {throw new Error('Environment alias resolution failed.')}
  if (!isReadOnlySql('SELECT 1') || isReadOnlySql('WITH x AS (UPDATE t SET a = 1) SELECT * FROM x'))
    {throw new Error('Read-only SQL gate failed.')}
  if (!existsSync(uiReviewScriptPath()))
    {throw new Error('ui-spec-review scanner is missing from the skill pack.')}
  if (!existsSync(paramConsistencyScriptPath()))
    {throw new Error('dfhis-company-environment his-param-consistency.mjs is missing.')}
  if (!existsSync(dataChangeCheckerScriptPath()))
    {throw new Error('dfhis-data-change-sql check_data_change.py is missing.')}
  const sqlSelf = await runCommand(
    ['python3', '-I', dataChangeCheckerScriptPath(), 'selftest', '--json'],
    { cwd: __dirname, env: process.env, capture: true }
  )
  if (!sqlSelf.ok) {
    throw new Error(`SQL release gate selftest failed: ${sqlSelf.stderr || sqlSelf.stdout}`)
  }
  const sqlTmpDir = await mkdtemp(path.join(tmpdir(), 'df-sql-gate-'))
  const badSqlFile = path.join(sqlTmpDir, 'bad.sql')
  await writeFile(badSqlFile, 'ALTER TABLE zy_feiyong1 ADD COLUMN x smallint;\n')
  let blockedAsExpected = false
  try {
    await runSqlReleaseGate(
      { repo: sqlTmpDir, options: { sqlFile: [badSqlFile] } },
      { requireAtLeastOne: true }
    )
  } catch (err) {
    blockedAsExpected = String(err).includes('规则 5.3')
  }
  if (!blockedAsExpected) {
    throw new Error('SQL release gate failed to block bare object SQL in selftest.')
  }
  const goodSqlFile = path.join(sqlTmpDir, '15.3_SP20__01__df_jj_zhuyuan.sql')
  await writeFile(
    goodSqlFile,
    'ALTER TABLE df_jj_zhuyuan.zy_feiyong1 ADD COLUMN IF NOT EXISTS x smallint;\n'
  )
  await runSqlReleaseGate(
    { repo: sqlTmpDir, options: { sqlFile: [goodSqlFile], releaseFile: true } },
    { requireAtLeastOne: true }
  )
  await paramConsistencySelftest()
  return [
    evidence(
      'command',
      'pass',
      'Harness runtime, read-only SQL gates, CloudHIS 1.1~6.4 SQL release gate, and dfhis-company-environment parameter consistency bridge passed.'
    )
  ]
}

async function writeReport(report, reportDirectory) {
  if (!reportDirectory) {return null}
  const directory = path.resolve(reportDirectory)
  await mkdir(directory, { recursive: true })
  const jsonPath = path.join(directory, 'report.json')
  const markdownPath = path.join(directory, 'report.md')
  await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`)
  const lines = [
    '# HIS Workflow Evidence',
    '',
    `- Status: ${report.status}`,
    `- Run: ${report.runId}`,
    `- Repository: ${report.repo}`,
    `- Service: ${report.serviceId ?? 'unmapped'}`,
    `- Node: ${report.runtime.nodeMajor ?? 'unknown'} (${report.runtime.nodeSource})`,
    '',
    '## Evidence',
    '',
    ...report.evidence.map((item) => `- ${item.result}: ${item.type} - ${item.summary}`)
  ]
  await writeFile(markdownPath, `${lines.join('\n')}\n`)
  return { jsonPath, markdownPath }
}

async function runStage(stage, context) {
  if (stage === 'intake') {return [evidence('runtime', 'pass', 'Repository intake completed.')]}
  if (stage === 'doctor') {return doctor(context)}
  if (stage === 'param-inspect') {return paramInspect(context)}
  if (stage === 'param-verify') {return paramVerify(context)}
  if (stage === 'param-prepare' || stage === 'param-apply') {return paramPrepare(context)}
  if (stage === 'param-restore') {return paramRestore(context)}
  if (stage === 'sql-gate') {return runSqlReleaseGate(context, { requireAtLeastOne: true })}
  if (stage === 'verify') {return verify(context)}
  if (stage === 'ui-review') {return uiReview(context)}
  if (stage === 'ui-e2e-sandbox') {return uiE2eSandbox(context)}
  if (stage === 'database') {return database(context)}
  if (stage === 'jenkins') {return jenkins(context)}
  if (stage === 'deploy') {return deploy(context)}
  if (stage === 'smoke') {return smoke(context)}
  if (stage === 'selftest') {return selftest()}
  throw new Error(`Unknown action: ${stage}`)
}

function buildWorkflowStages(action, options) {
  const hasParamOverrides =
    (Array.isArray(options.param) && options.param.length > 0) ||
    Boolean(options.paramSpecFile ?? options.specFile)
  const paramBefore = hasParamOverrides ? ['param-prepare'] : []
  const paramAfter = hasParamOverrides ? ['param-restore'] : []

  if (action === 'full') {
    return [
      'doctor',
      ...paramBefore,
      'verify',
      ...(options.uiTestScript ? ['ui-e2e-sandbox'] : []),
      'database',
      ...paramAfter,
      'jenkins',
      'deploy',
      'smoke'
    ]
  }
  if (action === 'build') {
    return [
      'doctor',
      ...paramBefore,
      'verify',
      ...(options.uiTestScript ? ['ui-e2e-sandbox'] : []),
      ...paramAfter,
      'jenkins'
    ]
  }
  if ((action === 'verify' || action === 'ui-e2e-sandbox') && hasParamOverrides) {
    return [...paramBefore, action, ...paramAfter]
  }
  return [action]
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const requestedAction = options._[0] ?? 'intake'
  const resumeRequested = requestedAction === 'resume' || options.resume === true
  const requestedStatePath = options.stateFile
    ? path.resolve(options.stateFile)
    : options.reportDir
      ? path.join(path.resolve(options.reportDir), 'run-state.json')
      : null
  if (resumeRequested && !requestedStatePath) {
    throw new Error('Resume requires --state-file or --report-dir.')
  }
  const resumedRun = resumeRequested ? await loadWorkflowRun(requestedStatePath) : null
  const action = resumedRun?.action ?? requestedAction
  const repo = path.resolve(resumedRun?.repo ?? options.repo ?? process.cwd())
  const catalog = loadCatalog(options.catalog ?? process.env.HIS_WORKFLOW_CATALOG)
  const runtime = resolveProjectRuntime(repo)
  const selectedService = selectService(catalog, options.service ?? resumedRun?.serviceId, repo)
  const environment = selectEnvironment(catalog, options.environment ?? resumedRun?.environmentId)
  const service = bindServiceEnvironment(selectedService, environment)
  const stages = buildWorkflowStages(action, options)
  const head = await gitHead(repo)
  const run =
    resumedRun ??
    createWorkflowRun({
      action,
      repo,
      repositoryHead: head,
      serviceId: service?.id,
      environmentId: environment?.id,
      runtime,
      stages,
      runId: options.runId
    })
  if (resumedRun) {
    assertWorkflowRunIdentity(run, {
      repo,
      repositoryHead: head,
      serviceId: service?.id,
      environmentId: environment?.id
    })
    resetInterruptedAttempts(run)
    resetFailedStagesForResume(run)
  }
  const statePath = workflowStatePath(options, run.runId)
  await mkdir(path.dirname(statePath), { recursive: true })
  const context = {
    repo,
    runtime,
    service,
    environment,
    options,
    run,
    statePath,
    allowMutations: options.allowMutations === true,
    persist: () => saveWorkflowRun(statePath, run)
  }
  await context.persist()
  try {
    await executeWorkflow(context, { runStage, deploymentCheck, rollback })
    run.status = 'passed'
    run.completedAt = Date.now()
    run.error = null
  } catch (error) {
    run.status = 'failed'
    run.completedAt = Date.now()
    run.error = error instanceof Error ? error.message : String(error)
  } finally {
    await ensureParamRestoredInFinally(context)
  }
  run.ok = run.status === 'passed'
  run.artifacts = await writeReport(run, options.reportDir ?? path.dirname(statePath))
  await context.persist()
  if (options.json) {console.log(JSON.stringify(run, null, 2))}
  else {console.log(run.ok ? 'HIS workflow completed.' : `HIS workflow failed: ${run.error}`)}
  if (!run.ok) {process.exitCode = 1}
}

await main()
