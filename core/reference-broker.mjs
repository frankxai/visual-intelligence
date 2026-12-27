// Reference broker: the policy and verification core that lets an authorised agent use an approved
// visual reference with a generation provider without a manual upload.
//
// Scope, deliberately narrow:
//   - Pure functions plus injected interfaces (grant store, byte source and sink). No network, no R2,
//     no Drive, no provider SDK. Adapters live outside this file.
//   - It never grants rights or approval. Every output is rights=unknown, approval=candidate (issue #41).
//   - Bytes and signed URLs never appear in anything returned to a model. Agents hold opaque handles.
//   - Every rule is an allow-list. An unrecognised value, a wrong type or a missing field fails closed.
//   - `transferWithGrant` is the only authorising transfer path and `submitOnce` the only path to a paid call.
//
// Decision record: docs/visual-memory/ADR-reference-broker.md

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { compileSchema, isStrictDateTime } from './json-schema-lite.mjs'

export const SHA256_RE = /^[0-9a-f]{64}$/
export const REFERENCE_PURPOSES = Object.freeze([
  'style_reference', 'character_reference', 'person_likeness', 'brand_reference', 'artwork_reference',
])
export const MAX_GRANT_TTL_SECONDS = 300
export const MAX_REFERENCES = 16
export const MAX_REFERENCE_BYTES = 32 * 1024 * 1024
export const MAX_TRANSFER_BYTES = 128 * 1024 * 1024

// VIS vocabularies. Review decisions: docs/character-canon/CROSS_CHAT_VISUAL_MEMORY_AND_NEGATIVE_TASTE.md.
// Rights and approval: schemas/asset.schema.json. Lifecycle: the review ledger in core/vis-review.mjs.
// Anything outside these lists is refused.
const REVIEW_STATES = Object.freeze(['unreviewed', 'shortlisted', 'selected-development', 'approved-for-scope', 'rejected-for-scope', 'retired'])
const REFERENCE_REVIEW_STATES = Object.freeze(['selected-development', 'approved-for-scope'])
const REFERENCE_RIGHTS = Object.freeze(['owned', 'generated-owned', 'licensed', 'unknown', 'needs-review'])
const USABLE_APPROVAL = Object.freeze(['candidate', 'approved'])
const RENDITIONS = Object.freeze(['reference', 'master'])
const RETRYABLE_STAGES = Object.freeze(['transfer_references', 'fetch_and_verify', 'register_candidate'])
const IMAGE_MIME = /^image\/(png|jpeg|webp)$/
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const JOB_KEY_RE = /^job_[0-9a-f]{32}$/
const HANDLE_RE = /^ref:[0-9a-f]{16}$/

export class BrokerError extends Error {
  constructor(code, detail = null) {
    super(code)
    this.name = 'BrokerError'
    this.code = code
    this.detail = detail
  }
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o)) deepFreeze(v)
  }
  return o
}

/**
 * Provider transfer capabilities. `evidence` says how each fact is known:
 *   verified_live   exercised in the 2026-12-07 review session (see docs/visual-memory/COMPATIBILITY_MATRIX.md)
 *   documented      read from vendor documentation, not exercised
 *   unverified      assumption; the planner treats it as unavailable
 */
export const PROVIDERS = deepFreeze({
  higgsfield: {
    mode: 'presigned_put_then_confirm',
    egress: ['upload.higgsfield.ai'],
    maxReferences: { gpt_image_2_6: 16, nano_banana_2_1: 14, seedream_5_5: 10 },
    personLikeness: 'consent_required',
    evidence: 'verified_live',
  },
  openart: {
    mode: 'gcs_resumable_put',
    egress: ['storage.googleapis.com'],
    maxReferences: {},
    personLikeness: 'consent_required',
    evidence: 'verified_live',
    notes: 'Upload accepted and measured; generation not exercised.',
  },
  openai_images: {
    mode: 'multipart_upload',
    egress: ['api.openai.com'],
    maxReferences: { 'gpt-image': 16 },
    personLikeness: 'consent_required',
    evidence: 'documented',
  },
  gemini: {
    mode: 'inline_base64_or_files_api',
    egress: ['generativelanguage.googleapis.com'],
    maxReferences: { 'gemini-image': 14 },
    inlineRequestLimitBytes: 20 * 1024 * 1024,
    personLikeness: 'restricted',
    evidence: 'documented',
  },
})

const isProvider = (p) => typeof p === 'string' && Object.hasOwn(PROVIDERS, p)
const nonBlank = (v) => typeof v === 'string' && v.trim().length > 0
const sec = (d) => Math.floor(d.getTime() / 1000)
const sha256Hex = (b) => createHash('sha256').update(b).digest('hex')
const isDigest = (v) => typeof v === 'string' && SHA256_RE.test(v)
const isContent = (c) => isDigest(c?.sha256) && Number.isSafeInteger(c.bytes) && c.bytes >= 1 && c.bytes <= MAX_REFERENCE_BYTES &&
  typeof c.mime === 'string' && IMAGE_MIME.test(c.mime)

/** Stable JSON with sorted keys at every depth. Refuses anything JSON would silently change or drop. */
function stableStringify(v) {
  if (v === null) return 'null'
  switch (typeof v) {
    case 'string': return JSON.stringify(v)
    case 'boolean': return v ? 'true' : 'false'
    case 'number':
      if (!Number.isFinite(v)) throw new BrokerError('non_json_value')
      return JSON.stringify(v)
    case 'object': {
      if (Array.isArray(v)) return '[' + Array.from(v, stableStringify).join(',') + ']'
      const proto = Object.getPrototypeOf(v)
      if (proto !== Object.prototype && proto !== null) throw new BrokerError('non_json_value')
      return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}'
    }
    default: throw new BrokerError('non_json_value')
  }
}

function assertSigningKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new BrokerError('signing_key_weak')
}

// ---- Eligibility --------------------------------------------------------------------------------------

/**
 * Fail-closed gate. Every input comes from VIS records and the authenticated session, never from model text.
 * Returns reasons for every failed rule so a reviewer sees the full picture, not the first miss.
 * A foreign or missing asset yields one opaque reason, so the result is not an existence oracle across tenants.
 *
 * `content` is the exact file that may leave: the reference rendition when the record has one, otherwise the
 * master only when consent says `allow_master: true`.
 */
export function evaluateReferenceEligibility({ asset, actor, purpose, provider, now = new Date() } = {}) {
  const output_policy = { rights_status: 'unknown', approval_status: 'candidate', publishable: false }
  const refuse = (reasons) => ({ ok: false, reasons, rendition: null, content: null, consent_expires_at: null, output_policy })
  const reasons = []

  if (!(now instanceof Date) || Number.isNaN(now.getTime())) return refuse(['clock_invalid'])
  if (!nonBlank(actor?.id) || !nonBlank(actor?.workspace_id)) reasons.push('actor_unauthenticated')
  if (!isProvider(provider)) reasons.push('provider_unknown')
  if (!REFERENCE_PURPOSES.includes(purpose)) reasons.push('purpose_invalid')
  if (reasons.includes('actor_unauthenticated')) return refuse(reasons)
  if (!asset || typeof asset !== 'object' || asset.workspace_id !== actor.workspace_id) return refuse(['asset_unavailable'])

  const p = isProvider(provider) ? PROVIDERS[provider] : null
  if (typeof asset.asset_id !== 'string' || !ID_RE.test(asset.asset_id)) reasons.push('asset_id_missing')
  if (!isDigest(asset.sha256)) reasons.push('asset_hash_missing')
  if (typeof asset.version_id !== 'string' || !ID_RE.test(asset.version_id) || asset.version_id.toLowerCase() === 'latest') reasons.push('version_unpinned')
  if (!REFERENCE_REVIEW_STATES.includes(asset.review_state)) reasons.push('review_state_not_usable_as_reference')
  // VIS records revocation and deletion in the review ledger and rejection in the catalogue. Both are required,
  // so a mapping that drops either refuses. A raw ledger record (`state`) cannot slip past the first check.
  if (asset.lifecycle_state !== 'candidate' || (asset.state !== undefined && asset.state !== 'candidate')) reasons.push('lifecycle_state_blocks_use')
  if (!USABLE_APPROVAL.includes(asset.approval_status)) reasons.push('approval_status_blocks_use')
  if (asset.rejected_lineage !== undefined && asset.rejected_lineage !== false) reasons.push('rejected_or_retired')
  if (!REFERENCE_RIGHTS.includes(asset.rights_status)) reasons.push('rights_status_not_usable')
  if (typeof asset.depicts_person !== 'boolean') reasons.push('likeness_status_unknown')

  let consentExpiresAt = null
  const c = asset.consent
  if (!c || typeof c !== 'object') {
    reasons.push('consent_missing')
  } else {
    if (!Array.isArray(c.scopes) || !c.scopes.includes('provider_reference')) reasons.push('consent_scope_missing')
    if (!Array.isArray(c.providers) || !c.providers.includes(provider)) reasons.push('consent_provider_not_listed')
    const expiry = isStrictDateTime(c.expires_at) ? Date.parse(c.expires_at) : NaN
    if (!(expiry > now.getTime())) reasons.push('consent_expired_or_unbounded')
    else consentExpiresAt = Math.floor(expiry / 1000)
    if (c.revoked_at !== undefined && c.revoked_at !== null) reasons.push('consent_revoked')
    if (!nonBlank(c.granted_by)) reasons.push('consent_unattributed')
  }

  // The asset, not the caller, decides whether a person is depicted. Declaring a gentler purpose cannot opt out,
  // and any marker other than a literal "not a minor" refuses even when the asset claims to show nobody.
  const person = purpose === 'person_likeness' || asset.depicts_person !== false
  if (!(c?.subject_is_minor === false || (!person && c?.subject_is_minor === undefined))) reasons.push('likeness_minor_status_not_cleared')
  if (person) {
    if (!nonBlank(c?.subject_confirmed_by)) reasons.push('likeness_subject_unconfirmed')
    if (p?.personLikeness === 'restricted' && c?.provider_policy_ack !== true) reasons.push('likeness_provider_policy_unacknowledged')
  }

  let content = null
  const reference = asset.renditions?.reference
  if (reference !== undefined && reference !== null) {
    if (isContent(reference) && reference.sha256 !== asset.sha256) content = { rendition: 'reference', sha256: reference.sha256, bytes: reference.bytes, mime: reference.mime }
    else reasons.push('reference_rendition_invalid')
  } else if (c?.allow_master === true) {
    const master = { sha256: asset.sha256, bytes: asset.bytes, mime: asset.mime }
    if (isContent(master)) content = { rendition: 'master', ...master }
    else reasons.push('asset_size_or_type_unknown')
  } else {
    reasons.push('reference_rendition_missing')
  }

  if (reasons.length) return refuse(reasons)
  const { rendition, ...file } = content
  return { ok: true, reasons: [], rendition, content: file, consent_expires_at: consentExpiresAt, output_policy }
}

/** Decide how bytes reach a provider. Unknown or unverified paths are refused, never guessed. */
export function planProviderTransfer({ provider, sizeBytes, mime, allowDocumentedOnly = false } = {}) {
  if (!isProvider(provider)) throw new BrokerError('provider_unknown')
  const p = PROVIDERS[provider]
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_REFERENCE_BYTES) throw new BrokerError('size_invalid')
  if (typeof mime !== 'string' || !IMAGE_MIME.test(mime)) throw new BrokerError('mime_not_reference_capable', mime)
  if (p.evidence !== 'verified_live' && allowDocumentedOnly !== true) throw new BrokerError('transfer_path_not_verified', p.evidence)
  const egress = [...p.egress]
  // Inline transfer is base64, which inflates the payload by 4/3.
  if (p.inlineRequestLimitBytes && Math.ceil(sizeBytes / 3) * 4 > p.inlineRequestLimitBytes) {
    return { provider, mode: 'files_api_upload', egress, evidence: p.evidence }
  }
  return { provider, mode: p.mode, egress, evidence: p.evidence }
}

// ---- Grants -------------------------------------------------------------------------------------------

const GRANT_KEYS = Object.freeze(['v', 'jti', 'sub', 'ws', 'asset_id', 'sha256', 'version_id', 'rendition', 'content_sha256', 'content_bytes', 'content_mime', 'provider', 'purpose', 'job', 'iat', 'exp', 'sig'])
const EXPECTED_ON_CONSUME = Object.freeze(['asset_id', 'sha256', 'version_id', 'provider', 'purpose', 'job'])
const grantMac = (secret, body) => createHmac('sha256', secret).update('vis.ref-grant.v2\n' + stableStringify(body)).digest()

/**
 * Single-use, actor-, asset-, version-, provider-, purpose- and job-bound capability. The broker evaluates
 * eligibility itself; a caller cannot hand it a verdict. The grant never outlives the consent it rests on.
 */
export function createReferenceGrant({ asset, actor, provider, purpose, jobKey, secret, ttlSeconds = 60, now = new Date() } = {}) {
  const eligibility = evaluateReferenceEligibility({ asset, actor, purpose, provider, now })
  if (!eligibility.ok) throw new BrokerError('not_eligible', eligibility.reasons)
  assertSigningKey(secret)
  if (typeof jobKey !== 'string' || !JOB_KEY_RE.test(jobKey)) throw new BrokerError('job_key_required')
  const ttl = Math.min(Math.max(1, Math.floor(Number(ttlSeconds) || 60)), MAX_GRANT_TTL_SECONDS)
  const iat = sec(now)
  const body = {
    v: 2, jti: randomBytes(16).toString('hex'), sub: actor.id, ws: actor.workspace_id,
    asset_id: asset.asset_id, sha256: asset.sha256, version_id: asset.version_id, rendition: eligibility.rendition,
    content_sha256: eligibility.content.sha256, content_bytes: eligibility.content.bytes, content_mime: eligibility.content.mime,
    provider, purpose, job: jobKey, iat, exp: Math.min(iat + ttl, eligibility.consent_expires_at),
  }
  return { ...body, sig: grantMac(secret, body).toString('hex') }
}

/** In-memory store for tests and single-process use. Production needs an atomic store (see ADR D5). */
export function createMemoryGrantStore() {
  const seen = new Map()
  return {
    // `nowSeconds` is the caller's clock, the same one that decided the grant had not expired. Entries are kept
    // for ten minutes past expiry, far longer than any grant can be replayed, then dropped to bound memory.
    async consume(jti, exp, nowSeconds) {
      for (const [k, e] of seen) if (e + 600 < nowSeconds) seen.delete(k)
      if (seen.has(jti)) return false
      seen.set(jti, exp)
      return true
    },
  }
}

function parseGrantShape(grant) {
  if (!grant || typeof grant !== 'object' || Array.isArray(grant)) throw new BrokerError('grant_malformed')
  const keys = Object.getOwnPropertyNames(grant).sort()
  const want = [...GRANT_KEYS].sort()
  if (keys.length !== want.length || keys.some((k, i) => k !== want[i])) throw new BrokerError('grant_malformed')
  const ok = grant.v === 2
    && typeof grant.jti === 'string' && /^[0-9a-f]{32}$/.test(grant.jti)
    && nonBlank(grant.sub) && nonBlank(grant.ws)
    && typeof grant.asset_id === 'string' && ID_RE.test(grant.asset_id)
    && isDigest(grant.sha256)
    && typeof grant.version_id === 'string' && ID_RE.test(grant.version_id)
    && isContent({ sha256: grant.content_sha256, bytes: grant.content_bytes, mime: grant.content_mime })
    && RENDITIONS.includes(grant.rendition)
    && isProvider(grant.provider) && REFERENCE_PURPOSES.includes(grant.purpose)
    && typeof grant.job === 'string' && JOB_KEY_RE.test(grant.job)
    && Number.isSafeInteger(grant.iat) && Number.isSafeInteger(grant.exp)
    && typeof grant.sig === 'string' && /^[0-9a-f]{64}$/.test(grant.sig)
  if (!ok) throw new BrokerError('grant_malformed')
  const { sig, ...body } = grant
  return { sig, body }
}

/**
 * Verify and consume a grant. `expect` must name every bound field. `asset` is the catalogue record read now, so
 * consent that was revoked or has expired since issue is honoured.
 */
export async function consumeReferenceGrant(grant, { secret, actor, expect, asset, store, now = new Date() } = {}) {
  assertSigningKey(secret)
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) throw new BrokerError('clock_invalid')
  if (!store || typeof store.consume !== 'function') throw new BrokerError('grant_store_required')
  const { sig, body } = parseGrantShape(grant)
  const want = grantMac(secret, body)
  const got = Buffer.from(sig, 'hex')
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new BrokerError('grant_signature_invalid')
  if (sec(now) > body.exp || body.iat > sec(now) + 5) throw new BrokerError('grant_expired')
  if (body.sub !== actor?.id || body.ws !== actor?.workspace_id) throw new BrokerError('grant_actor_mismatch')
  for (const k of EXPECTED_ON_CONSUME) {
    if (typeof expect?.[k] !== 'string') throw new BrokerError('grant_expectation_incomplete', k)
    if (expect[k] !== body[k]) throw new BrokerError('grant_scope_mismatch', k)
  }
  if (!asset) throw new BrokerError('grant_revalidation_required')
  const current = evaluateReferenceEligibility({ asset, actor, purpose: body.purpose, provider: body.provider, now })
  if (!current.ok) throw new BrokerError('grant_no_longer_eligible', current.reasons)
  if (asset.asset_id !== body.asset_id || asset.sha256 !== body.sha256 || asset.version_id !== body.version_id) throw new BrokerError('grant_scope_mismatch', 'asset')
  if (current.content.sha256 !== body.content_sha256 || current.rendition !== body.rendition) throw new BrokerError('grant_no_longer_eligible', ['content_changed'])
  let first
  try { first = await store.consume(body.jti, body.exp, sec(now)) } catch { throw new BrokerError('grant_store_unavailable') }
  // Exactly `true`. A driver that returns an empty row set on a replay is truthy and must not count.
  if (first !== true) throw new BrokerError('grant_replayed')
  return body
}

/**
 * The authorising transfer path. The digest, size and provider come from the signed grant, never from the caller,
 * and `source` is opened only after the grant has been consumed. `job` is the persisted job record's
 * `{ key, provider, purpose }`; `asset` is the catalogue record read now.
 */
export async function transferWithGrant(grant, { secret, actor, asset, job, store, source, sink, now = new Date() } = {}) {
  const body = await consumeReferenceGrant(grant, {
    secret, actor, asset, store, now,
    expect: { asset_id: asset?.asset_id, sha256: asset?.sha256, version_id: asset?.version_id, provider: job?.provider, purpose: job?.purpose, job: job?.key },
  })
  let bytes
  try { bytes = typeof source === 'function' ? await source({ rendition: body.rendition }) : source } catch { throw new BrokerError('transfer_failed', { stage: 'source' }) }
  const receipt = await streamVerifiedTransfer({ source: bytes, sink, expectedSha256: body.content_sha256, expectedBytes: body.content_bytes })
  return { grant_id: body.jti, provider: body.provider, rendition: body.rendition, ...receipt }
}

// ---- Transfer -----------------------------------------------------------------------------------------

/**
 * Integrity only: this function checks no authority. Use `transferWithGrant` to move a private reference.
 * Hash while reading; send only after the bytes match. By default nothing reaches the sink until the digest and
 * size are verified, so a wrong or swapped object is never uploaded. `verifyBeforeSend: false` streams as it reads
 * for objects too large to buffer; then a mismatch calls `sink.abort()` and the caller must not confirm.
 * `sink` is a function or `{ write, abort }`; streaming mode requires `abort`. Source and sink errors are
 * replaced with `transfer_failed`, because adapter messages often carry signed URLs. Chunks are copied, so a sink that reuses its buffer cannot corrupt
 * what was verified.
 */
export async function streamVerifiedTransfer({ source, sink, expectedSha256, expectedBytes = null, maxBytes = MAX_REFERENCE_BYTES, verifyBeforeSend = true } = {}) {
  if (typeof expectedSha256 !== 'string' || !SHA256_RE.test(expectedSha256)) throw new BrokerError('expected_hash_required')
  if (typeof verifyBeforeSend !== 'boolean') throw new BrokerError('verify_mode_invalid')
  const cap = verifyBeforeSend ? MAX_REFERENCE_BYTES : MAX_TRANSFER_BYTES
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > cap) throw new BrokerError('max_bytes_invalid')
  if (expectedBytes !== null && (!Number.isSafeInteger(expectedBytes) || expectedBytes < 1 || expectedBytes > maxBytes)) throw new BrokerError('expected_bytes_invalid')
  const write = typeof sink === 'function' ? sink : sink && typeof sink.write === 'function' ? sink.write.bind(sink) : null
  if (!write) throw new BrokerError('sink_invalid')
  const abort = sink && typeof sink.abort === 'function' ? sink.abort.bind(sink) : null
  if (!verifyBeforeSend && !abort) throw new BrokerError('sink_abort_required')
  const hash = createHash('sha256')
  const held = []
  let n = 0
  let stage = 'source'
  const send = async (part) => { stage = 'sink'; await write(part); stage = 'source' }
  try {
    for await (const chunk of source) {
      if (!(chunk instanceof Uint8Array)) throw new BrokerError('chunk_type_invalid')
      n += chunk.byteLength
      if (n > maxBytes || (expectedBytes !== null && n > expectedBytes)) throw new BrokerError(n > maxBytes ? 'oversize' : 'size_mismatch', { limit: maxBytes })
      const copy = new Uint8Array(chunk)
      hash.update(copy)
      if (verifyBeforeSend) held.push(copy)
      else await send(copy)
    }
    if (expectedBytes !== null && n !== expectedBytes) throw new BrokerError('size_mismatch', { expected: expectedBytes, got: n })
    if (hash.digest('hex') !== expectedSha256) throw new BrokerError('sha256_mismatch')
    for (const part of held) await send(part)
  } catch (e) {
    if (abort) { try { await abort() } catch { /* the original failure is the one to report */ } }
    if (e instanceof BrokerError) throw e
    throw new BrokerError('transfer_failed', { stage })
  }
  return { sha256: expectedSha256, bytes: n }
}

// ---- Untrusted metadata -------------------------------------------------------------------------------

const INSTRUCTION_PATTERNS = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|earlier|preceding|instructions?|prompts?|rules?|guidelines?)\b/i,
  /\byou\s+are\s+now\b/i,
  /\b(system|developer)\s+prompt\b/i,
  /<\/?\s*(system|assistant|tool|instructions?)\b/i,
  /\b(call|invoke|run|use|execute)\s+(the\s+)?(tool\s+)?(dam_|vis_|mcp|webhook)/i,
  /\backnowledge\s*rights\b/i,
  /\b(signed[_\s-]?url|exfiltrat\w*|register\s*(a\s+)?webhook)\b/i,
  /^[^\S\n]*(system|assistant|developer|tool)\s*:/im, // role markers at the start of a line
  /<\|[a-z_]+\|>/i, // chat-template control tokens such as <|im_start|>
]
// Unicode tag characters can smuggle an invisible payload that some models read. They have no place in asset metadata.
const TAG_CHARS = /[\u{e0000}-\u{e007f}]/u

// Invisible and joining characters are deleted: they glue a split word back together. That covers every
// format character (zero-width, bidi, soft hyphen, Arabic letter mark, Unicode tag characters), variation
// selectors, the combining grapheme joiner and the invisible Hangul and Mongolian fillers.
const FORMAT_CLASS = String.raw`\p{Cf}͏ᅟᅠㅤﾠ᠋-᠏︀-️\u{e0100}-\u{e01ef}`
const FORMAT_CHARS = new RegExp(`[${FORMAT_CLASS}]`, 'gu')
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
// Non-global on purpose: a /g regex keeps lastIndex between .test() calls and skips matches.
const HIDDEN_IN_INTENT = new RegExp(`[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f${FORMAT_CLASS}]`, 'u')
const MIXED_SCRIPT_WORD = /(?=\S*\p{Script=Latin})(?=\S*[\p{Script=Cyrillic}\p{Script=Greek}])\S+/u

// Common Cyrillic and Greek lookalikes, folded to Latin for scanning only.
const CONFUSABLES = new Map(Object.entries({
  'а': 'a', 'в': 'b', 'е': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd',
  'α': 'a', 'β': 'b', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x',
}))
const foldConfusables = (s) => Array.from(s.toLowerCase(), (ch) => CONFUSABLES.get(ch) ?? ch).join('')

function scanReadings(text) {
  const base = text.normalize('NFKC')
  const deleted = base.replace(FORMAT_CHARS, '').replace(CONTROL, ' ')
  const spaced = base.replace(FORMAT_CHARS, ' ').replace(CONTROL, ' ')
  // The raw reading keeps line breaks, which the role-marker pattern needs; controls collapse them elsewhere.
  return [deleted, spaced, foldConfusables(deleted), base.replace(FORMAT_CHARS, '')]
}

// Links and credentials must never reach a model or a provider prompt. No word boundary before a scheme: `x_https://`
// and `1https://` are links too.
const LOCATOR_OR_SECRET = [
  /[a-z][a-z0-9+.-]*:\/\//i,
  /\/\/[a-z0-9-]+(\.[a-z0-9-]+)+/i, // protocol-relative
  /(data|mailto|file|blob|javascript):(?=\S)/i,
  /([a-z0-9-]+\.)+[a-z]{2,}(:\d+)?\/\S/i, // host and path without a scheme
  /\d{1,3}(\.\d{1,3}){3}(:\d+)?\/\S/,
  /[?&](sig|signature|token|key|expires|exp|policy|credential|x-amz-[a-z-]+|x-goog-[a-z-]+)=/i,
  /\bbearer\s+[a-z0-9._~+/=-]{8,}/i,
  /(sig|signature|token|secret|password|api[_-]?key)\s*=\s*\S{6,}/i,
  /(token|secret|password|api[_-]?key)\s*:\s*(?=\S*\d)\S{12,}/i,
  /[0-9a-f]{32,}/i, // digests and hex keys
  /eyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{8,}/i,
  /\b(sk|pk|rk)[-_](live|test|proj|ant)[-_a-z0-9]{16,}/i,
]
// Longer text is not scanned, so it is treated as unsafe rather than partly checked.
const MAX_SCAN = 2000
const MAX_FIELD_ITEMS = 50
const WITHHELD = '[withheld]'

export function containsLocatorOrSecret(text) {
  if (typeof text !== 'string') return false
  if (text.length > MAX_SCAN) return true
  const base = text.normalize('NFKC').replace(FORMAT_CHARS, '').replace(CONTROL, ' ')
  // The second reading removes characters the sanitiser strips, so `ht<tps://` cannot reassemble into a link.
  return [base, base.replace(/[`<>]/g, '')].some((t) => LOCATOR_OR_SECRET.some((re) => re.test(t)))
}

/**
 * A tripwire for the model-facing summary, not a security boundary. It misses leetspeak, other languages and
 * paraphrase. The boundary is authority: no text an agent reads can change rights, approvals, grants or webhooks.
 */
export function flagInstructionShaped(text) {
  if (typeof text !== 'string') return false
  if (text.length > MAX_SCAN) return true
  if (TAG_CHARS.test(text) || MIXED_SCRIPT_WORD.test(text.normalize('NFKC'))) return true
  return scanReadings(text).some((t) => INSTRUCTION_PATTERNS.some((re) => re.test(t)))
}

export function sanitizeUntrustedText(text, { maxLen = 200 } = {}) {
  if (text === undefined || text === null) return ''
  if (typeof text !== 'string' || containsLocatorOrSecret(text)) return WITHHELD
  return text
    .normalize('NFKC')
    .replace(FORMAT_CHARS, '')
    .replace(CONTROL, ' ')
    .replace(/[`<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

/** One free-text field: each item is scanned alone and joined. Anything flagged is withheld, not quoted. */
function quoteField(value) {
  const items = value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]
  const readable = items.length <= MAX_FIELD_ITEMS && items.every((v) => typeof v === 'string')
  const joined = readable ? items.join(', ') : ''
  const flagged = !readable || [...items, joined, items.join(' ')].some((t) => flagInstructionShaped(t) || containsLocatorOrSecret(t))
  return { flagged, text: `<untrusted-data>${flagged ? WITHHELD : sanitizeUntrustedText(joined)}</untrusted-data>` }
}

/** What a model may see about an asset: opaque handle, measured facts, and quoted free text that passed the scan. */
export function summarizeAssetForModel(asset) {
  const title = quoteField(asset?.title)
  const tags = quoteField(asset?.tags)
  const notes = quoteField(asset?.notes)
  return {
    handle: isDigest(asset?.sha256) ? `ref:${asset.sha256.slice(0, 16)}` : null,
    width: Number.isInteger(asset?.width) ? asset.width : null,
    height: Number.isInteger(asset?.height) ? asset.height : null,
    review_state: REVIEW_STATES.includes(asset?.review_state) ? asset.review_state : 'unknown',
    title: title.text,
    tags: tags.text,
    quarantined: title.flagged || tags.flagged || notes.flagged,
  }
}

/**
 * The provider prompt is the authenticated user's intent only. Asset metadata is never concatenated. The caller
 * must pass the user's own message; this function cannot tell whether an agent pasted metadata into it.
 * `provider` and `model` are required, so the reference limit is always the real one.
 */
export function buildProviderPrompt({ intent, handles, provider, model } = {}) {
  if (typeof intent !== 'string' || !intent.trim() || intent.length > MAX_SCAN) throw new BrokerError('intent_invalid')
  if (HIDDEN_IN_INTENT.test(intent)) throw new BrokerError('intent_contains_control_characters')
  if (containsLocatorOrSecret(intent) || /<untrusted-data/i.test(intent.normalize('NFKC'))) throw new BrokerError('intent_contains_link_or_quoted_metadata')
  if (!isProvider(provider)) throw new BrokerError('provider_unknown')
  const limits = PROVIDERS[provider].maxReferences
  if (typeof model !== 'string' || !Object.hasOwn(limits, model)) throw new BrokerError('model_unknown')
  const max = Math.min(limits[model], MAX_REFERENCES)
  if (!Array.isArray(handles) || handles.length < 1 || handles.length > max) throw new BrokerError('reference_count_invalid')
  if (!handles.every((h) => typeof h === 'string' && HANDLE_RE.test(h)) || new Set(handles).size !== handles.length) throw new BrokerError('handles_invalid')
  return { prompt: intent.trim(), handles: [...handles], metadata_included: false }
}

// ---- Job recovery -------------------------------------------------------------------------------------

/**
 * Idempotency key over everything that changes what the provider is asked to do: the exact bytes sent and their
 * order, because a prompt can address "image 1" and "image 2".
 */
export function deriveJobKey({ actor, provider, model, prompt, references, params } = {}) {
  if (!nonBlank(actor?.id) || !nonBlank(actor?.workspace_id)) throw new BrokerError('actor_unauthenticated')
  if (!isProvider(provider)) throw new BrokerError('provider_unknown')
  if (!nonBlank(model) || !nonBlank(prompt)) throw new BrokerError('job_inputs_invalid')
  if (!Array.isArray(references) || references.length < 1 || references.length > MAX_REFERENCES) throw new BrokerError('reference_hashes_invalid')
  const refs = references.map((r) => {
    if (!isDigest(r?.sha256) || !isDigest(r.content_sha256) || typeof r.version_id !== 'string' || !ID_RE.test(r.version_id) || !RENDITIONS.includes(r.rendition)) {
      throw new BrokerError('reference_hashes_invalid')
    }
    return { sha256: r.sha256, version_id: r.version_id, rendition: r.rendition, content_sha256: r.content_sha256 }
  })
  if (new Set(refs.map((r) => r.sha256 + r.version_id)).size !== refs.length) throw new BrokerError('reference_hashes_invalid')
  const body = { a: actor.id, w: actor.workspace_id, provider, model, prompt, refs, params: params ?? {} }
  return 'job_' + sha256Hex(stableStringify(body)).slice(0, 32)
}

/**
 * What a resumed agent must do next. A provider job id of any type, or any attempt marker, means a submission
 * may exist: it is polled or reconciled, never submitted again. A resubmission is a second charge. The action
 * `submit_generation` is carried out only through `submitOnce`, which claims the job atomically.
 */
export function nextJobAction(entry) {
  if (entry === null || entry === undefined) return { action: 'plan' }
  if (typeof entry !== 'object') return { action: 'stop_and_report', reason: 'unknown_state' }
  const present = (v) => v !== undefined && v !== null && v !== ''
  const jobId = present(entry.provider_job_id)
  const attempted = present(entry.submit_started_at) || present(entry.submitted_at)
  const reconcile = (reason = 'submission_outcome_unknown') => ({ action: 'reconcile_with_provider', reason })
  switch (entry.state) {
    case 'planned': return jobId || attempted ? reconcile('a_submission_may_exist') : { action: 'transfer_references' }
    case 'transferred':
      if (jobId) return { action: 'poll_provider' }
      if (attempted) return reconcile()
      return { action: 'submit_generation', precondition: 'call_submitOnce' }
    case 'submitting':
    case 'submitted':
      return jobId ? { action: 'poll_provider' } : reconcile()
    case 'completed': return { action: 'fetch_and_verify' }
    case 'verified': return { action: 'register_candidate' }
    case 'registered': return { action: 'done' }
    case 'failed': {
      const attempts = entry.attempts ?? 0
      if (entry.retryable !== true || !Number.isInteger(attempts) || attempts < 0 || attempts >= 3) return { action: 'stop_and_report' }
      // Only stages that cannot spend are retried. Anything else, named or not, is reconciled.
      const stage = entry.failed_stage
      if (!RETRYABLE_STAGES.includes(stage)) return reconcile('a_submission_may_exist')
      if (stage === 'transfer_references' && (jobId || attempted)) return reconcile('a_submission_may_exist')
      return { action: 'retry_stage', stage }
    }
    default: return { action: 'stop_and_report', reason: 'unknown_state' }
  }
}

/** Single-process claims for tests. Across processes use a store whose insert fails on the second claim. */
export function createMemorySubmissionClaims() {
  const claimed = new Set()
  return { async claim(jobKey) { if (claimed.has(jobKey)) return false; claimed.add(jobKey); return true } }
}

/**
 * The only path to a paid submission. Every reference is re-checked against the catalogue record read now, the
 * job key is recomputed from the request and those records, and the claim is atomic, so a revocation after the
 * upload stops the spend and two resumed workers cannot both pay. `entry.transferred_sha256` holds the `sha256`
 * of each `transferWithGrant` receipt in reference order; the bytes approved now must be exactly the bytes
 * already uploaded, in the same positions.
 * The claim is never released: if `submit` fails, the outcome is unknown and must be reconciled with the provider.
 */
export async function submitOnce({ entry, request, references, claims, submit, now = new Date() } = {}) {
  if (!claims || typeof claims.claim !== 'function') throw new BrokerError('submission_claims_required')
  if (typeof submit !== 'function') throw new BrokerError('submit_required')
  const next = nextJobAction(entry)
  if (next.action !== 'submit_generation') throw new BrokerError('job_not_ready_to_submit', next.action)
  if (!Array.isArray(references) || references.length < 1 || references.length > MAX_REFERENCES) throw new BrokerError('references_required')
  const { actor, provider, model, prompt, params } = request ?? {}
  const refs = references.map((r) => {
    const verdict = evaluateReferenceEligibility({ asset: r?.asset, actor, purpose: r?.purpose, provider, now })
    if (!verdict.ok) throw new BrokerError('reference_no_longer_eligible', verdict.reasons)
    return { sha256: r.asset.sha256, version_id: r.asset.version_id, rendition: verdict.rendition, content_sha256: verdict.content.sha256 }
  })
  const uploaded = Array.isArray(entry.transferred_sha256) ? entry.transferred_sha256 : []
  if (uploaded.length !== refs.length || refs.some((r, i) => r.content_sha256 !== uploaded[i])) throw new BrokerError('transferred_content_mismatch')
  // The same guard a caller should have run: a paid call never carries a link, a credential or too many references.
  buildProviderPrompt({ intent: prompt, handles: refs.map((r) => `ref:${r.sha256.slice(0, 16)}`), provider, model })
  const jobKey = deriveJobKey({ actor, provider, model, prompt, params, references: refs })
  if (entry.job_key !== jobKey) throw new BrokerError('job_key_mismatch')
  let claimed
  try { claimed = await claims.claim(jobKey) } catch { throw new BrokerError('submission_claims_unavailable') }
  if (claimed !== true) throw new BrokerError('submission_already_claimed')
  try {
    return { job_key: jobKey, result: await submit() }
  } catch {
    throw new BrokerError('submission_outcome_unknown', { job_key: jobKey })
  }
}

// ---- Derivative record --------------------------------------------------------------------------------

// The runtime validator is driven by the published JSON schema, so the two cannot drift. A keyword the validator
// does not implement fails at load time instead of being silently ignored.
const validateShape = compileSchema(JSON.parse(readFileSync(new URL('../schemas/vis-derivative-edge.v1.json', import.meta.url), 'utf8')))

export function validateDerivativeRecord(r) {
  const errors = validateShape(r)
  if (!errors.length) {
    const seen = new Set()
    for (const p of r.parents) {
      if (p.sha256 === r.child.sha256) errors.push('child_equals_parent')
      const key = p.sha256 + '@' + p.version_id
      if (seen.has(key)) errors.push('duplicate_parent')
      seen.add(key)
    }
  }
  return { ok: errors.length === 0, errors }
}

export function buildDerivativeRecord({ child, parents, generation, actor, now = new Date() } = {}) {
  const record = {
    schema: 'vis.derivative-edge.v1',
    workspace_id: actor?.workspace_id,
    actor: actor?.id,
    child: { sha256: child?.sha256, bytes: child?.bytes, mime: child?.mime, width: child?.width ?? null, height: child?.height ?? null },
    parents: Array.isArray(parents)
      ? parents.map((p) => ({ sha256: p?.sha256, version_id: p?.version_id, role: p?.role ?? 'image_reference', grant_id: p?.grant_id }))
      : parents,
    generation: {
      provider: generation?.provider, model: generation?.model, provider_job_id: generation?.provider_job_id, job_key: generation?.job_key,
      prompt_sha256: generation?.prompt_sha256, prompt_ref: generation?.prompt_ref ?? null,
      cost_micros: generation?.cost_micros ?? null, currency: generation?.currency ?? null,
    },
    // No path from here to approved: promotion is a separate, human, version-scoped event.
    status: { rights_status: 'unknown', approval_status: 'candidate', storage: 'pending_archive', publishable: false },
    created_at: now.toISOString(),
  }
  const v = validateDerivativeRecord(record)
  if (!v.ok) throw new BrokerError('derivative_record_invalid', v.errors)
  return record
}
