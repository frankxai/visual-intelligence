/**
 * Consent for client footage: storage and the one rule that decides whether a file may be used.
 * Imports nothing from the core, so vis-core can use it in every publish gate.
 *
 * A file is cleared for a channel only when a named person granted consent for that channel with
 * evidence, and people, plates and address are each "no" or were checked by a named person.
 * Anything missing or malformed means no.
 */

export const CONSENT_STATUSES = ['unknown', 'granted', 'refused', 'withdrawn']
export const CHECK_FIELDS = ['people', 'plates', 'address']
const CHANNEL_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/
const VAGUE_CHANNELS = new Set(['all', 'any', 'alle', 'everything', 'every', 'unknown', 'none', 'null', 'undefined'])

export function createFootageSchema(db) {
  db.exec(`
CREATE TABLE IF NOT EXISTS footage_record (
  sha256 TEXT PRIMARY KEY,
  record_json TEXT NOT NULL,
  checked_by TEXT,
  checked_at TEXT,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS footage_consent_event (
  event_id INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('unknown', 'granted', 'refused', 'withdrawn')),
  channels_json TEXT NOT NULL,
  evidence TEXT,
  decided_by TEXT NOT NULL,
  decided_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_footage_consent_sha ON footage_consent_event(sha256, event_id);
CREATE TRIGGER IF NOT EXISTS footage_consent_no_update BEFORE UPDATE ON footage_consent_event
BEGIN SELECT RAISE(ABORT, 'consent history is append-only'); END;
CREATE TRIGGER IF NOT EXISTS footage_consent_no_delete BEFORE DELETE ON footage_consent_event
BEGIN SELECT RAISE(ABORT, 'consent history is append-only'); END;
`)
}

export function hasFootageTables(db) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'footage_consent_event'").get())
}

/** One channel name, or an error. There is no name that means every channel. */
export function normalizeChannel(value) {
  const channel = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!CHANNEL_RE.test(channel) || VAGUE_CHANNELS.has(channel)) throw new Error('Name one channel, for example instagram or website')
  return channel
}

const NO_CONSENT = Object.freeze({ status: 'unknown', evidence: null, channels: [] })

function readConsent(row) {
  if (!row) return { ...NO_CONSENT, channels: [] }
  let channels
  try { channels = JSON.parse(row.channels_json) } catch { channels = null }
  if (row.status !== 'granted') return { status: row.status, evidence: row.evidence, channels: [], decided_by: row.decided_by, decided_at: row.decided_at }
  const complete = Array.isArray(channels) && channels.length && String(row.evidence || '').trim() && String(row.decided_by || '').trim()
  if (!complete) return { ...NO_CONSENT, channels: [] }
  return { status: 'granted', evidence: row.evidence, channels, decided_by: row.decided_by, decided_at: row.decided_at }
}

/** Channels this record is cleared for, and why not when there are none. */
export function clearance(record, consent, checkedBy) {
  if (consent?.status !== 'granted') return { channels: [], reason: `consent is ${consent?.status || 'unknown'}` }
  const open = CHECK_FIELDS.filter(field => record?.[field] !== 'no')
  if (open.length && !String(checkedBy || '').trim()) return { channels: [], reason: `${open.join(', ')} not checked by a named person` }
  return { channels: [...consent.channels], reason: null }
}

/** Every footage record with its current consent. The latest event decides. */
export function loadFootage(db) {
  if (!hasFootageTables(db)) return new Map()
  const rows = db.prepare(`
SELECT f.*, e.status, e.channels_json, e.evidence, e.decided_by, e.decided_at
FROM footage_record f
LEFT JOIN footage_consent_event e ON e.event_id = (SELECT MAX(event_id) FROM footage_consent_event WHERE sha256 = f.sha256)`).all()
  return new Map(rows.map(row => {
    let record
    try { record = JSON.parse(row.record_json) } catch { record = {} }
    const consent = readConsent(row.status ? row : null)
    return [row.sha256, { sha256: row.sha256, record, consent, checked_by: row.checked_by, checked_at: row.checked_at, cleared: clearance(record, consent, row.checked_by) }]
  }))
}

/**
 * Adds footage_channels to asset rows that are, contain or come from client footage. Other rows
 * stay as they are. The publish gate reads the field, so client footage cannot pass on rights and
 * approval alone. Every link must allow a channel:
 * - the asset's own hash and the hash of each file now at its paths (a path can be overwritten)
 * - every recorded source in asset_derivative (a resized copy has a new hash but the same people)
 * With ownHashOnly the current paths are left out, for callers that hash the file themselves.
 * Callers that check many rows one by one pass footage, so it is read once.
 */
export function attachFootageChannels(db, assets, { ownHashOnly = false, footage = loadFootage(db) } = {}) {
  if (!footage.size) return assets
  const live = db.prepare('SELECT DISTINCT v.sha256 FROM asset_location l JOIN asset_version v ON v.version_id = l.version_id WHERE l.asset_id = ? AND l.exists_now = 1')
  const sources = db.prepare('SELECT d.source_asset_id AS asset_id, a.source_hash FROM asset_derivative d JOIN asset a ON a.asset_id = d.source_asset_id WHERE d.derived_asset_id = ?')
  for (const asset of assets) {
    if (!asset?.asset_id) continue
    const limits = []
    const queue = [asset], seen = new Set()
    while (queue.length) {
      const item = queue.pop()
      if (seen.has(item.asset_id)) continue
      seen.add(item.asset_id)
      const own = footage.get(item.source_hash)
      if (own) limits.push(own.cleared.channels)
      if (item === asset && !ownHashOnly) {
        for (const { sha256 } of live.all(item.asset_id)) {
          if (sha256 === item.source_hash) continue
          const other = footage.get(sha256)
          if (other) limits.push(other.cleared.channels)
          else if (own) limits.push([])
        }
      }
      queue.push(...sources.all(item.asset_id))
    }
    if (limits.length) asset.footage_channels = limits.reduce((all, list) => all.filter(channel => list.includes(channel)))
  }
  return assets
}

/** Reason the bytes about to leave may not, checked on the file itself rather than the index. */
export function footageFileBlocker(footage, asset, fileSha256, channel) {
  const entry = footage.get(fileSha256)
  if (entry && !entry.cleared.channels.includes(channel)) return `the file is client footage without consent for ${channel}`
  if (Array.isArray(asset?.footage_channels) && fileSha256 !== asset.source_hash) return 'the file was changed since consent'
  return null
}

/** Null when the asset may pass for the channel, otherwise the reason it may not. */
export function footageBlocker(asset, channel) {
  if (!Array.isArray(asset?.footage_channels)) return null
  if (channel && asset.footage_channels.includes(String(channel).trim().toLowerCase())) return null
  return channel ? `no usable consent for channel ${channel}` : 'client footage needs a named channel with consent; see vis footage usable'
}

/** A person records consent. Never call this from an agent tool or an import. */
export function recordConsent(db, { sha256, status, channels = [], evidence = null, decidedBy, at = new Date().toISOString() }) {
  if (!CONSENT_STATUSES.includes(status)) throw new Error(`Consent must be one of: ${CONSENT_STATUSES.join(', ')}`)
  if (!String(decidedBy || '').trim()) throw new Error('Name the person who decided')
  if (!db.prepare('SELECT 1 FROM footage_record WHERE sha256 = ?').get(sha256)) throw new Error('No footage record for this file. Import its description first.')
  const list = status === 'granted' ? [...new Set(channels.map(normalizeChannel))] : []
  if (status === 'granted' && !list.length) throw new Error('Granted consent needs at least one channel')
  if (status === 'granted' && !String(evidence || '').trim()) throw new Error('Granted consent needs evidence, for example where the signed form is kept')
  db.prepare('INSERT INTO footage_consent_event (sha256, status, channels_json, evidence, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sha256, status, JSON.stringify(list), evidence, String(decidedBy).trim(), at)
  return { sha256, status, channels: list, evidence, decided_by: String(decidedBy).trim(), decided_at: at }
}

/** A named person looked at people, plates and address in the file. */
export function recordCheck(db, { sha256, checkedBy, at = new Date().toISOString() }) {
  if (!String(checkedBy || '').trim()) throw new Error('Name the person who checked')
  const result = db.prepare('UPDATE footage_record SET checked_by = ?, checked_at = ? WHERE sha256 = ?').run(String(checkedBy).trim(), at, sha256)
  if (!result.changes) throw new Error('No footage record for this file. Import its description first.')
  return { sha256, checked_by: String(checkedBy).trim(), checked_at: at }
}
