// Turns authoritative VIS records into the asset shape the reference broker accepts. Nothing here is asserted by
// the caller: approval is a signed, destination-scoped `approve_use` receipt, rights come from the catalogue, and
// consent is a sidecar whose exact bytes that signed decision pins. Read-only against the catalogue.
import { createHash, createPublicKey, verify } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { compileSchema } from './json-schema-lite.mjs'
import { MAX_REFERENCE_BYTES, PROVIDERS } from './reference-broker.mjs'
import { decisionBytes, reviewRecord } from './vis-review.mjs'

const validateConsent = compileSchema(
  JSON.parse(readFileSync(new URL('../schemas/vis-reference-consent.v1.json', import.meta.url), 'utf8')),
)
const CONSENT_REF_RE = /^consent:([a-z0-9][a-z0-9_-]{0,63})#sha256:([0-9a-f]{64})$/
const MAX_CONSENT_BYTES = 16 * 1024
const CLEARED_RIGHTS = new Set(['owned', 'generated-owned', 'licensed'])
// Any of these recorded after an approval voids it. A fresh approval is required.
const LIFECYCLE_ACTIONS = new Set(['archive', 'delete', 'restore', 'revoke_rights'])

/** The review destination a human signs to allow one provider to receive one exact version. */
export const providerDestination = (provider) => `provider-reference:${provider}`

/** The `consentRef` a decision must carry: the id plus the digest of the sidecar bytes the reviewer read. */
export const consentRefFor = (consentId, bytes) => `consent:${consentId}#sha256:${createHash('sha256').update(bytes).digest('hex')}`

export function loadReferenceConsent({ consentDir, consentRef } = {}) {
  const refuse = (reason) => ({ ok: false, reason, consent: null })
  const m = typeof consentRef === 'string' ? CONSENT_REF_RE.exec(consentRef) : null
  if (!m) return refuse('consent_ref_not_pinned')
  if (typeof consentDir !== 'string' || !consentDir) return refuse('consent_dir_required')
  const [, id, digest] = m
  const file = join(consentDir, `${id}.json`)
  let bytes
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > MAX_CONSENT_BYTES) return refuse('consent_record_unreadable')
    bytes = readFileSync(file)
  } catch {
    return refuse('consent_record_unreadable')
  }
  if (createHash('sha256').update(bytes).digest('hex') !== digest) return refuse('consent_record_changed')
  let consent
  try { consent = JSON.parse(bytes.toString('utf8')) } catch { return refuse('consent_record_invalid') }
  if (validateConsent(consent).length || consent.consent_id !== id) return refuse('consent_record_invalid')
  return { ok: true, reason: null, consent }
}

function signatureHolds(policy, row, d) {
  const authority = policy.reviewers?.find((r) => r.actor === d.actor && Array.isArray(r.actions) && r.actions.includes('approve_use'))
  if (!authority?.publicKey || !Array.isArray(authority.destinations) || !authority.destinations.includes(d.destination)) return false
  try {
    const key = createPublicKey(authority.publicKey)
    return key.asymmetricKeyType === 'ed25519' && verify(null, decisionBytes(d), key, Buffer.from(row.signature, 'base64url'))
  } catch {
    return false
  }
}

/** The library's preview rendition of one master, read and hashed now. Never a path outside the project. */
function readPreview(db, projectRoot, masterSha256) {
  try {
    const row = db.prepare("SELECT path, mime_type FROM asset_rendition WHERE sha256 = ? AND kind = 'preview' AND storage = 'local'").get(masterSha256)
    if (!row?.path) return null
    const root = realpathSync(projectRoot)
    const file = resolve(root, row.path)
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_REFERENCE_BYTES) return null
    const inside = relative(root, realpathSync(file))
    if (inside.startsWith('..') || isAbsolute(inside)) return null
    const bytes = readFileSync(file)
    return { file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, mime: row.mime_type }
  } catch {
    return null
  }
}

/** For the person filling in a consent sidecar: the digests of the exact files it can cover. */
export function describeReferenceFiles({ db, assetId, projectRoot }) {
  const record = reviewRecord(db, assetId)
  return { master: record.sha256, preview: readPreview(db, projectRoot, record.sha256)?.sha256 ?? null }
}

/**
 * Resolve one catalogue asset for one provider. The stored receipt is re-verified against the current policy, so
 * a row written into the database by hand, a removed reviewer or a lapsed clearance all refuse.
 *
 * The preview rendition is offered only when the consent lists its digest, so an unsigned or swapped file never
 * becomes the thing that leaves. `files` holds local paths for the transfer adapter; never show it to a model.
 */
export function resolveReferenceAsset({ db, policy, consentDir, assetId, provider, projectRoot, now = new Date() } = {}) {
  const refuse = (...reasons) => ({ ok: false, reasons, asset: null, files: null })
  if (typeof provider !== 'string' || !Object.hasOwn(PROVIDERS, provider)) return refuse('provider_unknown')
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return refuse('clock_invalid')

  let record, workspace
  try {
    workspace = db.prepare('SELECT workspace FROM review_workspace').get()?.workspace
    record = reviewRecord(db, assetId)
  } catch {
    return refuse('asset_unavailable')
  }
  if (!workspace || workspace !== policy?.workspace) return refuse('asset_unavailable')
  if (record.state !== 'candidate') return refuse('lifecycle_state_blocks_use')
  if (!CLEARED_RIGHTS.has(record.rights)) return refuse('rights_status_not_usable')

  const destination = providerDestination(provider)
  const row = record.history.find((h) => {
    const d = h.decision
    return d.action === 'approve_use' && d.destination === destination && d.workspace === workspace &&
      d.asset === record.asset && d.version === record.version && d.sha256 === record.sha256
  })
  if (!row) return refuse('not_approved_for_provider')
  if (record.history.some((h) => h.revision > row.revision && LIFECYCLE_ACTIONS.has(h.decision.action))) {
    return refuse('approval_voided_by_lifecycle_change')
  }
  const d = row.decision
  if (!signatureHolds(policy, row, d)) return refuse('approval_signature_not_verified')
  // Nothing downstream carries a campaign, so honouring one would widen it to every job. Refuse until it does.
  if (d.campaign !== '') return refuse('campaign_scoped_approval_unsupported')
  const clearance = policy.clearances?.find(
    (c) => c.sha256 === d.sha256 && c.version === d.version && c.asset === d.asset && c.destination === d.destination &&
      c.campaign === d.campaign && Array.isArray(c.actions) && c.actions.includes('approve_use') && c.technicalStatus === 'passed' &&
      c.consentRef === d.consentRef && c.rightsRef === d.rightsRef && c.expiresAt > now.getTime(),
  )
  if (!clearance) return refuse('clearance_missing_or_expired')

  const loaded = loadReferenceConsent({ consentDir, consentRef: d.consentRef })
  if (!loaded.ok) return refuse(loaded.reason)
  const c = loaded.consent
  if (Date.parse(c.granted_at) > now.getTime()) return refuse('consent_not_yet_effective')
  if (!c.asset_sha256.includes(record.sha256)) return refuse('consent_does_not_cover_these_bytes')

  const preview = projectRoot ? readPreview(db, projectRoot, record.sha256) : null
  const consented = preview && c.asset_sha256.includes(preview.sha256) ? preview : null
  const approval = db.prepare('SELECT approval_status FROM asset WHERE asset_id = ?').get(record.asset)?.approval_status

  // Grants must not outlive whichever runs out first: the consent or the technical clearance.
  const expires = Math.min(Date.parse(c.expires_at), clearance.expiresAt)
  return {
    ok: true,
    reasons: [],
    files: consented ? { reference: consented.file } : {},
    asset: {
      workspace_id: workspace,
      asset_id: record.asset,
      lifecycle_state: record.state,
      approval_status: approval,
      renditions: consented ? { reference: { sha256: consented.sha256, bytes: consented.bytes, mime: consented.mime } } : undefined,
      sha256: record.sha256,
      version_id: record.version,
      review_state: 'approved-for-scope',
      rights_status: record.rights,
      depicts_person: c.depicts_person,
      bytes: record.bytes,
      mime: record.mime,
      consent: {
        scopes: c.scopes,
        // Only the provider whose signed approval was just verified. The sidecar may list others; each needs its own.
        providers: c.providers.filter((p) => p === provider),
        expires_at: new Date(expires).toISOString(),
        revoked_at: c.revoked_at,
        granted_by: c.granted_by,
        subject_confirmed_by: c.subject_confirmed_by,
        subject_is_minor: c.subject_is_minor,
        provider_policy_ack: c.provider_policy_ack,
        allow_master: c.allow_master,
      },
    },
  }
}

/**
 * Single-use grant store that holds across processes on one host: the primary key makes the second consume fail.
 * A multi-host deployment needs the same contract on a shared database.
 */
export function createSqliteGrantStore(db) {
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('CREATE TABLE IF NOT EXISTS reference_grant_use (jti TEXT PRIMARY KEY, exp INTEGER NOT NULL)')
  return {
    async consume(jti, exp, nowSeconds) {
      db.prepare('DELETE FROM reference_grant_use WHERE exp + 600 < ?').run(nowSeconds)
      return db.prepare('INSERT OR IGNORE INTO reference_grant_use (jti, exp) VALUES (?, ?)').run(jti, exp).changes === 1
    },
  }
}

/** One paid submission per job across processes on one host: the primary key makes the second claim fail. */
export function createSqliteSubmissionClaims(db) {
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('CREATE TABLE IF NOT EXISTS reference_submission_claim (job_key TEXT PRIMARY KEY, claimed_at INTEGER NOT NULL)')
  return {
    async claim(jobKey) {
      return db.prepare('INSERT OR IGNORE INTO reference_submission_claim (job_key, claimed_at) VALUES (?, ?)').run(jobKey, Date.now()).changes === 1
    },
  }
}
