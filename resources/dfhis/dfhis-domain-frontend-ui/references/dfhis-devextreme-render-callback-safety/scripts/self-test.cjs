'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'dfhis-callback-scan-'))
const repo = path.join(temporary, 'fixture')
const run = (script, args) => execFileSync(process.execPath, [path.join(__dirname, script), ...args], {
  cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
})
try {
  fs.mkdirSync(repo)
  execFileSync('git', ['init', '--quiet', repo], { stdio: 'ignore' })
  const files = {
    'legacy.vue': `<template><DxTotalItem :customize-text="summaryLabel" /></template>
<script>export default { methods: { summaryLabel(data) {
  return data.value ? data?.toDecimalScalePlaces(1, 1) : '0.00'
} } }</script>`,
    'fixed.vue': `<template><DxTotalItem :customize-text="summaryLabel" /></template>
<script>export default { methods: { summaryLabel(data) {
  return data.value ? data.value.toDecimalScalePlaces(1, 1) : '0.00'
} } }</script>`,
    'raw.js': `export const columns = {
  formatter(value) { return value?.toDecimalScalePlaces(1, 1) },
  customizeText(options) { return options.valueText }
}`,
    'assigned.js': `const column = {}; column.customizeText = data => data.toFixed(2)`,
    'destructured.js': `const dateColumn = { customizeText: ({value = ''}) => value.split(' ')[0] };
const numberColumn = { customizeText: ({value: amount = 0}) => amount.toFixed(2) };
const eventColumn = { onRowPrepared({data: row}) { return row.code } }`, 
    'event.vue': `<template><DxDataGrid @row-prepared="paint" /></template>
<script>export default { methods: { paint(event) {
  if (event.rowType === 'data') return event.data.code
} } }</script>`,
    'recoverable.js': `const duplicate = 1; const duplicate = 2;
export const column = { customizeText(data) { return data.valueText } }`,
    'fatal.js': `export default { customizeText: (`,
    'dist/generated.js': `export const column = { customizeText(data) { return data.toFixed(2) } }`
  }
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true })
    fs.writeFileSync(path.join(repo, name), content)
  }
  execFileSync('git', ['-C', repo, 'add', '--', 'legacy.vue', 'fixed.vue'], { stdio: 'ignore' })
  const manifest = path.join(temporary, 'repositories.json')
  const inventoryFile = path.join(temporary, 'inventory.json')
  const callbacksFile = path.join(temporary, 'callbacks.json')
  fs.writeFileSync(manifest, JSON.stringify({ root: temporary, repositories: [{ name: 'fixture', path: repo }] }))
  run('grid-callback-inventory.cjs', ['--manifest', manifest, '--output', inventoryFile])
  const inventory = JSON.parse(fs.readFileSync(inventoryFile, 'utf8'))
  assert.equal(inventory.totals.scanned, 8)
  assert.equal(inventory.totals.excluded, 1)
  assert(inventory.files.some(file => file.file === 'event.vue'), 'Nonignored untracked source must be included')
  run('grid-callback-extract.cjs', [inventoryFile, callbacksFile])
  const report = JSON.parse(fs.readFileSync(callbacksFile, 'utf8'))
  const callback = file => report.callbacks.find(item => item.file === file)
  assert.equal(callback('legacy.vue').directPrimitiveCalls.length, 1)
  assert.equal(callback('legacy.vue').binding, 'customize-text')
  assert.equal(callback('fixed.vue').directPrimitiveCalls.length, 0)
  assert.equal(callback('fixed.vue').valuePrimitiveCalls.length, 1)
  assert.equal(callback('raw.js').directPrimitiveCalls.length, 0)
  assert.equal(callback('assigned.js').directPrimitiveCalls.length, 1)
  const destructured = report.callbacks.filter(item => item.file === 'destructured.js')
  assert.equal(destructured.filter(item => item.valuePrimitiveCalls.length === 1).length, 2)
  assert.equal(destructured.filter(item => item.eventDataReads.length === 1).length, 1)
  assert.equal(callback('event.vue').eventDataReads.length, 1)
  assert(callback('recoverable.js'), 'Recoverable parser errors must not silently drop callback coverage')
  assert(report.parseErrors.some(error => error.file === 'recoverable.js' && error.recovered))
  assert(report.parseErrors.some(error => error.file === 'fatal.js' && !error.recovered))
  assert.equal(report.totals.unparsedFiles, 1)
  assert(report.limitations.some(text => text.includes('not confirmed defects')))
  console.log('PASS: legacy/fixed receiver, raw formatter, alias, assignment, guarded event candidate, tracked/untracked discovery, generated exclusion, recoverable/fatal parsing')
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}
