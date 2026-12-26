import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assetPublishGate, executeStorageUpload, exportCloudinaryManifest, exportNftMetadataReport, getAsset, indexProject, openVisDatabase, planAssetDerivatives, planStorageUpload, recordPublication } from '../core/vis-core.mjs'
import { compareAssetPlacements } from '../core/placement-studio.mjs'
import { loadFootage, recordCheck, recordConsent } from '../core/vis-footage-consent.mjs'
import { EXAMPLE_VOCABULARY, buildFootageTemplate, findFootage, importFootage, loadVocabulary, usableFootage } from '../core/vis-footage.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI = path.join(REPO, 'bin', 'vis.mjs')
const vocabulary = loadVocabulary('.', {}, EXAMPLE_VOCABULARY)
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

function project(t, names) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vis consent ü '))
  const folder = path.join(root, 'public', 'images')
  fs.mkdirSync(folder, { recursive: true })
  const shas = names.map(name => { const bytes = Buffer.from(`invented ${name}`); fs.writeFileSync(path.join(folder, name), bytes); return hash(bytes) })
  indexProject({ root })
  const db = openVisDatabase(root)
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const load = (records, options = {}) => { const file = path.join(root, 'in.json'); fs.writeFileSync(file, typeof records === 'string' ? records : JSON.stringify(records)); return importFootage(db, file, { vocabulary, ...options }) }
  return { root, folder, db, shas, load }
}
const record = (sha256, extra = {}) => ({
  schema: 'footage.v1', sha256, media: 'image', width: 10, height: 10, duration_s: null, captured_on: null, work_type: 'carport', stage: 'after',
  description: 'Fertiger Carport.', shows: ['Carport'], vertical_ok: true, people: 'no', plates: 'no', address: 'no',
  described_by: { tool: 'test', model: null, date: '2026-12-26' }, consent: { status: 'unknown', evidence: null, channels: [] }, ...extra,
})
const approve = db => db.exec("UPDATE asset SET rights_status = 'owned', approval_status = 'approved'")
const grant = (db, sha256, channels = ['instagram']) => recordConsent(db, { sha256, status: 'granted', channels, evidence: 'form 1', decidedBy: 'Erika Muster' })
const usable = (db, channel = 'instagram') => usableFootage(db, channel).usable.map(item => item.sha256)

test('1,000 random records: usable never returns one without consent for the channel', t => {
  let state = 7
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647
  const pick = list => list[Math.floor(next() * list.length)]
  const names = Array.from({ length: 1000 }, (_, i) => `f${i}.jpg`)
  const { db, shas, load } = project(t, names)
  const flags = shas.map(() => ({ people: pick(['yes', 'no', 'no', 'unknown']), plates: pick(['no', 'no', 'yes', 'unknown']), address: pick(['no', 'no', 'no', 'unknown']) }))
  assert.equal(load(shas.map((sha, i) => record(sha, flags[i]))).stored, 1000)
  const channels = ['instagram', 'website', 'tiktok']
  const expected = Object.fromEntries(channels.map(channel => [channel, new Set()]))
  const setAsset = db.prepare('UPDATE asset SET rights_status = ?, approval_status = ? WHERE source_hash = ?')
  db.exec('BEGIN')
  shas.forEach((sha, i) => {
    const rights = pick(['owned', 'owned', 'licensed', 'unknown', 'blocked']), approval = pick(['approved', 'approved', 'candidate', 'rejected'])
    setAsset.run(rights, approval, sha)
    let last = 'unknown', list = []
    for (let n = 1 + Math.floor(next() * 3); n > 0; n--) {
      last = pick(['granted', 'granted', 'granted', 'refused', 'withdrawn', 'unknown'])
      list = channels.filter(() => next() < 0.5)
      if (!list.length) list = ['tiktok']
      recordConsent(db, { sha256: sha, status: last, channels: list, evidence: 'form', decidedBy: 'Erika Muster' })
    }
    const checked = next() < 0.5
    if (checked) recordCheck(db, { sha256: sha, checkedBy: 'Erika Muster' })
    const clean = Object.values(flags[i]).every(value => value === 'no') || checked
    if (last === 'granted' && clean && ['owned', 'licensed'].includes(rights) && approval === 'approved') for (const channel of list) expected[channel].add(sha)
  })
  db.exec('COMMIT')
  for (const channel of channels) {
    const got = new Set(usable(db, channel))
    assert.ok(expected[channel].size > 20, 'the test must contain usable files')
    assert.deepEqual([...got].filter(sha => !expected[channel].has(sha)), [], `leak on ${channel}`)
    assert.deepEqual([...got].sort(), [...expected[channel]].sort())
    t.diagnostic(`${channel}: ${got.size} usable, 0 without consent`)
  }
})

test('a file that claims consent or a check stays at unknown', t => {
  const { db, shas: [sha], load } = project(t, ['a.jpg'])
  approve(db)
  const result = load([record(sha, { people: 'yes', checked_by: 'Erika Muster', consent: { status: 'granted', evidence: 'trust me', channels: ['instagram'] } })])
  assert.equal(result.stored, 1)
  assert.equal(result.consent_ignored, 1)
  const entry = loadFootage(db).get(sha)
  assert.equal(entry.consent.status, 'unknown')
  assert.equal(entry.checked_by, null)
  assert.deepEqual(usable(db), [])
})

test('re-import keeps consent, but cannot wave a changed people flag through', t => {
  const { db, shas: [sha], load } = project(t, ['a.jpg'])
  approve(db)
  load([record(sha, { people: 'yes' })])
  grant(db, sha)
  assert.deepEqual(usable(db), [])
  assert.equal(load([record(sha, { people: 'no' })]).needs_check_again, 1)
  assert.deepEqual(usable(db), [])
  recordCheck(db, { sha256: sha, checkedBy: 'Erika Muster' })
  assert.deepEqual(usable(db), [sha])
  load([record(sha, { people: 'yes', plates: 'yes' })])
  assert.deepEqual(usable(db), [])
})

test('withdrawal closes the file at once and history cannot be edited', t => {
  const { db, shas: [sha], load } = project(t, ['a.jpg'])
  approve(db); load([record(sha)]); grant(db, sha)
  assert.deepEqual(usable(db), [sha])
  assert.deepEqual(usable(db, 'website'), [])
  recordConsent(db, { sha256: sha, status: 'withdrawn', decidedBy: 'Erika Muster' })
  assert.deepEqual(usable(db), [])
  assert.throws(() => db.exec("UPDATE footage_consent_event SET status = 'granted'"), /append-only/)
  assert.throws(() => db.exec('DELETE FROM footage_consent_event'), /append-only/)
})

test('a changed or missing file is not usable, and unclear channels are refused', t => {
  const { db, folder, shas: [sha], load } = project(t, ['a.jpg'])
  approve(db); load([record(sha)]); grant(db, sha)
  for (const channel of ['', 'all', '*', '%', 'instagram,website', null, undefined, ['instagram'], '--why']) assert.throws(() => usableFootage(db, channel))
  assert.throws(() => grant(db, sha, ['all']))
  assert.throws(() => recordConsent(db, { sha256: sha, status: 'granted', channels: ['x'], decidedBy: 'Erika Muster' }), /evidence/)
  fs.writeFileSync(path.join(folder, 'a.jpg'), 'someone else now')
  assert.deepEqual(usable(db), [])
  fs.rmSync(path.join(folder, 'a.jpg'))
  assert.deepEqual(usable(db), [])
})

test('the older ways out also need consent for client footage, and other assets are untouched', t => {
  const { db, shas: [sha], load } = project(t, ['a.jpg', 'own.jpg'])
  approve(db)
  const ids = Object.fromEntries(db.prepare('SELECT asset_id, source_hash FROM asset').all().map(row => [row.source_hash, row.asset_id]))
  const cloudinary = () => exportCloudinaryManifest(db, {}).assets.filter(item => item.asset_id === ids[sha]).length
  const planned = () => JSON.stringify(planStorageUpload(db, { target: 'vercel-blob' })).includes(ids[sha])
  assert.equal(cloudinary(), 1)
  load([record(sha)])
  assert.equal(cloudinary(), 0)
  assert.equal(planned(), false)
  grant(db, sha)
  assert.equal(cloudinary(), 0)
  assert.equal(recordPublication(db, { assetId: ids[sha], platform: 'instagram' }).publish_gate.allowed, true)
  assert.equal(recordPublication(db, { assetId: ids[sha], platform: 'website' }).publish_gate.allowed, false)
  grant(db, sha, ['website'])
  assert.equal(cloudinary(), 1)
  assert.equal(assetPublishGate(getAsset(db, ids[sha]), { intendedUse: 'agent handoff' }).allowed, false)
  const own = Object.entries(ids).find(([key]) => key !== sha)[1]
  assert.equal(assetPublishGate(getAsset(db, own), { intendedUse: 'agent handoff' }).allowed, true)
})

test('import stores all or nothing and names each problem', t => {
  const { db, shas: [sha, other], load } = project(t, ['a.jpg', 'b.jpg'])
  const result = load([record(sha), record(other, { stage: 'fertig', vertical_ok: 'yes' })])
  assert.equal(result.errors.length, 1)
  assert.match(result.errors[0].problems.join(), /stage.*vertical_ok/)
  assert.equal(loadFootage(db).size, 0)
  assert.equal(load([record(sha), record(sha)]).errors.length, 1)
  for (const text of ['', '[]', '{', 'null x']) assert.throws(() => load(text))
  assert.equal(load('null').errors.length, 1)
  assert.equal(load([record(sha)], { checkOnly: true }).stored, 1)
  assert.equal(loadFootage(db).size, 0)
  assert.equal(load(`\uFEFF${JSON.stringify(record(sha, { file: 'C:\\Users\\Erika\\Bilder\\a.jpg' }))}\r\n${JSON.stringify(record(other))}\r\n`).stored, 2)
  assert.equal(loadFootage(db).get(sha).record.file, 'a.jpg')
})

test('template: umlauts and spaces, duplicates, empty files and formats VIS cannot read', t => {
  const { root, db, load } = project(t, ['seed.jpg'])
  const inbox = path.join(root, 'Büro Fotos', 'März 2026')
  fs.mkdirSync(inbox, { recursive: true })
  fs.writeFileSync(path.join(inbox, 'Gründach groß.jpg'), 'one')
  fs.writeFileSync(path.join(inbox, 'Kopie.jpg'), 'one')
  fs.writeFileSync(path.join(inbox, 'leer.jpg'), '')
  fs.writeFileSync(path.join(inbox, 'handy.HEIC'), 'x')
  const result = buildFootageTemplate(db, path.join(root, 'Büro Fotos'))
  assert.equal(result.records.length, 1)
  assert.equal(result.duplicates, 1)
  assert.equal(result.unreadable.length, 1)
  assert.deepEqual(result.unsupported, ['März 2026/handy.HEIC'])
  assert.equal(load(result.records).not_described, 1)
  assert.equal(loadFootage(db).size, 0)
  load([record(result.records[0].sha256)])
  assert.equal(buildFootageTemplate(db, path.join(root, 'Büro Fotos')).records.length, 0)
})

test('command line: consent cannot be granted without a terminal, withdrawal can', t => {
  const { root, db, folder, shas: [sha], load } = project(t, ['a.jpg'])
  load([record(sha)])
  const run = (...args) => spawnSync(process.execPath, [CLI, 'footage', ...args, '--root', root], { encoding: 'utf8', input: 'granted\nchecked\n' })
  const refused = run('consent', path.join(folder, 'a.jpg'), '--status', 'granted', '--channel', 'instagram', '--evidence', 'x', '--by', 'Agent')
  assert.equal(refused.status, 1)
  assert.match(refused.stderr, /at a terminal/)
  assert.equal(run('check', sha, '--by', 'Agent').status, 1)
  assert.equal(loadFootage(db).get(sha).consent.status, 'unknown')
  assert.equal(run('consent', sha, '--status', 'withdrawn', '--by', 'Erika Muster').status, 0)
  assert.equal(loadFootage(db).get(sha).consent.status, 'withdrawn')
  assert.equal(run('usable', '--channel').status, 1)
  assert.match(run('find', 'fertiger', 'Carport').stdout, /not usable: consent is withdrawn/)
})

test('footage_find is read-only and no agent tool names consent as something it sets', t => {
  const { root, db, shas: [sha], load } = project(t, ['a.jpg'])
  load([record(sha)])
  const lines = [
    { id: 1, method: 'tools/call', params: { name: 'footage_find', arguments: { query: 'finished carport', consent: { status: 'granted' } } } },
    { id: 2, method: 'tools/call', params: { name: 'footage_find', arguments: { query: 'finished carport', channel: 'instagram' } } },
    { id: 3, method: 'tools/list' },
  ].map(item => JSON.stringify({ jsonrpc: '2.0', ...item })).join('\n')
  const run = spawnSync(process.execPath, [path.join(REPO, 'mcp', 'vis-mcp-server.mjs')], { encoding: 'utf8', input: `${lines}\n`, env: { ...process.env, VIS_ROOT: root, VIS_ENABLE_WRITES: '1', VIS_ENABLE_RIGHTS: '1' } })
  const replies = Object.fromEntries(run.stdout.trim().split('\n').map(line => JSON.parse(line)).map(item => [item.id, item.result]))
  assert.equal(JSON.parse(replies[1].content[0].text).results[0].consent.status, 'unknown')
  assert.equal(JSON.parse(replies[2].content[0].text).total, 0)
  assert.equal(loadFootage(db).get(sha).consent.status, 'unknown')
  assert.deepEqual(replies[3].tools.filter(tool => /footage/.test(tool.name)).map(tool => tool.name), ['footage_find'])
})

test('find: negation, empty and odd questions', t => {
  const { db, shas: [a, b], load } = project(t, ['a.jpg', 'b.jpg'])
  load([record(a, { description: 'Carport mit Kran.' }), record(b, { people: 'yes', plates: 'yes', description: 'Carport mit Schuppen.' })])
  const find = text => findFootage(db, text, { vocabulary }).results.map(item => item.sha256)
  assert.deepEqual(find('Carport ohne Kran'), [b])
  assert.deepEqual(find('Carport ohne Leute und Kennzeichen'), [a])
  assert.deepEqual(find('CARPORT MIT GERÄTESCHUPPEN')[0], b)
  assert.deepEqual(find('Carport mit Gera\u0308teschuppen')[0], b)
  assert.throws(() => find('  '))
  for (const text of ['"; DROP TABLE asset; --', '%%% ***', '日本語', 'x'.repeat(100000)]) assert.ok(Array.isArray(find(text)))
})

test('the new files parse', () => {
  for (const file of ['core/vis-file-hash.mjs', 'core/vis-footage.mjs', 'core/vis-footage-consent.mjs', 'bin/vis-footage-commands.mjs']) assert.equal(spawnSync(process.execPath, ['--check', path.join(REPO, file)]).status, 0)
})

test('found by the hostile tester: plans, swapped files, resized copies, free text, live records', async t => {
  const { root, db, folder, shas: [sha, own], load } = project(t, ['client.jpg', 'hero.jpg', 'small.jpg'])
  approve(db); load([record(sha)])
  const id = Object.fromEntries(db.prepare('SELECT title, primary_path, asset_id FROM asset').all().map(row => [path.basename(row.primary_path), row.asset_id]))
  const gate = (name, options) => assetPublishGate(getAsset(db, id[name]), options).allowed
  // Derivative plans select their own row.
  const plan = () => planAssetDerivatives(db, [id['client.jpg']], { preset: 'website' }).items[0].publish_gate.allowed
  assert.equal(plan(), false)
  // A resized copy follows its original.
  assert.equal(gate('small.jpg', { channel: 'website' }), true)
  db.prepare("INSERT INTO asset_derivative VALUES ('d1', ?, ?, '{}', '2026-01-01')").run(id['client.jpg'], id['small.jpg'])
  assert.equal(gate('small.jpg', { channel: 'website' }), false)
  // Free text does not name a channel.
  grant(db, sha, ['website'])
  assert.equal(gate('client.jpg', { intendedUse: 'instagram reel, link to website' }), false)
  assert.equal(gate('client.jpg', { intendedUse: 'website' }), true)
  assert.equal(gate('small.jpg', { channel: 'website' }), true)
  assert.equal(JSON.stringify(planStorageUpload(db, { target: 'ipfs' })).includes(id['client.jpg']), false)
  // Search says no when rights are blocked, even with consent.
  const found = () => findFootage(db, 'Carport', { vocabulary }).results[0]
  assert.deepEqual(found().cleared_channels, ['website'])
  db.prepare("UPDATE asset SET rights_status = 'blocked' WHERE asset_id = ?").run(id['client.jpg'])
  assert.deepEqual(found().cleared_channels, [])
  approve(db)
  recordConsent(db, { sha256: sha, status: 'withdrawn', decidedBy: 'Erika Muster' })
  // Only a plan can be recorded without consent.
  for (const status of ['live', 'posted', 'Published', 'published']) assert.equal(recordPublication(db, { assetId: id['client.jpg'], platform: 'instagram', status, execute: true }).refused, true, status)
  // Client bytes copied over our own approved file: refused at upload before a rescan, and in every plan after it.
  const file = path.join(folder, 'hero.jpg')
  fs.copyFileSync(path.join(folder, 'client.jpg'), file)
  const realFetch = globalThis.fetch, realGate = process.env.VIS_ENABLE_PUBLISH
  let sent = 0
  globalThis.fetch = async () => { sent++; return { ok: true, json: async () => ({ url: 'https://example.invalid/x' }) } }
  process.env.VIS_ENABLE_PUBLISH = '1'
  try {
    const result = await executeStorageUpload(db, { target: 'vercel-blob', plan: { items: [{ asset_id: id['hero.jpg'], source_path: file, pathname: 'hero.jpg' }] } }, { token: 'test' })
    assert.match(result.refused[0].reason, /without consent/)
    assert.equal(sent, 0)
  } finally {
    globalThis.fetch = realFetch
    if (realGate === undefined) delete process.env.VIS_ENABLE_PUBLISH; else process.env.VIS_ENABLE_PUBLISH = realGate
  }
  assert.equal(gate('hero.jpg', { channel: 'website' }), true)
  indexProject({ root })
  assert.equal(gate('hero.jpg', { channel: 'website' }), false)
  assert.ok(own)
})

test('a "no" ends at a comma and at the thing it names', t => {
  const { db, shas: [a, b], load } = project(t, ['a.jpg', 'b.jpg'])
  load([record(a, { description: 'Carport im Abendlicht.' }), record(b, { people: 'yes', plates: 'yes', description: 'Carport mit Kran und Schuppen.' })])
  const find = text => findFootage(db, text, { vocabulary }).results.map(item => item.sha256)
  for (const text of ['finished carport, no people, evening light', 'fertiger Carport, ohne Personen, Abendlicht', 'carport no people evening light', 'carport no people and evening light', 'Carport ohne Personen und Kennzeichen im Abendlicht', 'Carport ohne Kran und Schuppen']) assert.deepEqual(find(text), [a], text)
})

test('upload plans fill the limit with allowed assets, and presets carry their channel', t => {
  const { db, shas: [sha], load } = project(t, ['client.jpg', 'own.jpg'])
  approve(db); load([record(sha)])
  db.prepare("UPDATE asset SET first_seen_at = '2099-01-01' WHERE source_hash = ?").run(sha)
  assert.equal(planStorageUpload(db, { target: 'vercel-blob', limit: 1 }).plan.items.length, 1)
  const id = db.prepare('SELECT asset_id FROM asset WHERE source_hash = ?').get(sha).asset_id
  const allowed = (preset, intendedUse) => planAssetDerivatives(db, [id], { preset, intendedUse }).items[0].publish_gate.allowed
  assert.equal(allowed('website'), false)
  grant(db, sha, ['website'])
  assert.equal(allowed('website'), true)
  assert.equal(allowed('cloudinary'), true)
  assert.equal(allowed('social'), false)
  assert.equal(allowed('nft'), false)
  assert.equal(allowed('website', 'tiktok clip'), false)
})

test('automatic routing checks consent per destination, and one unreadable file does not stop a batch', async t => {
  const { db, folder, shas: [sha], load } = project(t, ['client.jpg', 'own.jpg'])
  approve(db); load([record(sha)])
  db.prepare("UPDATE asset SET tags_json = ? WHERE source_hash = ?").run(JSON.stringify(['arcanea', 'nft-mint-ready']), sha)
  const plan = () => { const { plans } = planStorageUpload(db).plan; return Object.keys(plans).filter(key => JSON.stringify(plans[key] ?? '').includes('client')) }
  assert.deepEqual(plan(), [])
  grant(db, sha, ['nft'])
  assert.deepEqual(plan(), ['ipfs_nft'])
  grant(db, sha, ['website'])
  assert.deepEqual(plan(), ['cloudflare_r2'])
  grant(db, sha, ['nft', 'website'])
  assert.deepEqual(plan(), ['cloudflare_r2', 'ipfs_nft'])

  const own = db.prepare('SELECT asset_id FROM asset WHERE source_hash != ?').get(sha).asset_id
  const realFetch = globalThis.fetch, realGate = process.env.VIS_ENABLE_PUBLISH
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ url: 'https://example.invalid/x' }) })
  process.env.VIS_ENABLE_PUBLISH = '1'
  try {
    // A folder exists but cannot be read as a file, on every system and for every user.
    const items = [folder, path.join(folder, 'own.jpg')].map((source_path, i) => ({ asset_id: own, source_path, pathname: `${i}.jpg` }))
    const result = await executeStorageUpload(db, { target: 'vercel-blob', plan: { items } }, { token: 'test' })
    assert.match(result.refused[0].reason, /could not be read/)
    assert.equal(result.uploaded_count, 1)
  } finally {
    globalThis.fetch = realFetch
    if (realGate === undefined) delete process.env.VIS_ENABLE_PUBLISH; else process.env.VIS_ENABLE_PUBLISH = realGate
  }
})

test('a description that says something is absent does not count as showing it', t => {
  const { db, shas: [a, b, c], load } = project(t, ['a.jpg', 'b.jpg', 'c.jpg'])
  load([record(a, { description: 'Carport without a crane.' }), record(b, { description: 'Carport with a crane.' }), record(c, { description: 'Carport ohne Gerüst, mit Kran.' })])
  const find = text => findFootage(db, text, { vocabulary }).results.map(item => item.sha256)
  assert.deepEqual(find('carport without crane'), [a])
  assert.deepEqual(find('Carport ohne Kran'), [a])
  assert.deepEqual(find('Carport mit Kran').slice(0, 2).sort(), [b, c].sort())
  assert.ok(find('Carport ohne Gerüst').includes(c))
})

test('a channel search reads only the files it shows, and skips changed ones', t => {
  const { db, folder, shas, load } = project(t, ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'])
  approve(db)
  load([record(shas[0]), record(shas[1]), record(shas[2], { work_type: 'fence', description: 'Zaun.', shows: ['Zaun'] }), record(shas[3])])
  for (const i of [0, 1, 2]) grant(db, shas[i])
  grant(db, shas[3], ['website'])
  const opened = [], realOpen = fs.openSync
  t.mock.method(fs, 'openSync', (file, ...rest) => { opened.push(path.basename(String(file))); return realOpen(file, ...rest) })
  const search = () => { opened.length = 0; return findFootage(db, 'Carport', { vocabulary, limit: 1, channel: 'instagram' }).results.map(item => item.sha256) }
  const [first] = search()
  assert.equal(opened.length, 1)
  opened.length = 0
  usableFootage(db, 'website')
  assert.deepEqual(opened, ['d.jpg'])
  // The best match was changed on disk, so the next one takes its place.
  fs.writeFileSync(path.join(folder, first === shas[0] ? 'a.jpg' : 'b.jpg'), 'changed')
  assert.deepEqual(search(), [first === shas[0] ? shas[1] : shas[0]])
})

test('the NFT report opens with consent for nft and only then', t => {
  const { db, shas: [sha], load } = project(t, ['a.jpg'])
  approve(db); load([record(sha)])
  const ready = () => exportNftMetadataReport(db, { query: 'a.jpg' }).guard.mint_ready
  assert.equal(ready(), 0)
  grant(db, sha, ['website'])
  assert.equal(ready(), 0)
  grant(db, sha, ['nft'])
  assert.equal(ready(), 1)
})

test('"nicht" is a no, not a typo for "night"', t => {
  const { db, shas: [a, b], load } = project(t, ['a.jpg', 'b.jpg'])
  load([record(a, { description: 'Carport bei Nacht.' }), record(b, { stage: 'during', description: 'Carport im Bau.' })])
  const find = text => findFootage(db, text, { vocabulary }).results.map(item => item.sha256)
  assert.deepEqual(find('Carport nicht fertig'), [b])
  assert.deepEqual(find('carport not finished'), [b])
  assert.equal(find('Carport bei Nahct')[0], a)
})

test('placement frames open only for the channel they serve', t => {
  const { db, shas: [sha], load } = project(t, ['a.jpg'])
  approve(db); load([record(sha)])
  const id = db.prepare('SELECT asset_id FROM asset').get().asset_id
  const open = frameId => compareAssetPlacements(db, { frameId, assetIds: [id] }).candidates[0].publish_gate.allowed
  const frames = ['frankx-hero', 'arcanea-lore-card', 'starlight-og-social']
  assert.deepEqual(frames.map(open), [false, false, false])
  grant(db, sha, ['website'])
  assert.deepEqual(frames.map(open), [true, false, false])
  grant(db, sha, ['nft'])
  assert.deepEqual(frames.map(open), [false, true, false])
})

test('command line: a template on stdout is valid JSON and skipped files are named on stderr', t => {
  const { root } = project(t, ['seed.jpg'])
  const inbox = path.join(root, 'handy')
  fs.mkdirSync(inbox)
  fs.writeFileSync(path.join(inbox, 'phone.HEIC'), 'x')
  fs.writeFileSync(path.join(inbox, 'leer.jpg'), '')
  const run = spawnSync(process.execPath, [CLI, 'footage', 'template', inbox, '--root', root], { encoding: 'utf8' })
  assert.deepEqual(JSON.parse(run.stdout), [])
  assert.match(run.stderr, /phone\.HEIC/)
  assert.match(run.stderr, /leer\.jpg/)
})

test('"not vertical" leaves out tall files, not landscape files that could be cropped', t => {
  const { db, shas: [tall, wide, noSize, noSizeWide], load } = project(t, ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'])
  load([
    record(tall, { width: 1080, height: 1920 }), record(wide, { width: 1920, height: 1080 }),
    record(noSize, { width: null, height: null }), record(noSizeWide, { width: null, height: null, vertical_ok: false }),
  ])
  const find = text => findFootage(db, text, { vocabulary }).results.map(item => item.sha256).sort()
  for (const text of ['carport not vertical', 'Carport nicht hochkant']) assert.deepEqual(find(text), [wide, noSizeWide].sort(), text)
  assert.deepEqual(find('Carport hochkant'), [tall, wide, noSize].sort())
})
