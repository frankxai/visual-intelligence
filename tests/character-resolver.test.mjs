import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { resolveCharacter, normalize, normaliseLineageText } from '../core/character-resolver.mjs'
import { ensureCached, cacheHas, cacheKey, cacheRead } from '../core/character-cache.mjs'

const FIXTURE = new URL('./fixtures/character-manifest.synthetic.json', import.meta.url).pathname
const opts = { manifestPath: FIXTURE, cache: { dir: mkdtempSync(join(tmpdir(), 'vis-char-cache-')) } }
const sha = s => createHash('sha256').update(s).digest('hex')

test('resolves name and alias to the same immutable identity id', async () => {
  const a = await resolveCharacter({ name: 'Test Fox' }, opts)
  const b = await resolveCharacter({ name: '  foxy TEST ' }, opts)
  assert.equal(a.status, 'resolved')
  assert.equal(a.identity_id, 'test.char.fox')
  assert.equal(b.identity_id, a.identity_id)
  assert.equal(b.matched_alias, 'Foxy Test')
  assert.equal(a.rights, 'unknown'); assert.equal(a.approval, 'unknown'); assert.equal(a.publish_authorized, false)
})

test('original is recovered bytes only; rejected lineages never positive', async () => {
  const r = await resolveCharacter({ name: 'Test Fox' }, opts)
  assert.deepEqual(r.positive_references.map(e => e.edition), ['v1'])
  assert.equal(r.positive_references[0].class, 'recovered_bytes')
  assert.equal(r.positive_references[0].sha256, sha('synthetic:test-fox:v1'))
  assert.deepEqual(r.proposals.map(e => e.edition), ['v2'])
  const rej = r.rejected_lineages.map(e => e.edition).sort()
  assert.deepEqual(rej, ['Fire v1', 'Unity v2'])
  assert.ok(r.rejected_lineages.every(e => e.use_as_positive_reference === false))
  assert.ok(r.conflicts.some(c => c.type === 'status_conflicts_with_rejected_lineage' && c.edition === 'Fire v1'))
  for (const p of r.positive_references) assert.ok(!r.rejected_lineages.some(x => x.sha256 === p.sha256))
})

test('reports locators, missing and conflicting references', async () => {
  const r = await resolveCharacter({ name: 'Test Fox' }, opts)
  assert.equal(r.positive_references[0].locators.drive_file_id, 'SYN_DRIVE_FOX_1')
  assert.equal(r.positive_references[0].locators.r2_key, null)
  assert.equal(r.positive_references[0].locators.cached, false)
  assert.ok(r.missing_references.some(m => m.type === 'not_accessible'))
  const twin = await resolveCharacter({ name: 'Twinny' }, opts)
  assert.ok(twin.conflicts.some(c => c.type === 'multiple_stable_ids'))
  assert.match(twin.identity_id, /^vis\.char\.[0-9a-f]{16}$/)
})

test('sha256 shared with a rejected lineage is withheld from positives', async () => {
  const r = await resolveCharacter({ name: 'Test Mole' }, opts)
  assert.equal(r.positive_references.length, 0)
  assert.ok(r.conflicts.some(c => c.type === 'sha256_shared_with_rejected_lineage'))
  assert.ok(r.missing_references.some(m => m.type === 'no_positive_reference'))
})

test('confusable aliases stay separate and are never merged', async () => {
  const a = await resolveCharacter({ name: 'Firo' }, opts)
  const b = await resolveCharacter({ name: 'Frio' }, opts)
  assert.equal(a.identity_name, 'Test Owl'); assert.equal(b.identity_name, 'Test Hare')
  assert.notEqual(a.identity_id, b.identity_id)
  assert.ok(a.warnings.some(w => w.type === 'confusable_alias_not_merged' && w.near.some(n => n.alias === 'Frio')))
  assert.equal(a.aliases.some(x => x.alias === 'Frio'), false)
  const fuzzy = await resolveCharacter({ name: 'Fiiro' }, opts)
  assert.equal(fuzzy.status, 'not_found')
})

test('ambiguous alias returns candidates and no references', async () => {
  const r = await resolveCharacter({ name: 'Shared' }, opts)
  assert.equal(r.status, 'ambiguous'); assert.equal(r.alias_candidates.length, 2)
  assert.equal(r.positive_references, undefined)
})

test('vendor guests are unofficial with rights pending', async () => {
  const r = await resolveCharacter({ name: 'Claude' }, opts)
  assert.equal(r.class, 'vendor-guest'); assert.equal(r.unofficial, true); assert.equal(r.rights, 'pending')
  assert.equal(r.approval, 'unknown')
})

test('manifest rights fields are ignored', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  writeFileSync(p, JSON.stringify([{ identity_name: 'Test Ox', stable_id: 'test.char.ox', sha256: sha('x'), drive_file_id: 'D', status: 'original', rights: 'owned', approval: 'approved' }]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.equal(r.rights, 'unknown'); assert.equal(r.approval, 'unknown')
})

test('unresolved without manifest; unknown name is not invented', async () => {
  assert.equal((await resolveCharacter({ name: 'Test Fox' }, { manifestPath: join(tmpdir(), 'nope.json') })).status, 'unresolved')
  assert.equal((await resolveCharacter({ name: 'Nobody' }, opts)).status, 'not_found')
  assert.equal((await resolveCharacter({}, opts)).reason, 'name_required')
  assert.equal(normalize('Ünï-Café'), 'uni cafe')
})

test('content-addressed cache never fetches the same bytes twice', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-cache-'))
  const bytes = Buffer.from('synthetic bytes'); const h = sha(bytes)
  let calls = 0
  const fetcher = async () => { calls++; return bytes }
  const first = await ensureCached(dir, h, fetcher)
  const second = await ensureCached(dir, h, fetcher)
  assert.equal(calls, 1); assert.equal(first.fetched, true); assert.equal(second.fetched, false)
  assert.ok(await cacheHas(dir, h)); assert.equal(readFileSync(first.path).toString(), 'synthetic bytes')
  assert.ok(first.path.endsWith(cacheKey(h)))
  await assert.rejects(ensureCached(dir, sha('other'), async () => bytes), /sha256_mismatch/)
  assert.equal(await cacheHas(dir, sha('other')), false)
  const r = await resolveCharacter({ name: 'Test Fox' }, { manifestPath: FIXTURE, cache: { dir } })
  assert.equal(r.positive_references[0].locators.cached, false)
})

test('cached sha256 shows a local cache path in the receipt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-cache-'))
  const bytes = 'synthetic:test-fox:v1'
  await ensureCached(dir, sha(bytes), async () => Buffer.from(bytes))
  const r = await resolveCharacter({ name: 'Test Fox' }, { manifestPath: FIXTURE, cache: { dir } })
  assert.equal(r.positive_references[0].locators.cached, true)
  assert.ok(existsSync(r.positive_references[0].locators.local_cache_path))
})

test('CLI resolves from VIS_CHARACTER_MANIFEST and exits 3 when unresolved', () => {
  const env = { ...process.env, VIS_CHARACTER_MANIFEST: FIXTURE }
  const ok = spawnSync(process.execPath, ['bin/vis-character.mjs', '--name', 'Tfx'], { encoding: 'utf8', env })
  assert.equal(ok.status, 0, ok.stderr)
  assert.equal(JSON.parse(ok.stdout).identity_id, 'test.char.fox')
  const bad = spawnSync(process.execPath, ['bin/vis-character.mjs', '--name', 'Nobody'], { encoding: 'utf8', env })
  assert.equal(bad.status, 3)
})

test('MCP tool visual.character.resolve is advertised and resolves', () => {
  const call = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params })
  const input = [call(1, 'tools/list', {}), call(2, 'tools/call', { name: 'visual.character.resolve', arguments: { name: 'Test Fox' } })].join('\n') + '\n'
  const r = spawnSync(process.execPath, ['mcp/vis-mcp-server.mjs'], { input, encoding: 'utf8', env: { ...process.env, VIS_CHARACTER_MANIFEST: FIXTURE } })
  assert.equal(r.status, 0, r.stderr)
  const rows = r.stdout.trim().split('\n').map(JSON.parse)
  assert.ok(rows.find(x => x.id === 1).result.tools.some(t => t.name === 'visual.character.resolve'))
  const out = JSON.parse(rows.find(x => x.id === 2).result.content[0].text)
  assert.equal(out.identity_id, 'test.char.fox'); assert.equal(out.rights, 'unknown')
})

test('rejected lineage terms split across fields are still rejected', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const row = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', ...o })
  writeFileSync(p, JSON.stringify([
    row({ family: 'Arcanea', edition: 'Fire', sha256: sha('a') }),
    row({ family: 'Unity', edition: 'v1', sha256: sha('b') }),
    row({ family: 'Unity', edition: 'V2', sha256: sha('c') }),
    row({ family: 'Test Family', edition: 'v1', sha256: sha('d') }),
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.equal(r.rejected_lineages.length, 3)
  assert.deepEqual(r.positive_references.map(e => e.sha256), [sha('d')])
})

test('cache read verifies the hash; a corrupt file is a miss and is re-fetched', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-cache-'))
  const bytes = Buffer.from('good bytes'); const h = sha(bytes)
  const { path } = await ensureCached(dir, h, async () => bytes)
  writeFileSync(path, 'corrupted')
  assert.equal(await cacheHas(dir, h), false)
  await assert.rejects(cacheRead(dir, h), /cache_corrupt/)
  let calls = 0
  const again = await ensureCached(dir, h, async () => { calls++; return bytes })
  assert.equal(calls, 1); assert.equal(again.fetched, true)
  assert.equal((await cacheRead(dir, h)).toString(), 'good bytes')
})

test('split-field rejected lineage with proposal status keeps the conflict and withholds shared hashes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const base = { drive_file_id: 'D', stable_id: 'test.char.ox' }
  writeFileSync(p, JSON.stringify([
    { ...base, identity_name: 'Test Ox', family: 'Arcanea', edition: 'Fire', status: 'proposal', sha256: sha('x') },
    { ...base, identity_name: 'Test Ox', edition: 'Plain', status: 'original', sha256: sha('x') },
    { ...base, identity_name: 'Test Ox', edition: 'Other', status: 'original', sha256: sha('y') },
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.equal(r.rejected_lineages.length, 1)
  assert.ok(r.conflicts.some(c => c.type === 'status_conflicts_with_rejected_lineage' && c.claimed_status === 'proposal'))
  assert.ok(r.conflicts.some(c => c.type === 'sha256_shared_with_rejected_lineage'))
  assert.deepEqual(r.positive_references.map(e => e.sha256), [sha('y')])
})

test('rejected lineage match is not widened to unrelated rows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const row = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', ...o })
  writeFileSync(p, JSON.stringify([
    row({ edition: 'Fire', sha256: sha('f') }),
    row({ family: 'Arcanea Guardian', edition: 'Plain', sha256: sha('g') }),
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.equal(r.rejected_lineages.length, 0)
  assert.equal(r.conflicts.length, 0)
  assert.equal(r.positive_references.length, 2)
})

test('rejected lineage match respects word boundaries on both sides', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const row = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', ...o })
  writeFileSync(p, JSON.stringify([
    row({ family: 'Arcanea', edition: 'Firefly', sha256: sha('e') }),
    row({ family: 'Arcanea Fireside', edition: 'v1', sha256: sha('f') }),
    row({ family: 'Unity', edition: 'v10', sha256: sha('g') }),
    row({ family: 'Arcanea', edition: 'Fire', sha256: sha('h') }),
    row({ family: 'Arcanea_Fire', edition: 'v3', sha256: sha('i') }),
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.deepEqual(r.positive_references.map(e => e.sha256).sort(), [sha('e'), sha('f'), sha('g')].sort())
  assert.deepEqual(r.rejected_lineages.map(e => e.sha256).sort(), [sha('h'), sha('i')].sort())
})

test('rejected lineage match handles underscore-joined and file-name forms', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const names = ['Arcanea_Fire_v1', 'Arcanea-Fire_v2', 'x_Arcanea_Fire', 'Unity_v1_final', 'Unity-v2_x']
  const ok = ['Arcanea_Firefly', 'Unity_v10', 'Unity_v3']
  const row = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', ...o })
  writeFileSync(p, JSON.stringify([
    ...names.map(n => row({ family: n, sha256: sha('bad:' + n) })),
    ...ok.map(n => row({ family: n, sha256: sha('ok:' + n) })),
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.deepEqual(r.rejected_lineages.map(e => e.sha256).sort(), names.map(n => sha('bad:' + n)).sort())
  assert.deepEqual(r.positive_references.map(e => e.sha256).sort(), ok.map(n => sha('ok:' + n)).sort())
})

test('rejected lineage: intended forms match, near-miss words do not', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const bad = ['Arcanea Fire v1', 'Arcanea Fire v2', 'Arcanea Unity v1', 'Arcanea Unity V2', 'Arcanea Fire-', 'Arcanea_Fire_v1', 'Arcanea Fire']
  const ok = ['Arcanea Firefly', 'Arcanea Fireside', 'Arcanea Unityx', 'Arcanea Guardian']
  const row = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', ...o })
  writeFileSync(p, JSON.stringify([
    ...bad.map(n => row({ family: n, sha256: sha('bad:' + n) })),
    ...ok.map(n => row({ family: n, sha256: sha('ok:' + n) })),
    row({ family: 'Arcanea', edition: 'Unity v1', sha256: sha('bad:joined') }),
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.deepEqual(r.rejected_lineages.map(e => e.sha256).sort(), [...bad.map(n => sha('bad:' + n)), sha('bad:joined')].sort())
  assert.deepEqual(r.positive_references.map(e => e.sha256).sort(), ok.map(n => sha('ok:' + n)).sort())
})

test('rejected lineage: full required matrix of synthetic rows', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const bad = ['Arcanea Fire v1', 'Arcanea Fire v2', 'Arcanea_Fire_v1', 'Arcanea-Fire_v2', 'x_Arcanea_Fire', 'Arcanea Fire-', 'Arcanea_Fire',
    'Unity v1', 'Unity_V2', 'Unity_v1_final', 'arcanea_unity_v2.png']
  const ok = ['Arcanea Firefly', 'Arcanea Fireside', 'Arcanea Unityx', 'Unity v10', 'Unity v1a', 'Arcanea Guardian']
  const row = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', ...o })
  writeFileSync(p, JSON.stringify([
    ...bad.map(n => row({ family: n, sha256: sha('bad:' + n) })),
    ...ok.map(n => row({ family: n, sha256: sha('ok:' + n) })),
    row({ family: 'Arcanea', edition: 'Fire', sha256: sha('bad:split') }),
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.deepEqual(r.rejected_lineages.map(e => e.sha256).sort(), [...bad.map(n => sha('bad:' + n)), sha('bad:split')].sort())
  assert.deepEqual(r.positive_references.map(e => e.sha256).sort(), ok.map(n => sha('ok:' + n)).sort())
})

test('rejected lineage match normalises separators (dot, slash, paren, camelCase)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'm.json')
  const bad = ['Arcanea.Fire', 'Unity.v1', 'Arcanea/Fire', 'Arcanea (Fire)', 'ArcaneaFire', 'unity.V2.final', 'Arcanea  --  Fire']
  const ok = ['Arcanea.Firefly', 'ArcaneaFirefly', 'Unity.v10', 'Community v1', 'Arcanea Fireside']
  const row = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', ...o })
  writeFileSync(p, JSON.stringify([
    ...bad.map(n => row({ edition: n, sha256: sha('bad:' + n) })),
    ...ok.map(n => row({ edition: n, sha256: sha('ok:' + n) })),
  ]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.deepEqual(r.rejected_lineages.map(e => e.sha256).sort(), bad.map(n => sha('bad:' + n)).sort())
  assert.deepEqual(r.positive_references.map(e => e.sha256).sort(), ok.map(n => sha('ok:' + n)).sort())
})

// One test per required synthetic row; each row also carries the lineage text in file_name/family/edition variants.
const lineageRow = o => ({ identity_name: 'Test Ox', stable_id: 'test.char.ox', drive_file_id: 'D', status: 'original', sha256: sha('x'), ...o })
const lineageCheck = async (fields, expectRejected) => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-n-'))
  const p = join(dir, 'm.json')
  writeFileSync(p, JSON.stringify([lineageRow(fields)]))
  const r = await resolveCharacter({ name: 'Test Ox' }, { manifestPath: p, cache: { dir } })
  assert.equal(r.rejected_lineages.length, expectRejected ? 1 : 0, JSON.stringify(fields))
  assert.equal(r.positive_references.length, expectRejected ? 0 : 1, JSON.stringify(fields))
  if (expectRejected) assert.ok(r.conflicts.some(c => c.type === 'status_conflicts_with_rejected_lineage'))
}
test('normaliseLineageText splits camelCase and collapses separators', () => {
  assert.equal(normaliseLineageText('ArcaneaFire'), 'arcanea fire')
  assert.equal(normaliseLineageText('(Arcanea/Fire).v2'), 'arcanea fire v2')
})
for (const n of ['Arcanea Fire v1', 'Arcanea.Fire', 'Arcanea/Fire/v2', 'arcanea_fire_v1.png', 'Arcanea-Fire_v2', 'ArcaneaFire',
  '(Arcanea Fire)', 'x_Arcanea_Fire', 'Unity.v1', 'Unity_V2', 'Unity_v1_final', 'arcanea_unity_v2.png']) {
  test(`lineage rejected: ${n}`, () => lineageCheck({ family: n }, true))
  test(`lineage rejected via file_name: ${n}`, () => lineageCheck({ file_name: n }, true))
}
test('lineage rejected: family Arcanea + edition Fire', () => lineageCheck({ family: 'Arcanea', edition: 'Fire' }, true))
for (const n of ['Arcanea Firefly', 'Arcanea Fireside', 'Arcanea Unityx', 'Unity v10', 'Unity v1a', 'Arcanea Guardian']) {
  test(`lineage stays positive: ${n}`, () => lineageCheck({ family: n }, false))
}

test('loads a harvest-shaped manifest: metadata keys plus pretty-printed items', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const p = join(dir, 'harvest.json')
  const row = o => ({ identity_name: 'Test Fox', stable_id: 'test.char.fox', edition: 'v1', file_name: 'f.png', width: 8, height: 8, drive_file_id: 'SYN', status: 'original', family: 'Test Family', duplicate_sha256_group: '', source_type: 'synthetic', ...o })
  writeFileSync(p, JSON.stringify({
    project: 'synthetic-harvest', state: 'draft', interpretation: 'synthetic only', identity_naming_warning: 'synthetic',
    items: [
      row({ aliases: 'Foxy;Tfx', depicted_characters: 'Test Fox', sha256: sha('i1') }),
      row({ edition: 'v2', aliases: ['Foxy', 'Reynard'], depicted_characters: 'Test Fox; Test Owl', sha256: sha('i2') }),
      row({ edition: 'v3', aliases: '', depicted_characters: '', sha256: sha('i3') }),
      row({ edition: 'v4', aliases: [], sha256: sha('i4') }),
    ],
  }, null, 2) + '\n')
  const r = await resolveCharacter({ name: 'Reynard' }, { manifestPath: p, cache: { dir } })
  assert.equal(r.status, 'resolved'); assert.equal(r.identity_id, 'test.char.fox')
  assert.equal(r.editions.length, 4)
  assert.deepEqual(r.editions[1].depicted_characters, ['Test Fox', 'Test Owl'])
  assert.deepEqual(r.aliases.map(a => a.alias).sort(), ['Foxy', 'Reynard', 'Tfx'])
})

test('manifest fails closed with a named reason when no row array exists or content is invalid', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vis-char-m-'))
  const write = (n, t) => { const p = join(dir, n); writeFileSync(p, t); return p }
  const run = p => resolveCharacter({ name: 'Test Fox' }, { manifestPath: p, cache: { dir } })
  assert.equal((await run(write('a.json', JSON.stringify({ project: 'x', items: { not: 'array' } })))).reason, 'manifest_rows_missing')
  assert.equal((await run(write('b.json', '{"items": [1, 2]}'))).reason, 'manifest_invalid')
  assert.equal((await run(write('c.json', '{not json'))).reason, 'manifest_invalid')
  const line = o => JSON.stringify({ identity_name: 'Test Fox', stable_id: 'test.char.fox', drive_file_id: 'D', status: 'original', ...o })
  const jsonl = write('d.jsonl', line({ sha256: sha('j') }) + '\n' + line({ edition: 'v2', sha256: sha('k') }) + '\n')
  assert.equal((await run(jsonl)).status, 'resolved')
})

// Harvest-shaped fixture: metadata keys plus pretty-printed `items`; aliases and depicted_characters as arrays, strings or null.
const HARVEST = { manifestPath: new URL('./fixtures/character-manifest.harvest.synthetic.json', import.meta.url).pathname, cache: { dir: mkdtempSync(join(tmpdir(), 'vis-char-cache-')) } }

test('harvest fixture: resolves by name with positive, proposal and missing entries', async () => {
  const r = await resolveCharacter({ name: 'Test Fox' }, HARVEST)
  assert.equal(r.status, 'resolved'); assert.equal(r.identity_id, 'test.char.fox')
  assert.deepEqual(r.positive_references.map(e => e.edition), ['v1'])
  assert.deepEqual(r.proposals.map(e => e.edition), ['v2'])
  assert.ok(r.missing_references.some(m => m.type === 'not_accessible' && m.edition === 'v3'))
  assert.equal(r.editions.find(e => e.edition === 'v3').sha256, null)
  assert.deepEqual(r.editions.find(e => e.edition === 'v2').depicted_characters, ['Test Fox'])
  assert.deepEqual(r.editions.find(e => e.edition === 'v3').depicted_characters, [])
  assert.deepEqual(r.aliases.map(a => a.alias).sort(), ['Foxy Test', 'Tfx'])
})

test('harvest fixture: resolves by alias given as array and as string', async () => {
  const a = await resolveCharacter({ name: 'Tfx' }, HARVEST)
  assert.equal(a.identity_id, 'test.char.fox'); assert.equal(a.matched_alias, 'Tfx')
  const b = await resolveCharacter({ name: 'hooty test' }, HARVEST)
  assert.equal(b.identity_id, 'test.char.owl'); assert.equal(b.identity_name, 'Test Owl')
})

test('harvest fixture: rejected lineage row is rejected, not positive', async () => {
  const r = await resolveCharacter({ name: 'Harey' }, HARVEST)
  assert.equal(r.status, 'resolved'); assert.equal(r.identity_id, 'test.char.hare')
  assert.deepEqual(r.rejected_lineages.map(e => e.edition), ['Fire v1'])
  assert.deepEqual(r.positive_references.map(e => e.edition), ['v1'])
})

test('harvest fixture: ensemble rows do not change which identity a name resolves to', async () => {
  const fox = await resolveCharacter({ name: 'Test Fox' }, HARVEST)
  assert.ok(!fox.editions.some(e => e.edition === 'ensemble'))
  const owl = await resolveCharacter({ name: 'Test Owl' }, HARVEST)
  assert.equal(owl.identity_id, 'test.char.owl')
  const ens = owl.positive_references.find(e => e.edition === 'ensemble')
  assert.deepEqual(ens.depicted_characters, ['Test Owl', 'Test Fox', 'Test Hare'])
  const hare = await resolveCharacter({ name: 'Test Hare' }, HARVEST)
  assert.ok(!hare.editions.some(e => e.edition === 'ensemble'))
  assert.equal((await resolveCharacter({ name: 'Test Giraffe' }, HARVEST)).status, 'not_found')
})

test('legacy host originals and relabelled V5 impostors are never positive references', async () => {
  const manifestPath = join(mkdtempSync(join(tmpdir(),'vis-host-')), 'test.json')
  const rows = [
    {identity_name:'Entirely renamed',sha256:'9a7553c440c7bf5c7a1a88a039aa42112dddf295cb29a3a0d82afdda321d5b7f'},
    {identity_name:'Mini Frank',aliases:['FrankX Mini Me'],sha256:sha('renamed')},
    {identity_name:'Founder',stable_id:'host.frank',sha256:sha('fake V5')}
  ]
  writeFileSync(manifestPath,JSON.stringify(rows.map(r=>({...r,status:'original',edition:'V5',drive_file_id:'test'}))))
  for (const name of ['Entirely renamed','Mini Frank','FrankX Mini Me','Founder']) {
    const r = await resolveCharacter({name},{manifestPath})
    assert.equal(r.positive_references.length,0)
    assert.equal(r.rejected_lineages[0].use_as_positive_reference,false)
  }
})
