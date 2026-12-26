import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assetPublishGate, exportCloudinaryManifest, getAsset, indexProject, openVisDatabase, planStorageUpload, recordPublication } from '../core/vis-core.mjs'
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
  for (const file of ['core/vis-footage.mjs', 'core/vis-footage-consent.mjs', 'bin/vis-footage-commands.mjs']) assert.equal(spawnSync(process.execPath, ['--check', path.join(REPO, file)]).status, 0)
})
