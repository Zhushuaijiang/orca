const fs = require('fs')
const path = require('path')
const cp = require('child_process')
const args = process.argv.slice(2)
const manifestPath = args[args.indexOf('--manifest') + 1]
const outputPath = args[args.indexOf('--output') + 1]
if (!args.includes('--manifest') || !args.includes('--output')) throw new Error('Usage: node grid-callback-inventory.cjs --manifest repositories.json --output inventory.json')
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
const callbackPattern = /\b(?:customizeText|calculateCellValue|calculateDisplayValue|calculateGroupValue|calculateSortValue|calculateCustomSummary|cellTemplate|headerCellTemplate|onCellPrepared|onRowPrepared|onContentReady|customizeColumns)\b|(?:customize-text|calculate-cell-value|calculate-display-value|calculate-custom-summary|cell-template|header-cell-template|cell-prepared|row-prepared|content-ready)/
const primitivePattern = /\b([A-Za-z_$][\w$]*)\s*(?:\?\.|\.)\s*(toDecimalScalePlaces|toFixed|toPrecision|toUpperCase|toLowerCase|trim|substring|substr|split|replace)\s*\(/g
const generated = /(?:^|\/)(?:node_modules|dist|build|coverage|vendor|vendors|static|\.git)(?:\/|$)|(?:\.min\.[cm]?js$)/i
const report = {schemaVersion: 1, capturedAt: new Date().toISOString(), root: manifest.root, scope: 'Current local checkout, tracked plus nonignored untracked Vue/JS/TS; generated and vendored paths excluded; candidates require contract verification.', repositories: [], files: []}
for (const repo of manifest.repositories) {
  const git = values => cp.execFileSync('git', ['-C', repo.path, ...values], {encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe']})
  const optionalGit = values => { try { return git(values).trim() } catch { return null } }
  const checkout = {
    branch: optionalGit(['symbolic-ref', '--short', '-q', 'HEAD']),
    head: optionalGit(['rev-parse', '--verify', 'HEAD']),
    status: git(['status', '--porcelain=v1', '-z']).split('\0').filter(Boolean)
  }
  const names = [...new Set(git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', '*.vue', '*.js', '*.cjs', '*.mjs', '*.ts', '*.tsx', '*.jsx']).split('\0').filter(Boolean))]
  let scanned = 0, excluded = 0, callbackFiles = 0
  const missing = []
  for (const relativePath of names) {
    if (generated.test(relativePath)) { excluded++; continue }
    const file = path.join(repo.path, relativePath)
    if (!fs.existsSync(file)) { missing.push(relativePath); continue }
    const stat = fs.statSync(file)
    if (!stat.isFile()) continue
    scanned++
    const source = fs.readFileSync(file, 'utf8')
    if (!callbackPattern.test(source)) continue
    callbackFiles++
    const lines = source.split(/\r?\n/)
    const callbacks = [], primitiveCalls = []
    lines.forEach((line, index) => {
      if (callbackPattern.test(line)) callbacks.push({line: index + 1, text: line.trim().slice(0, 240)})
      primitivePattern.lastIndex = 0
      for (const match of line.matchAll(primitivePattern)) primitiveCalls.push({line: index + 1, receiver: match[1], method: match[2], text: line.trim().slice(0, 240)})
    })
    report.files.push({repo: repo.name, repository: repo.path, file: relativePath, callbacks, primitiveCalls})
  }
  report.repositories.push({...repo, ...checkout, scanned, excluded, callbackFiles, missing})
}
report.totals = {repositories: report.repositories.length, scanned: report.repositories.reduce((n,r)=>n+r.scanned,0), excluded: report.repositories.reduce((n,r)=>n+r.excluded,0), callbackFiles: report.files.length, filesWithPrimitiveCalls: report.files.filter(f=>f.primitiveCalls.length).length}
fs.writeFileSync(outputPath, JSON.stringify(report, null, 2) + '\n')
console.log(JSON.stringify({totals:report.totals, repositories:report.repositories.map(({name,scanned,callbackFiles})=>({name,scanned,callbackFiles}))}, null, 2))
