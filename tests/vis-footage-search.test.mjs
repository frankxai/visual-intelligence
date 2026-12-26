import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openVisDatabase, searchAssets } from '../core/vis-core.mjs'
import { EXAMPLE_VOCABULARY, findFootage, importFootage, loadVocabulary } from '../core/vis-footage.mjs'
import { buildRecords, satisfies } from './fixtures/footage/build-records.mjs'
import { QUESTIONS } from './fixtures/footage/questions.mjs'

const ROWS = JSON.parse(fs.readFileSync(new URL('./fixtures/footage/records.json', import.meta.url), 'utf8'))
const vocabulary = loadVocabulary('.', {}, EXAMPLE_VOCABULARY)
const rank = (list, sha) => list.findIndex(item => item === sha) + 1

function seed(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vis-footage-'))
  const db = openVisDatabase(root)
  t.after(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const file = path.join(root, 'records.json')
  fs.writeFileSync(file, JSON.stringify(ROWS.map(row => ({ ...row.record, file: row.file }))))
  const result = importFootage(db, file, { vocabulary })
  assert.deepEqual(result.errors, [])
  assert.equal(result.stored, ROWS.length)
  return db
}

test('the committed records come from the generator and each question has one right file', () => {
  assert.deepEqual(ROWS, JSON.parse(JSON.stringify(buildRecords())))
  assert.ok(ROWS.length >= 200)
  assert.equal(QUESTIONS.length, 30)
  QUESTIONS.forEach((question, index) => {
    const right = ROWS.filter(row => satisfies(row.truth, question.wants))
    assert.equal(right.length, 1, question.ask)
    assert.equal(right[0].answers, index)
  })
})

test('finish test: the right file is in the first five for at least 27 of 30 questions', t => {
  const db = seed(t)
  const misses = []
  let first = 0
  QUESTIONS.forEach((question, index) => {
    const target = ROWS.find(row => row.answers === index).record.sha256
    const place = rank(findFootage(db, question.ask, { vocabulary, limit: 100 }).results.map(item => item.sha256), target)
    if (place === 1) first++
    if (!place || place > 5) misses.push(`${question.ask} (place ${place || 'none'})`)
  })
  t.diagnostic(`new search: ${30 - misses.length} of 30 in the first five, ${first} of 30 first`)
  if (misses.length) t.diagnostic(`missed: ${misses.join('; ')}`)
  assert.ok(30 - misses.length >= 27, misses.join('\n'))
})

test('the same questions against the search that existed before', t => {
  const db = seed(t)
  const add = db.prepare("INSERT INTO asset (asset_id, media_type, title, primary_path, source_hash, tags_json, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, '2026-01-01', '2026-01-01')")
  const score = withText => {
    db.exec('DELETE FROM asset')
    for (const { file, record } of ROWS) add.run(record.sha256, record.media, withText ? `${file} ${record.description}` : file, file, record.sha256, JSON.stringify(withText ? [...record.shows, record.work_type, record.stage] : []))
    return QUESTIONS.filter((question, index) => {
      const place = rank(searchAssets(db, { query: question.ask, maxResults: 5 }).map(item => item.asset_id), ROWS.find(row => row.answers === index).record.sha256)
      return place > 0
    }).length
  }
  t.diagnostic(`old search as it works today, file names only: ${score(false)} of 30`)
  t.diagnostic(`old search if it also saw the descriptions: ${score(true)} of 30`)
})
