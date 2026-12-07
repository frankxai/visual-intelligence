// Reference broker: the policy and verification core that lets an authorised agent use an approved
// visual reference with a generation provider without a manual upload.
//
// Scope, deliberately narrow:
//   - Pure functions plus two injected interfaces (grant store, byte source/sink). No network, no R2,
//     no Drive, no provider SDK. Adapters live outside this file.
//   - It never grants rights or approval. Every output is rights=unknown, approval=candidate (issue #41).
//   - Bytes and signed URLs never appear in anything returned to a model. Agents hold opaque handles.
//
// Decision record: docs/visual-memory/ADR-0001-reference-transfer.md

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const SHA256_RE = /^[0-9a-f]{64}$/
export const REFERENCE_PURPOSES = Object.freeze([
  'style_reference', 'character_reference', 'person_likeness', 'brand_reference', 'artwork_reference',
])
export const MAX_GRANT_TTL_SECONDS = 300
export const MAX_REFERENCES = 16
export const MAX_TRANSFER_BYTES = 134217728

export class BrokerError extends Error {
  constructor(code, detail = null) {
    super(code)
    this.name = 'BrokerError'
    this.code = code
    this.detail = detail
  }
}

/**
 * Provider transfer capabilities. `evidence` says how each fact is known:
 *   verified_live   exercised from this repo's session on 2026-12-07 (see docs/visual-memory/COMPATIBILITY_MATRIX.md)
 *   documented      read from the vendor's current documentation the same day, not exercised
 *   unverified      assumption; the planner treats it as unavailable
 */
export const PROVIDERS = Object.freeze({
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
    notes: 'Upload accepted and measured; generation not exercised (account had 0 credits).',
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

const sec = (d) => Math.floor(d.getTime() / 1000)
const sha256Hex = (b) => createHash('sha256').update(b).digest('hex')
const canonical = (o) => JSON.stringify(Object.keys(o).sort().reduce((a, k) => ((a[k] = o[k]), a), {}))

function consentCovers(list, provider) {
  return Array.isArray(list) && (list.includes(provider) || list.includes('*'))
}

/**
 * Fail-closed gate. Every input comes from VIS records and the authenticated session, never from model text.
 * Returns reasons for every failed rule so a reviewer sees the full picture, not the first miss.
 */
export function evaluateReferenceEligibility({ asset, actor, purpose, provider, now = new Date() }) {
  const reasons = []
  const p = PROVIDERS[provider]
  if (!p) reasons.push('provider_unknown')
  if (!REFERENCE_PURPOSES.includes(purpose)) reasons.push('purpose_invalid')
  if (!actor?.id || !actor?.workspace_id) reasons.push('actor_unauthenticated')
  if (!asset || !SHA256_RE.test(asset.sha256 || '')) reasons.push('asset_hash_missing')
  if (asset && actor?.workspace_id && asset.workspace_id !== actor.workspace_id) reasons.push('tenant_mismatch')
  if (!asset?.version_id) reasons.push('version_unpinned')
  if (['rejected', 'retired'].includes(asset?.review_state) || asset?.rejected_lineage === true) reasons.push('rejected_or_retired')
  if (asset?.rights_status === 'blocked') reasons.push('rights_blocked')

  const c = asset?.consent
  if (!c) {
    reasons.push('consent_missing')
  } else {
    if (!Array.isArray(c.scopes) || !c.scopes.includes('provider_reference')) reasons.push('consent_scope_missing')
    if (!consentCovers(c.providers, provider)) reasons.push('consent_provider_not_listed')
    if (!(Date.parse(c.expires_at) > now.getTime())) reasons.push('consent_expired_or_unbounded')
    if (c.revoked_at) reasons.push('consent_revoked')
    if (typeof c.granted_by !== 'string' || !c.granted_by.trim()) reasons.push('consent_unattributed')
  }

  if (purpose === 'person_likeness') {
    if (!c?.subject_confirmed_by) reasons.push('likeness_subject_unconfirmed')
    if (c?.subject_is_minor === true || c?.subject_is_minor === undefined) reasons.push('likeness_minor_status_not_cleared')
    if (p?.personLikeness === 'restricted' && c?.provider_policy_ack !== true) reasons.push('likeness_provider_policy_unacknowledged')
  }

  const ok = reasons.length === 0
  return {
    ok,
    reasons,
    // A rendition is the default; the master leaves the vault only when the record says so explicitly.
    rendition: ok ? (c.allow_master === true ? 'master' : 'reference') : null,
    output_policy: { rights_status: 'unknown', approval_status: 'candidate', publishable: false },
  }
}

/** Decide how bytes reach a provider. Unknown or unverified paths are refused, never guessed. */
export function planProviderTransfer({ provider, sizeBytes, mime = 'image/png', allowDocumentedOnly = false }) {
  const p = PROVIDERS[provider]
  if (!p) throw new BrokerError('provider_unknown')
  if (!Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > MAX_TRANSFER_BYTES) throw new BrokerError('size_invalid')
  if (!/^image\/(png|jpeg|webp)$/.test(mime)) throw new BrokerError('mime_not_reference_capable', mime)
  if (p.evidence !== 'verified_live' && !allowDocumentedOnly) throw new BrokerError('transfer_path_not_verified', p.evidence)
  if (p.inlineRequestLimitBytes && sizeBytes > p.inlineRequestLimitBytes) {
    return { provider, mode: 'files_api_upload', egress: p.egress, evidence: p.evidence }
  }
  return { provider, mode: p.mode, egress: p.egress, evidence: p.evidence }
}

/** Single-use, actor- and asset-bound capability. Short TTL; the signing key never leaves the broker. */
export function createReferenceGrant({ eligibility, actor, asset, provider, purpose, jobKey, secret, ttlSeconds = 60, now = new Date() }) {
  if (!eligibility?.ok) throw new BrokerError('not_eligible', eligibility?.reasons ?? ['no_eligibility'])
  if (typeof secret !== 'string' || secret.length < 32) throw new BrokerError('signing_key_weak')
  if (typeof jobKey !== 'string' || !jobKey) throw new BrokerError('job_key_required')
  const ttl = Math.min(Math.max(1, Math.floor(Number(ttlSeconds) || 60)), MAX_GRANT_TTL_SECONDS)
  const body = {
    v: 1, jti: randomBytes(16).toString('hex'), sub: actor.id, ws: actor.workspace_id,
    sha256: asset.sha256, version_id: asset.version_id, rendition: eligibility.rendition,
    provider, purpose, job: jobKey, iat: sec(now), exp: sec(now) + ttl,
  }
  return { ...body, sig: createHmac('sha256', secret).update('vis.ref-grant.v1\n' + canonical(body)).digest('hex') }
}

export function createMemoryGrantStore() {
  const seen = new Set()
  // Production replacement must be atomic: INSERT ... ON CONFLICT DO NOTHING, or a Durable Object.
  return { async consume(jti) { if (seen.has(jti)) return false; seen.add(jti); return true } }
}

export async function consumeReferenceGrant(grant, { secret, actor, expect, store, now = new Date() }) {
  if (!grant || typeof grant !== 'object' || grant.v !== 1) throw new BrokerError('grant_malformed')
  const { sig, ...body } = grant
  const want = createHmac('sha256', secret).update('vis.ref-grant.v1\n' + canonical(body)).digest()
  const got = Buffer.from(String(sig || ''), 'hex')
  if (got.length !== want.length || !timingSafeEqual(got, want)) throw new BrokerError('grant_signature_invalid')
  if (!(sec(now) <= body.exp) || body.iat > sec(now) + 5) throw new BrokerError('grant_expired')
  if (body.sub !== actor?.id || body.ws !== actor?.workspace_id) throw new BrokerError('grant_actor_mismatch')
  if (expect?.sha256 !== body.sha256 || expect?.provider !== body.provider) throw new BrokerError('grant_scope_mismatch')
  if (!(await store.consume(body.jti))) throw new BrokerError('grant_replayed')
  return body
}

/**
 * Hash while streaming. The sink must be two-phase (upload, then confirm): a mismatch throws, and the caller
 * must not confirm. Higgsfield's media_confirm and S3 multipart completion both fit this shape.
 */
export async function streamVerifiedTransfer({ source, sink, expectedSha256, expectedBytes = null, maxBytes = MAX_TRANSFER_BYTES }) {
  if (!SHA256_RE.test(expectedSha256 || '')) throw new BrokerError('expected_hash_required')
  const hash = createHash('sha256')
  let n = 0
  for await (const chunk of source) {
    n += chunk.byteLength
    if (n > maxBytes) throw new BrokerError('oversize', { limit: maxBytes })
    hash.update(chunk)
    await sink(chunk)
  }
  const digest = hash.digest('hex')
  if (expectedBytes !== null && n !== expectedBytes) throw new BrokerError('size_mismatch', { expected: expectedBytes, got: n })
  if (digest !== expectedSha256) throw new BrokerError('sha256_mismatch', { got: digest })
  return { sha256: digest, bytes: n }
}

// ---- Untrusted metadata -------------------------------------------------------------------------------

const INSTRUCTION_PATTERNS = [
  /ignore\s+(all\s+|any\s+)?(previous|prior|above|earlier)/i,
  /disregard\s+(the\s+)?(above|previous|instructions?)/i,
  /\byou\s+are\s+now\b/i,
  /\bsystem\s+prompt\b/i,
  /<\/?\s*(system|assistant|tool|instructions?)\b/i,
  /\b(call|invoke|run|use|execute)\s+(the\s+)?(tool\s+)?(dam_|vis_|mcp|webhook)/i,
  /\backnowledgeRights\b/i,
  /\b(signed[_\s-]?url|exfiltrat\w*|register\s+a?\s*webhook)\b/i,
]
// Zero-width and bidi formatting characters are deleted (they glue split words back together); C0/C1
// controls become spaces (they separate words). The detector scans both readings.
const ZERO_WIDTH = /[­​-‏‪-‮⁠-⁤⁦-⁩﻿]/g
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g
// Non-global on purpose: a /g regex keeps lastIndex between .test() calls and silently skips matches.
const HIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁤⁦-⁩﻿]/

function scanReadings(text) {
  const base = text.normalize('NFKC')
  return [base.replace(ZERO_WIDTH, '').replace(CONTROL, ' '), base.replace(ZERO_WIDTH, ' ').replace(CONTROL, ' ')]
}

export function flagInstructionShaped(text) {
  return typeof text === 'string' && scanReadings(text).some((t) => INSTRUCTION_PATTERNS.some((re) => re.test(t)))
}

export function sanitizeUntrustedText(text, { maxLen = 200 } = {}) {
  return String(text ?? '')
    .normalize('NFKC')
    .replace(ZERO_WIDTH, '')
    .replace(CONTROL, ' ')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[`<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen)
}

/** What a model may see about an asset: opaque handle, measured facts, and quoted, flagged free text. */
export function summarizeAssetForModel(asset) {
  const flagged = ['title', 'tags', 'notes'].some((f) => flagInstructionShaped(Array.isArray(asset?.[f]) ? asset[f].join(' ') : asset?.[f]))
  const quote = (v) => `<untrusted-data>${sanitizeUntrustedText(Array.isArray(v) ? v.join(', ') : v)}</untrusted-data>`
  return {
    handle: SHA256_RE.test(asset?.sha256 || '') ? `ref:${asset.sha256.slice(0, 16)}` : null,
    width: Number.isFinite(asset?.width) ? asset.width : null,
    height: Number.isFinite(asset?.height) ? asset.height : null,
    review_state: asset?.review_state ?? 'unreviewed',
    title: quote(asset?.title),
    tags: quote(asset?.tags),
    quarantined: flagged,
  }
}

/** The provider prompt is the authenticated user's intent only. Asset metadata is never concatenated. */
export function buildProviderPrompt({ intent, handles }) {
  if (typeof intent !== 'string' || !intent.trim() || intent.length > 2000) throw new BrokerError('intent_invalid')
  if (HIDDEN_CHARS.test(intent)) throw new BrokerError('intent_contains_control_characters')
  if (/https?:\/\//i.test(intent) || /<untrusted-data/i.test(intent)) throw new BrokerError('intent_contains_link_or_quoted_metadata')
  if (!Array.isArray(handles) || handles.length < 1 || handles.length > MAX_REFERENCES) throw new BrokerError('reference_count_invalid')
  return { prompt: intent.trim(), handles: handles.slice(), metadata_included: false }
}

// ---- Job recovery -------------------------------------------------------------------------------------

export function deriveJobKey({ actor, provider, model, prompt, referenceShas, params = {} }) {
  const refs = [...referenceShas].sort()
  if (!refs.length || !refs.every((s) => SHA256_RE.test(s))) throw new BrokerError('reference_hashes_invalid')
  return 'job_' + sha256Hex(canonical({ a: actor.id, w: actor.workspace_id, provider, model, prompt, refs: refs.join(','), params: canonical(params) })).slice(0, 32)
}

/** What a resumed agent must do next. `submitted` without a provider id is ambiguous and is never resubmitted. */
export function nextJobAction(entry) {
  if (!entry) return { action: 'plan' }
  switch (entry.state) {
    case 'planned': return { action: 'transfer_references' }
    case 'transferred':
      if (entry.submitted_at && !entry.provider_job_id) return { action: 'reconcile_with_provider', reason: 'submission_outcome_unknown' }
      return entry.provider_job_id ? { action: 'poll_provider' } : { action: 'submit_generation' }
    case 'submitted': return entry.provider_job_id ? { action: 'poll_provider' } : { action: 'reconcile_with_provider', reason: 'submission_outcome_unknown' }
    case 'completed': return { action: 'fetch_and_verify' }
    case 'verified': return { action: 'register_candidate' }
    case 'registered': return { action: 'done' }
    case 'failed': return (entry.retryable && (entry.attempts ?? 0) < 3) ? { action: 'retry_stage', stage: entry.failed_stage } : { action: 'stop_and_report' }
    default: return { action: 'stop_and_report', reason: 'unknown_state' }
  }
}

// ---- Derivative record --------------------------------------------------------------------------------

const MIMES = new Set(['image/png', 'image/jpeg', 'image/webp'])

export function validateDerivativeRecord(r) {
  const errors = []
  if (r?.schema !== 'vis.derivative-edge.v1') errors.push('schema')
  if (!SHA256_RE.test(r?.child?.sha256 || '')) errors.push('child.sha256')
  if (!Number.isInteger(r?.child?.bytes) || r.child.bytes < 1) errors.push('child.bytes')
  if (!MIMES.has(r?.child?.mime)) errors.push('child.mime')
  if (!Array.isArray(r?.parents) || r.parents.length < 1 || r.parents.length > MAX_REFERENCES) errors.push('parents')
  else {
    for (const [i, p] of r.parents.entries()) {
      if (!SHA256_RE.test(p?.sha256 || '')) errors.push(`parents[${i}].sha256`)
      if (!p?.version_id) errors.push(`parents[${i}].version_id`)
      if (!p?.grant_id) errors.push(`parents[${i}].grant_id`)
      if (p?.sha256 === r.child?.sha256) errors.push('child_equals_parent')
    }
  }
  for (const f of ['provider', 'model', 'provider_job_id', 'job_key']) if (!r?.generation?.[f]) errors.push(`generation.${f}`)
  if (!SHA256_RE.test(r?.generation?.prompt_sha256 || '')) errors.push('generation.prompt_sha256')
  if (r?.status?.rights_status !== 'unknown') errors.push('status.rights_status_must_be_unknown')
  if (r?.status?.approval_status !== 'candidate') errors.push('status.approval_status_must_be_candidate')
  if (r?.status?.publishable !== false) errors.push('status.publishable_must_be_false')
  return { ok: errors.length === 0, errors }
}

export function buildDerivativeRecord({ child, parents, generation, actor, now = new Date() }) {
  const record = {
    schema: 'vis.derivative-edge.v1',
    workspace_id: actor.workspace_id,
    actor: actor.id,
    child: { sha256: child.sha256, bytes: child.bytes, mime: child.mime, width: child.width ?? null, height: child.height ?? null },
    parents: parents.map((p) => ({ sha256: p.sha256, version_id: p.version_id, role: p.role ?? 'image_reference', grant_id: p.grant_id })),
    generation: {
      provider: generation.provider, model: generation.model, provider_job_id: generation.provider_job_id, job_key: generation.job_key,
      prompt_sha256: generation.prompt_sha256, prompt_ref: generation.prompt_ref ?? null,
      cost_micros: Number.isInteger(generation.cost_micros) ? generation.cost_micros : null, currency: generation.currency ?? null,
    },
    // No path from here to approved: promotion is a separate, human, version-scoped event.
    status: { rights_status: 'unknown', approval_status: 'candidate', storage: 'pending_archive', publishable: false },
    created_at: now.toISOString(),
  }
  const v = validateDerivativeRecord(record)
  if (!v.ok) throw new BrokerError('derivative_record_invalid', v.errors)
  return record
}
