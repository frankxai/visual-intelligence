/**
 * footage.v1: descriptions of client photos and videos, stored beside the asset record and linked
 * by sha256. Template, import, find and usable. Import never sets consent or a person's check.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { assetPublishGate, detectDimensions, detectMediaType, loadConfig, walkMediaFiles } from './vis-core.mjs'
import { hashFile } from './vis-file-hash.mjs'
import { CHECK_FIELDS, attachFootageChannels, loadFootage, normalizeChannel } from './vis-footage-consent.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const EXAMPLE_VOCABULARY = path.join(HERE, '..', 'templates', 'footage-vocabulary.example.json')
const STAGES = ['before', 'during', 'after', 'detail', 'team', 'unknown']
const YES_NO = ['yes', 'no', 'unknown']
const MAX_IMPORT_BYTES = 64 * 1024 * 1024
/** Camera files a phone writes that VIS does not index. They are reported, not silently skipped. */
const UNSUPPORTED = new Set(['.heic', '.heif', '.dng', '.tif', '.tiff', '.avi', '.mkv', '.mts'])

// Files

function probe(filePath, media) {
  if (media === 'image') {
    const { width, height } = detectDimensions(filePath, fs.readFileSync(filePath), path.extname(filePath).toLowerCase())
    return { width: width || null, height: height || null, duration_s: null }
  }
  const run = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation:format=duration', '-of', 'json', path.resolve(filePath)], { encoding: 'utf8', timeout: 30000 })
  try {
    const data = JSON.parse(run.stdout)
    const stream = data.streams[0]
    const turned = (stream.side_data_list || []).some(item => Math.abs(Number(item.rotation)) % 180 === 90)
    const [width, height] = turned ? [stream.height, stream.width] : [stream.width, stream.height]
    const duration = Number(data.format?.duration)
    return { width: width || null, height: height || null, duration_s: Number.isFinite(duration) ? Math.round(duration * 100) / 100 : null }
  } catch { return { width: null, height: null, duration_s: null } }
}

export function buildFootageTemplate(db, folder, config = loadConfig()) {
  const base = path.resolve(folder)
  if (!fs.existsSync(base) || !fs.statSync(base).isDirectory()) throw new Error(`Not a folder: ${folder}`)
  const known = loadFootage(db)
  const seen = new Set()
  const result = { records: [], already_described: 0, duplicates: 0, unreadable: [], unsupported: [] }
  for (const name of fs.readdirSync(base, { recursive: true })) {
    if (UNSUPPORTED.has(path.extname(String(name)).toLowerCase())) result.unsupported.push(String(name).split(path.sep).join('/'))
  }
  for (const file of walkMediaFiles(base, { ...config, containWithin: true })) {
    const media = detectMediaType(path.extname(file), config)
    if (media !== 'image' && media !== 'video') continue
    const relative = path.relative(base, file).split(path.sep).join('/')
    try {
      if (!fs.statSync(file).size) throw new Error('empty file')
      const sha256 = hashFile(file)
      if (known.has(sha256)) { result.already_described++; continue }
      if (seen.has(sha256)) { result.duplicates++; continue }
      seen.add(sha256)
      result.records.push({
        schema: 'footage.v1', file: relative, sha256, media, ...probe(file, media), captured_on: null,
        work_type: 'unknown', stage: 'unknown', description: null, shows: [], vertical_ok: null,
        people: 'unknown', plates: 'unknown', address: 'unknown', described_by: null,
        consent: { status: 'unknown', evidence: null, channels: [] },
      })
    } catch (error) { result.unreadable.push({ file: relative, error: error.message }) }
  }
  return result
}

// Vocabulary

export function loadVocabulary(root, config = {}, override = null) {
  const configured = override || config.footage?.vocabulary
  const file = configured ? path.resolve(root, configured) : EXAMPLE_VOCABULARY
  let vocabulary
  try { vocabulary = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch (error) { throw new Error(`Cannot read vocabulary ${path.basename(file)}: ${error.message}`) }
  const ids = new Set()
  for (const list of ['work_types', 'terms']) {
    if (!Array.isArray(vocabulary[list])) throw new Error(`Vocabulary needs a list called ${list}`)
    for (const entry of vocabulary[list]) {
      if (!entry?.id || !Array.isArray(entry.de) || !Array.isArray(entry.en)) throw new Error(`Vocabulary entry needs id, de and en: ${JSON.stringify(entry)}`)
      if (ids.has(entry.id)) throw new Error(`Vocabulary id used twice: ${entry.id}`)
      ids.add(entry.id)
    }
  }
  return vocabulary
}

// Import

function readImport(file) {
  const size = fs.statSync(file).size
  if (!size) throw new Error('The file is empty')
  if (size > MAX_IMPORT_BYTES) throw new Error('The file is over 64 MB. Split it and import the parts.')
  const bytes = fs.readFileSync(file)
  // Windows PowerShell writes UTF-16 when output is redirected.
  const text = (bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString('utf16le') : bytes.toString('utf8')).replace(/^\uFEFF/, '').trim()
  let data
  try { data = JSON.parse(text) } catch (error) {
    try { data = text.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line)) } catch { throw new Error(`Not valid JSON: ${error.message}`) }
  }
  const records = Array.isArray(data) ? data : Array.isArray(data?.records) ? data.records : [data]
  if (!records.length) throw new Error('The file has no records')
  return records
}

export function checkFootageRecord(input, vocabulary) {
  const problems = []
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { problems: ['not an object'] }
  const number = key => { if (input[key] != null && !(typeof input[key] === 'number' && Number.isFinite(input[key]) && input[key] >= 0)) problems.push(`${key} must be a number or null`) }
  const oneOf = (key, values) => { if (!values.includes(input[key])) problems.push(`${key} must be one of: ${values.map(String).join(', ')}`) }
  if (input.schema !== 'footage.v1') problems.push('schema must be footage.v1')
  if (typeof input.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(input.sha256)) problems.push('sha256 must be 64 lower-case hex characters')
  oneOf('media', ['image', 'video'])
  for (const key of ['width', 'height', 'duration_s']) number(key)
  if (input.captured_on != null && !(typeof input.captured_on === 'string' && /^\d{4}-\d{2}-\d{2}/.test(input.captured_on) && !Number.isNaN(Date.parse(input.captured_on)))) problems.push('captured_on must be a date or null')
  oneOf('work_type', ['unknown', null, ...vocabulary.work_types.map(entry => entry.id)])
  oneOf('stage', STAGES)
  if (typeof input.description !== 'string' || !input.description.trim() || input.description.length > 1000) problems.push('description must be one or two sentences')
  if (!Array.isArray(input.shows) || input.shows.some(item => typeof item !== 'string')) problems.push('shows must be a list of words')
  oneOf('vertical_ok', [true, false, null])
  for (const key of CHECK_FIELDS) oneOf(key, YES_NO)
  if (!input.described_by || typeof input.described_by !== 'object' || !input.described_by.tool || !input.described_by.date) problems.push('described_by needs at least tool and date')
  if (problems.length) return { problems }
  const { tool, model = null, date, language } = input.described_by
  // A full local path can hold a person's name, so only the relative path or the file name is kept.
  const slashed = typeof input.file === 'string' ? input.file.replace(/\\/g, '/') : null
  const file = slashed && (/^([a-z]:|\/)/i.test(slashed) || slashed.split('/').includes('..')) ? slashed.split('/').pop() : slashed
  return {
    problems,
    record: {
      schema: 'footage.v1', file, sha256: input.sha256, media: input.media, width: input.width ?? null, height: input.height ?? null,
      duration_s: input.duration_s ?? null, captured_on: input.captured_on ?? null, work_type: input.work_type ?? 'unknown', stage: input.stage,
      description: input.description.trim(), shows: input.shows.map(item => item.trim()).filter(Boolean), vertical_ok: input.vertical_ok,
      people: input.people, plates: input.plates, address: input.address,
      described_by: { tool: String(tool), model: model == null ? null : String(model), date: String(date), ...(language ? { language: String(language) } : {}) },
    },
  }
}

/**
 * Checks every record first and stores all or none. Consent and checked_by in the file are ignored.
 * When an import changes people, plates or address, the earlier check no longer holds. If consent
 * exists by then, the changed value cannot open the file on its own: it goes back to "unknown".
 */
export function importFootage(db, file, { vocabulary, checkOnly = false } = {}) {
  const inputs = readImport(file)
  const result = { stored: 0, changed: 0, unchanged: 0, not_described: 0, consent_ignored: 0, needs_check_again: 0, not_in_catalog: 0, check_only: checkOnly, errors: [] }
  const accepted = new Map()
  inputs.forEach((input, index) => {
    if (input && typeof input === 'object' && input.schema === 'footage.v1' && input.description == null && input.described_by == null) { result.not_described++; return }
    const { problems, record } = checkFootageRecord(input, vocabulary)
    if (!problems.length && accepted.has(record.sha256)) problems.push('sha256 appears twice in this file')
    if (problems.length) { result.errors.push({ record: index + 1, file: typeof input?.file === 'string' ? input.file.split(/[\\/]/).pop() : null, problems }); return }
    if ((input.consent && (input.consent.status ?? 'unknown') !== 'unknown') || input.checked_by) result.consent_ignored++
    accepted.set(record.sha256, record)
  })
  if (result.errors.length) return result
  const inCatalog = db.prepare('SELECT 1 FROM asset WHERE source_hash = ? LIMIT 1')
  const insert = db.prepare('INSERT INTO footage_record (sha256, record_json, imported_at) VALUES (?, ?, ?)')
  const update = db.prepare('UPDATE footage_record SET record_json = ?, checked_by = ?, checked_at = ?, imported_at = ? WHERE sha256 = ?')
  const at = new Date().toISOString()
  db.exec('BEGIN IMMEDIATE')
  try {
    const known = loadFootage(db)
    for (const [sha256, record] of accepted) {
      if (!inCatalog.get(sha256)) result.not_in_catalog++
      const before = known.get(sha256)
      if (!before) { insert.run(sha256, JSON.stringify(record), at); result.stored++; continue }
      const moved = CHECK_FIELDS.filter(key => before.record[key] !== record[key])
      if (moved.length && (before.consent.status !== 'unknown' || before.checked_by)) {
        for (const key of moved) if (record[key] === 'no') record[key] = 'unknown'
        result.needs_check_again++
      }
      if (JSON.stringify(before.record) === JSON.stringify(record) && !moved.length) { result.unchanged++; continue }
      update.run(JSON.stringify(record), moved.length ? null : before.checked_by, moved.length ? null : before.checked_at, at, sha256)
      result.changed++
    }
    db.exec(checkOnly ? 'ROLLBACK' : 'COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
  return result
}

// Words

const fold = text => String(text ?? '').normalize('NFC').toLowerCase()
  .replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
const words = text => fold(text).match(/[a-z0-9]+/g) || []
/** Light stem for German and English: enough for plurals and cases, blunt on purpose. */
const stem = word => {
  if (word.length < 5) return word
  const cut = word.replace(/(ungen|ung|ings?|ern|em|en|er|es|ed|e|n|s)$/, '')
  return cut.length >= 4 ? cut : word
}
const stems = text => words(text).map(stem)

/** Typing distance with swapped neighbours, stops once it passes max. */
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let older = [], previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], older[j - 2] + 1)
    }
    if (Math.min(...row) > max) return max + 1
    older = previous; previous = row
  }
  return previous[b.length]
}

/** Words for the fixed footage.v1 fields. Trade words belong in the client's vocabulary file. */
const FIELD_WORDS = {
  'stage:before': ['vorher', 'davor bild', 'vor baubeginn', 'vor beginn', 'ausgangszustand', 'altzustand', 'before', 'before shot', 'prior to work'],
  'stage:during': ['waehrend', 'waehrend der montage', 'im bau', 'baustelle', 'rohbau', 'montage', 'aufbau', 'einbau', 'installation', 'during', 'in progress', 'under construction', 'being built', 'assembly', 'installing', 'mounting', 'fitting'],
  'stage:after': ['fertig', 'fertiggestellt', 'nachher', 'abgeschlossen', 'endzustand', 'finished', 'completed', 'after', 'done', 'final result'],
  'stage:detail': ['detail', 'detailaufnahme', 'nahaufnahme', 'makro', 'close up', 'closeup', 'macro'],
  'stage:team': ['team', 'teamfoto', 'teambild', 'mannschaftsfoto', 'gruppenfoto', 'belegschaft', 'team photo', 'group photo', 'staff photo'],
  'people:yes': ['personen', 'person', 'leute', 'menschen', 'mitarbeiter', 'monteur', 'handwerker', 'arbeiter', 'kollegen', 'gesichter', 'people', 'persons', 'workers', 'crew', 'installers', 'fitters', 'staff', 'faces'],
  'people:no': ['menschenleer', 'niemand', 'nobody', 'no one', 'unattended'],
  'plates:yes': ['kennzeichen', 'nummernschild', 'autokennzeichen', 'number plate', 'license plate', 'licence plate', 'plates'],
  'address:yes': ['adresse', 'hausnummer', 'strassenschild', 'address', 'house number', 'street sign'],
  'vertical:yes': ['hochkant', 'hochformat', 'vertikal', 'vertical', 'vertically', 'portrait', 'portrait format', '9 16', 'reel', 'story', 'tiktok'],
  'media:video': ['video', 'videos', 'clip', 'film', 'filmaufnahme', 'footage clip'],
  'media:image': ['foto', 'fotos', 'bild', 'bilder', 'photo', 'picture', 'image', 'still'],
}
const NEGATIONS = new Set(['ohne', 'kein', 'keine', 'keinen', 'keiner', 'keinem', 'nicht', 'no', 'not', 'without', 'zero'])
const JOINERS = new Set(['und', 'oder', 'noch', 'and', 'or', 'nor'])
const STOPWORDS = new Set(('der die das den dem des ein eine einen einem einer eines und oder mit im in am an auf aus bei beim vom von zum zur zu fuer ueber unter vor nach ist sind wird werden wo wie was ich wir suche brauche bitte drauf drin dran drauf sichtbar nutzbar geeignet zeig zeige mir alle aufnahme aufnahmen format '
  + 'the a an of on in at to for with and or by from is are be it its that this we i need find show me shot shots visible usable suitable going being').split(' '))

function buildLexicon(vocabulary) {
  const phrases = new Map()
  const single = new Map()
  const entries = new Map()
  let longest = 1
  const add = (text, id) => {
    const list = stems(text)
    if (!list.length) return
    longest = Math.max(longest, list.length)
    const key = list.join(' ')
    if (!phrases.has(key)) phrases.set(key, id)
    if (list.length === 1 && !single.has(key)) single.set(key, id)
  }
  for (const [kind, list] of [['work', vocabulary.work_types], ['term', vocabulary.terms]]) {
    for (const entry of list) {
      const id = `${kind}:${entry.id}`
      entries.set(id, entry)
      for (const text of [...entry.de, ...entry.en]) add(text, id)
    }
  }
  for (const [id, list] of Object.entries(FIELD_WORDS)) for (const text of list) add(text, id)
  const parts = [...single.keys()].filter(key => key.length >= 4 && /^[a-z]+$/.test(key)).sort((a, b) => b.length - a.length)
  return { phrases, single, entries, longest, parts, fuzzy: [...single.keys()].filter(key => key.length >= 5) }
}

/** Splits a German compound into known parts. The last part carries the meaning, so it may stand alone. */
function splitCompound(word, lexicon) {
  const ids = []
  let rest = word
  while (rest.length >= 4) {
    const part = lexicon.parts.find(key => rest.endsWith(key) || (key.length >= 5 && rest.endsWith(`${key}e`)))
    if (!part) break
    ids.unshift(lexicon.single.get(part))
    rest = rest.slice(0, rest.lastIndexOf(part)).replace(/(?<=.{4})s$/, '')
  }
  if (rest.length >= 4) {
    const part = lexicon.parts.find(key => rest.startsWith(key))
    if (part) ids.unshift(lexicon.single.get(part))
    else if (ids.length && rest === word) return []
  }
  return ids
}

/** Reads text into concepts, longest phrase first. Typos are only forgiven in questions. */
function readConcepts(text, lexicon, { forgiving = false } = {}) {
  const tokens = words(text)
  const list = tokens.map(stem)
  const found = []
  for (let i = 0; i < list.length;) {
    let size = Math.min(lexicon.longest, list.length - i)
    let id = null
    for (; size > 0; size--) if ((id = lexicon.phrases.get(list.slice(i, i + size).join(' ')))) break
    if (id) { found.push({ at: i, size, ids: [id], sure: 1 }); i += size; continue }
    const word = list[i]
    let ids = [], sure = 0.8
    if (word.length >= 7) ids = splitCompound(word, lexicon)
    if (!ids.length && forgiving && word.length >= 5 && !STOPWORDS.has(tokens[i]) && !NEGATIONS.has(tokens[i])) {
      const max = word.length >= 9 ? 2 : 1
      let best = max + 1, hit = null
      for (const key of lexicon.fuzzy) { const d = distance(word, key, max); if (d < best) { best = d; hit = key } }
      if (hit) ids = [lexicon.single.get(hit)]
    }
    found.push({ at: i, size: 1, ids: [...new Set(ids)], sure, word, token: tokens[i] })
    i++
  }
  return { tokens, found }
}

/** Reads concepts and whether the text says they are absent. Used for questions and descriptions. */
function readStatements(text, lexicon, options) {
  const statements = [], leftover = []
  /** "no people and evening light" still wants evening light: "and" only carries a "no" to things. */
  const carries = id => /^(people|plates|address):/.test(id) || (id.startsWith('term:') && !lexicon.entries.get(id)?.group)
  // A comma or full stop starts a new statement, so a "no" never reaches past it.
  for (const clause of String(text).split(/[,;.!?\n]+/)) {
    let reach = 0, joined = false, afterNo = false
    for (const item of readConcepts(clause, lexicon, options).found) {
      if (!item.ids.length && NEGATIONS.has(item.token)) { reach = 2; joined = false; continue }
      if (afterNo && JOINERS.has(item.token)) { reach = 2; joined = item.token === 'und' || item.token === 'and'; continue }
      if (item.ids.length) {
        const absent = reach > 0 && (!joined || item.ids.every(carries))
        for (const id of item.ids) statements.push({ id, sure: item.sure, absent })
        reach = 0; joined = false; afterNo = absent
        continue
      }
      if (reach) { reach--; continue }
      if (!STOPWORDS.has(item.token) && item.word.length > 1) leftover.push(item.word)
    }
  }
  return { statements, leftover }
}

/** A question becomes wanted concepts, unwanted concepts and leftover words. */
export function parseQuestion(text, lexicon) {
  const wanted = new Map(), unwanted = new Set()
  const { statements, leftover } = readStatements(text, lexicon, { forgiving: true })
  for (const { id, sure, absent } of statements) absent ? unwanted.add(id) : wanted.set(id, Math.max(sure, wanted.get(id) || 0))
  if (unwanted.has('people:yes')) { unwanted.delete('people:yes'); wanted.delete('people:yes'); wanted.set('people:no', 1) }
  for (const field of ['plates', 'address']) if (unwanted.delete(`${field}:yes`)) wanted.set(`${field}:no`, 1)
  return { wanted, unwanted, leftover: [...new Set(leftover)] }
}

// Search

const WEIGHT = { work: 3, term: 2, stage: 2, people: 1.5, plates: 1.5, address: 1.5, vertical: 1.5, media: 1 }

function indexRecord(entry, lexicon) {
  const { record } = entry
  const text = [record.description, ...(record.shows || [])].join(' . ')
  const concepts = new Set(readStatements(text, lexicon).statements.filter(item => !item.absent).map(item => item.id))
  const work = record.work_type && record.work_type !== 'unknown' ? `work:${record.work_type}` : null
  if (work) concepts.add(work)
  const groups = new Set([...concepts].map(id => lexicon.entries.get(id)?.group).filter(Boolean))
  return { entry, concepts, groups, work, words: new Set(stems(text)), folder: fold(record.file) }
}

/** Whether something the question rules out is there, by the description or by a fixed field. */
function isPresent(id, doc) {
  const [kind, value] = id.split(':')
  const { record } = doc.entry
  if (kind === 'stage' || kind === 'media') return record[kind] === value || doc.concepts.has(id)
  if (kind === 'vertical') {
    // vertical_ok only says a crop would work, which is true of many landscape shots. The shape decides.
    return record.width && record.height ? record.height > record.width : record.vertical_ok === true
  }
  return doc.concepts.has(id)
}

/** Points for one wanted concept, or null when the record rules itself out. */
function pointsFor(id, doc, lexicon) {
  const [kind, value] = id.split(':')
  const { record } = doc.entry
  if (kind === 'people' || kind === 'plates' || kind === 'address') return record[kind] === value ? 1 : record[kind] === 'unknown' ? 0 : value === 'no' ? null : -0.5
  if (kind === 'vertical') return record.vertical_ok === true ? 1 : record.vertical_ok === false ? null : 0
  if (kind === 'media') return record.media === value ? 1 : -1
  if (kind === 'stage') return record.stage === value ? 1 : doc.concepts.has(id) ? 0.7 : record.stage === 'unknown' ? 0 : -0.5
  if (kind === 'work') {
    if (doc.work === id) return 1
    if (doc.concepts.has(id)) return 0.6
    return [...doc.concepts].some(other => lexicon.entries.get(other)?.broader === value) ? 0.4 : 0
  }
  if (doc.concepts.has(id)) return 1
  const group = lexicon.entries.get(id)?.group
  return group && doc.groups.has(group) ? -0.5 : 0
}

function livePaths(db) {
  const rows = db.prepare(`
SELECT v.sha256, l.absolute_path FROM asset_location l JOIN asset_version v ON v.version_id = l.version_id
WHERE l.exists_now = 1 ORDER BY l.is_primary DESC, l.absolute_path`).all()
  const paths = new Map()
  for (const row of rows) (paths.get(row.sha256) || paths.set(row.sha256, []).get(row.sha256)).push(row.absolute_path)
  return paths
}

function present(entry, file, cleared = entry.cleared) {
  const { record, consent } = entry
  return { ...record, path: file || null, consent, checked_by: entry.checked_by || null, cleared_channels: cleared.channels, not_cleared_because: cleared.reason }
}

export function findFootage(db, question, { vocabulary, limit = 5, channel = null } = {}) {
  const text = String(question ?? '').trim().slice(0, 500)
  if (!text) throw new Error('Say what you are looking for')
  const size = Math.min(100, Math.max(1, Math.trunc(Number(limit)) || 5))
  const lexicon = buildLexicon(vocabulary)
  const { wanted, unwanted, leftover } = parseQuestion(text, lexicon)
  const understood = { wanted: [...wanted.keys()], unwanted: [...unwanted], other_words: leftover }
  const judge = footageJudge(db)
  const only = channel ? normalizeChannel(channel) : null
  const docs = [...loadFootage(db).values()].filter(entry => !only || judge.onRecord(entry).channels.includes(only)).map(entry => indexRecord(entry, lexicon))
  const rarity = new Map(leftover.map(word => [word, Math.log(1 + docs.length / (1 + docs.filter(doc => doc.words.has(word)).length)) / Math.log(1 + docs.length || 2)]))
  const hits = []
  for (const doc of docs) {
    let score = 0
    let out = [...unwanted].some(id => isPresent(id, doc))
    for (const [id, sure] of wanted) {
      const points = pointsFor(id, doc, lexicon)
      if (points === null) { out = true; break }
      score += points * sure * WEIGHT[id.split(':')[0]]
    }
    if (out) continue
    for (const word of leftover) {
      if (doc.words.has(word)) score += 1.5 * rarity.get(word)
      else if (word.length >= 4 && ([...doc.words].some(other => other.includes(word)) || doc.folder.includes(word))) score += 0.5
    }
    if (score > 0) hits.push({ doc, score })
  }
  hits.sort((a, b) => b.score - a.score || a.doc.entry.sha256.localeCompare(b.doc.entry.sha256))
  // Files are read last and only for results that are shown, because hashing large videos is slow.
  const results = []
  for (const { doc, score } of hits) {
    if (results.length === size) break
    const { file, ...cleared } = judge.withFile(doc.entry)
    if (only && !cleared.channels.includes(only)) continue
    results.push({ score: Math.round(score * 100) / 100, ...present(doc.entry, file, cleared) })
  }
  return { question: text, understood, total: hits.length, results }
}

// Usable

/**
 * Judges one file: consent, the person's check, and the existing rights and approval must all agree,
 * and the file on disk must still be the one consent was given for. Returns the channels left.
 */
function footageJudge(db) {
  const assets = new Map()
  const rows = attachFootageChannels(db, db.prepare('SELECT asset_id, source_hash, media_type, rights_status, approval_status FROM asset').all(), { ownHashOnly: true })
  for (const row of rows) (assets.get(row.source_hash) || assets.set(row.source_hash, []).get(row.source_hash)).push(row)
  const paths = livePaths(db)
  const no = reason => ({ channels: [], reason })
  /** Everything except the file itself. Reads no media. */
  const onRecord = entry => {
    if (!entry.cleared.channels.length) return no(entry.cleared.reason)
    const same = assets.get(entry.sha256)
    if (!same) return no('not in the catalog yet, so rights are unknown')
    const channels = entry.cleared.channels.filter(channel => same.every(row => row.footage_channels.includes(channel)))
    if (!channels.length) return no('the original it was made from has no consent')
    const refusal = same.map(row => assetPublishGate(row, { channel: channels[0] })).find(gate => !gate.allowed)
    return refusal ? no(refusal.blockers[0]) : { channels, reason: null }
  }
  /** The full answer. Hashes the file when the record allows any channel. */
  const withFile = entry => {
    const candidates = paths.get(entry.sha256) || []
    const cleared = onRecord(entry)
    if (!cleared.channels.length) return { ...cleared, file: candidates[0] || null }
    const file = candidates.find(candidate => { try { return hashFile(candidate) === entry.sha256 } catch { return false } })
    return file ? { ...cleared, file } : { ...no('file is missing or was changed since consent'), file: candidates[0] || null }
  }
  return { onRecord, withFile }
}

/** Files that may be used on one channel, and the rest with the reason. */
export function usableFootage(db, channelName) {
  const channel = normalizeChannel(channelName)
  const judge = footageJudge(db)
  const usable = [], blocked = []
  for (const entry of loadFootage(db).values()) {
    const onRecord = judge.onRecord(entry)
    const { file, ...cleared } = onRecord.channels.includes(channel) ? judge.withFile(entry) : onRecord
    if (cleared.channels.includes(channel)) usable.push(present(entry, file, cleared))
    else blocked.push({ sha256: entry.sha256, file: entry.record.file ?? null, reason: cleared.reason || `no consent for ${channel}` })
  }
  return { channel, usable, blocked }
}
