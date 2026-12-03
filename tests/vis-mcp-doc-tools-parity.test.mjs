import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Gate 1 of the merged DAM spec (frankxai/agentic-ops PR #733) requires the documented
// MCP surface to stay in name parity with the registered tool array. This suite is the
// receipt: docs and tests only, no runtime behaviour.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SERVER = path.join(ROOT, 'mcp', 'vis-mcp-server.mjs')
const PLATFORM_README = path.join(ROOT, 'platform', 'README.md')
const ROOT_README = path.join(ROOT, 'README.md')

const LEGACY_ALIASES = ['vis_search', 'vis_report', 'vis_audit', 'vis_suggest', 'vis_intelligence']

function read(file) {
  return fs.readFileSync(file, 'utf8')
}

/** Registered names, read straight from the TOOLS array declaration. */
function registeredToolNames(source) {
  const start = source.indexOf('const TOOLS = [')
  assert.ok(start >= 0, 'mcp/vis-mcp-server.mjs: `const TOOLS = [` declaration not found')

  const body = source.slice(start)
  const lineStartEnd = body.indexOf('\n]')
  assert.ok(lineStartEnd > 0, 'mcp/vis-mcp-server.mjs: closing `]` of the TOOLS array not found')
  const arrayBody = body.slice(0, lineStartEnd)

  const names = [
    ...arrayBody.matchAll(/\b(?:tool|catalogTool)\(\s*'([^']+)'/g),
    ...arrayBody.matchAll(/\{\s*name:\s*'([^']+)'\s*,\s*description:/g),
  ].map(match => match[1])

  assert.ok(names.length > 0, 'mcp/vis-mcp-server.mjs: no tool registrations parsed from TOOLS')
  const duplicates = names.filter((name, index) => names.indexOf(name) !== index)
  assert.deepEqual(duplicates, [], `TOOLS registers duplicate names: ${duplicates.join(', ')}`)
  return names
}

/** Names documented in the generated reference table marked inside platform/README.md. */
function documentedNamesFromPlatformReadme(source) {
  const start = source.indexOf('<!-- mcp-tools:start -->')
  const end = source.indexOf('<!-- mcp-tools:end -->')
  assert.ok(
    start >= 0 && end > start,
    'platform/README.md: missing the <!-- mcp-tools:start --> / <!-- mcp-tools:end --> generated tool table'
  )
  const block = source.slice(start, end)
  return [...block.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map(match => match[1])
}

/** Names documented in the root README MCP Surface section, including legacy aliases. */
function documentedNamesFromRootReadme(source) {
  const sectionStart = source.indexOf('## MCP Surface')
  const sectionEnd = source.indexOf('## Architecture')
  assert.ok(
    sectionStart >= 0 && sectionEnd > sectionStart,
    'README.md: MCP Surface section with a tool list not found'
  )
  const section = source.slice(sectionStart, sectionEnd)

  const names = section
    .split(/\r?\n/)
    .map(line => line.match(/^-\s+`([^`]+)`\s*$/))
    .filter(Boolean)
    .map(match => match[1])
    .filter(name => !name.includes('://'))

  const legacyLine = section.split(/\r?\n/).find(line => line.startsWith('Legacy aliases remain:'))
  if (legacyLine) names.push(...[...legacyLine.matchAll(/`([^`]+)`/g)].map(match => match[1]))

  return names
}

function report(missing, extra) {
  const parts = []
  if (missing.length) parts.push(`undocumented registered tools (${missing.length}): ${missing.join(', ')}`)
  if (extra.length) parts.push(`documented but not registered (${extra.length}): ${extra.join(', ')}`)
  return parts.join('\n')
}

function assertParity(label, documented, registered) {
  const missing = registered.filter(name => !documented.includes(name))
  const extra = documented.filter(name => !registered.includes(name))
  assert.ok(
    missing.length === 0 && extra.length === 0,
    `${label} is out of parity with mcp/vis-mcp-server.mjs TOOLS\n${report(missing, extra)}`
  )
}

const serverSource = read(SERVER)
const registered = registeredToolNames(serverSource)
const platformDocumented = documentedNamesFromPlatformReadme(read(PLATFORM_README))
const rootDocumented = documentedNamesFromRootReadme(read(ROOT_README))

test('platform/README.md tool table matches the registered TOOLS names exactly', () => {
  assertParity('platform/README.md', platformDocumented, registered)
  assert.equal(platformDocumented.length, registered.length, 'platform/README.md documents a different number of tools than TOOLS registers')
})

test('root README MCP Surface list matches the registered TOOLS names exactly', () => {
  assertParity('README.md', rootDocumented, registered)
  assert.equal(rootDocumented.length, registered.length, 'README.md documents a different number of tools than TOOLS registers')
})

test('legacy aliases stay documented and registered', () => {
  for (const alias of LEGACY_ALIASES) {
    assert.ok(registered.includes(alias), `legacy alias ${alias} is no longer registered in TOOLS`)
    assert.ok(rootDocumented.includes(alias), `legacy alias ${alias} is no longer documented in README.md`)
    assert.ok(platformDocumented.includes(alias), `legacy alias ${alias} is no longer documented in platform/README.md`)
  }
})

test('names in the platform "Implemented tools" table are registered', () => {
  const source = read(PLATFORM_README)
  const start = source.indexOf('## Implemented tools')
  assert.ok(start >= 0, 'platform/README.md: "## Implemented tools" section not found')
  const section = source.slice(start, source.indexOf('\n## ', start + 1))
  const listed = [...section.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map(match => match[1])
  assert.ok(listed.length > 0, 'platform/README.md: "Implemented tools" table has no tool rows')
  const unknown = listed.filter(name => !registered.includes(name))
  assert.deepEqual(unknown, [], `platform/README.md "Implemented tools" lists unregistered tools: ${unknown.join(', ')}`)
})

test('parity check actually fails when documentation drifts', () => {
  // Guards the gate itself: a documented name that is not registered must be reported.
  const drifted = registered.slice(0, -1).concat('not_a_real_tool')
  assert.throws(
    () => assertParity('fixture', drifted, registered),
    error => {
      assert.match(error.message, /undocumented registered tools \(1\):/)
      assert.match(error.message, /documented but not registered \(1\): not_a_real_tool/)
      return true
    }
  )
})
