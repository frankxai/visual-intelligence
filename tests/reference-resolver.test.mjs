import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import sharp from 'sharp'
import { openLibraryDatabase } from '../core/vis-library.mjs'
import { loadConfig, getIndexPath, openVisDatabaseFile } from '../core/vis-core.mjs'
import { sha256File } from '../core/vis-storage.mjs'
import { manifestBytes, importOriginal } from '../core/vis-intake.mjs'
import { REVIEW_ACTIONS, applyDecision, decisionBytes, decisionTemplate, reviewRecord } from '../core/vis-review.mjs'
import {
  consentRefFor, createSqliteGrantStore, createSqliteSubmissionClaims, describeReferenceFiles, loadReferenceConsent, providerDestination, resolveReferenceAsset,
} from '../core/reference-resolver.mjs'
import { createReferenceGrant, transferWithGrant } from '../core/reference-broker.mjs'
import { compileSchema } from '../core/json-schema-lite.mjs'
import { checkReference } from '../scripts/vis-reference-check.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const FAR = '2099-01-01T00:00:00Z'

// A real catalogue, a real signed intake and real signed review receipts. Only the image and keys are synthetic.
async function setup(t, { rights = 'owned', consentPatch = {}, approve = true, listPreview = true } = {}) {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'vis-resolver-'))
  fs.writeFileSync(path.join(project, 'vis.config.json'), '{}')
  const db = openLibraryDatabase(project, loadConfig(project))
  t.after(() => { db.close(); fs.rmSync(project, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) })
  const key = generateKeyPairSync('ed25519')
  const actor = 'human:reviewer'
  const workspace = 'synthetic-a'
  const publicKey = key.publicKey.export({ format: 'pem', type: 'spki' })
  const destination = providerDestination('higgsfield')
  const policy = {
    workspace,
    reviewers: [{ actor, actions: REVIEW_ACTIONS, destinations: [destination], publicKey }],
    ingesters: [{ actor: 'agent:fixture', publicKey, brands: ['fixture'], sourceKinds: ['diagram'] }],
    channels: [],
    clearances: [],
  }
  const file = path.join(project, 'fixture.png')
  await sharp({ create: { width: 64, height: 48, channels: 3, background: '#264' } }).png().toFile(file)
  const manifest = {
    schema: 'vis.intake.v1', workspace, brand: 'fixture', sourceKind: 'diagram', sourceRef: 'urn:vis:test:r', sourceVersion: '1',
    sourceOwner: 'fixture', title: 'Synthetic plate', sha256: sha256File(file), bytes: fs.statSync(file).size, mime: 'image/png',
    parent: null, run: 'fixture-1', actor: 'agent:fixture', model: null, costMicros: 0, currency: 'EUR', rightsRef: null,
    consentRef: null, folioRef: null, promptRef: null,
  }
  const imported = await importOriginal({
    project, policy, db, objectRoot: path.join(project, 'objects'), file,
    envelope: { manifest, signature: sign(null, manifestBytes(manifest), key.privateKey).toString('base64url') },
  })
  const asset = imported.asset
  db.prepare('UPDATE asset SET rights_status=? WHERE asset_id=?').run(rights, asset)

  // Intake already made the preview rendition a real catalogue has.
  const previewRow = db.prepare("SELECT path FROM asset_rendition WHERE sha256=? AND kind='preview'").get(manifest.sha256)
  const previewFile = path.join(project, previewRow.path)
  const previewSha = sha256File(previewFile)

  const consentDir = path.join(project, 'consent')
  fs.mkdirSync(consentDir)
  const consent = {
    schema: 'vis.reference-consent.v1', consent_id: 'synthetic-1', asset_sha256: listPreview ? [manifest.sha256, previewSha] : [manifest.sha256], depicts_person: false,
    scopes: ['provider_reference'], providers: ['higgsfield'], granted_by: actor, granted_at: '2026-01-01T00:00:00Z',
    expires_at: FAR, revoked_at: null, ...consentPatch,
  }
  const consentFile = path.join(consentDir, 'synthetic-1.json')
  const consentBytes = Buffer.from(JSON.stringify(consent))
  fs.writeFileSync(consentFile, consentBytes)
  const consentRef = consentRefFor('synthetic-1', consentBytes)

  const make = (action, extra = {}) => ({
    ...decisionTemplate(reviewRecord(db, asset), workspace, action, actor),
    destination, campaign: '', note: 'Synthetic review', rightsRef: 'rights:test', consentRef, ...extra,
  })
  const apply = (d) => applyDecision(db, policy, { decision: d, signature: sign(null, decisionBytes(d), key.privateKey).toString('base64url') }, asset)
  if (approve) {
    const d = make('approve_use')
    policy.clearances.push({
      asset, version: d.version, sha256: d.sha256, destination, campaign: '', actions: ['approve_use'],
      technicalStatus: 'passed', technicalRef: 'tech:test', consentRef, rightsRef: 'rights:test', expiresAt: Date.parse(FAR),
    })
    apply(d)
  }
  const resolve = (extra = {}) => resolveReferenceAsset({ db, policy, consentDir, assetId: asset, provider: 'higgsfield', projectRoot: project, ...extra })
  return { project, db, policy, key, asset, consent, consentDir, consentFile, consentRef, manifest, make, apply, resolve, destination, previewFile, previewSha }
}

test('a signed approval with pinned consent resolves and sends only the consented preview', async (t) => {
  const f = await setup(t)
  const out = f.resolve()
  assert.deepEqual(out.reasons, [])
  assert.equal(out.asset.sha256, f.manifest.sha256)
  assert.equal(out.asset.review_state, 'approved-for-scope')

  const actor = { id: 'agent:maker', workspace_id: 'synthetic-a' }
  const secret = randomBytes(32).toString('hex')
  const jobKey = 'job_' + randomBytes(16).toString('hex')
  const grant = createReferenceGrant({ asset: out.asset, actor, provider: 'higgsfield', purpose: 'style_reference', jobKey, secret })
  const store = createSqliteGrantStore(f.db)
  const uploaded = []
  const send = () => transferWithGrant(grant, {
    secret, actor, asset: f.resolve().asset, job: { key: jobKey, provider: 'higgsfield', purpose: 'style_reference' }, store,
    source: () => fs.createReadStream(f.resolve().files.reference), sink: async (c) => uploaded.push(c),
  })
  const receipt = await send()
  assert.equal(receipt.rendition, 'reference')
  assert.equal(createHash('sha256').update(Buffer.concat(uploaded)).digest('hex'), f.previewSha)
  await assert.rejects(send(), { code: 'grant_replayed' })
})

test('a preview leaves only if the consent lists it, and a swapped preview never does', async (t) => {
  const unlisted = await setup(t, { listPreview: false })
  assert.equal(unlisted.resolve().asset.renditions, undefined)
  const run = (f) => checkReference({ db: f.db, policy: f.policy, consentDir: f.consentDir, assetId: f.asset, provider: 'higgsfield', actorId: 'agent:maker', projectRoot: f.project })
  assert.deepEqual(run(unlisted).reasons, ['reference_rendition_missing'])
  const master = await setup(t, { listPreview: false, consentPatch: { allow_master: true } })
  assert.equal(run(master).rendition, 'master')

  const swapped = await setup(t)
  assert.equal(run(swapped).rendition, 'reference')
  await sharp({ create: { width: 32, height: 24, channels: 3, background: '#f00' } }).webp().toFile(swapped.previewFile)
  assert.deepEqual(run(swapped).reasons, ['reference_rendition_missing'])
  assert.equal(describeReferenceFiles({ db: swapped.db, assetId: swapped.asset, projectRoot: swapped.project }).master, swapped.manifest.sha256)
})

test('a catalogue rejection blocks a signed approval', async (t) => {
  const f = await setup(t)
  f.db.prepare("UPDATE asset SET approval_status='rejected' WHERE asset_id=?").run(f.asset)
  const out = checkReference({ db: f.db, policy: f.policy, consentDir: f.consentDir, assetId: f.asset, provider: 'higgsfield', actorId: 'agent:maker', projectRoot: f.project })
  assert.deepEqual(out.reasons, ['approval_status_blocks_use'])
})

test('submission claims admit one winner across two database connections', async (t) => {
  const f = await setup(t)
  const other = openVisDatabaseFile(getIndexPath(f.project, loadConfig(f.project)))
  t.after(() => other.close())
  const a = createSqliteSubmissionClaims(f.db)
  const b = createSqliteSubmissionClaims(other)
  const results = await Promise.all([a, b, a, b].map((s) => s.claim('job_x')))
  assert.equal(results.filter(Boolean).length, 1)
})

test('the grant store admits one consume across two database connections', async (t) => {
  const f = await setup(t)
  const other = openVisDatabaseFile(getIndexPath(f.project, loadConfig(f.project)))
  t.after(() => other.close())
  const a = createSqliteGrantStore(f.db)
  const b = createSqliteGrantStore(other)
  const results = await Promise.all([a, b, a, b].map((s) => s.consume('jti-1', 2000, 1000)))
  assert.deepEqual(results.filter(Boolean).length, 1)
})

test('no approval, another provider, another workspace or unknown provider all refuse', async (t) => {
  const bare = await setup(t, { approve: false })
  assert.deepEqual(bare.resolve().reasons, ['not_approved_for_provider'])
  const f = await setup(t)
  assert.deepEqual(f.resolve({ provider: 'openart' }).reasons, ['not_approved_for_provider'])
  assert.deepEqual(f.resolve({ provider: 'constructor' }).reasons, ['provider_unknown'])
  assert.deepEqual(f.resolve({ assetId: 'vis_missing' }).reasons, ['asset_unavailable'])
  assert.deepEqual(f.resolve({ policy: { ...f.policy, workspace: 'synthetic-b' } }).reasons, ['asset_unavailable'])
})

test('a receipt written into the database by hand does not count', async (t) => {
  const f = await setup(t, { approve: false })
  const forged = f.make('approve_use')
  f.db.prepare('INSERT INTO review_receipt VALUES(?,?,?,?,?,?,?,?)').run(
    forged.nonce, forged.asset, forged.version, 1, 'candidate', JSON.stringify(forged), Buffer.alloc(64).toString('base64url'), Date.now())
  f.policy.clearances.push({
    asset: f.asset, version: forged.version, sha256: forged.sha256, destination: f.destination, campaign: '', actions: ['approve_use'],
    technicalStatus: 'passed', technicalRef: 't', consentRef: f.consentRef, rightsRef: 'rights:test', expiresAt: Date.parse(FAR),
  })
  assert.deepEqual(f.resolve().reasons, ['approval_signature_not_verified'])
})

test('removing the reviewer, lapsing the clearance or changing rights withdraws eligibility', async (t) => {
  const f = await setup(t)
  assert.deepEqual(f.resolve({ policy: { ...f.policy, reviewers: [] } }).reasons, ['approval_signature_not_verified'])
  assert.deepEqual(f.resolve({ policy: { ...f.policy, clearances: [] } }).reasons, ['clearance_missing_or_expired'])
  assert.deepEqual(f.resolve({ now: new Date('2100-01-01T00:00:00Z') }).reasons, ['clearance_missing_or_expired'])
  f.db.prepare("UPDATE asset SET rights_status='blocked' WHERE asset_id=?").run(f.asset)
  assert.deepEqual(f.resolve().reasons, ['rights_status_not_usable'])
})

test('a recorded revocation or a later lifecycle action voids the approval', async (t) => {
  const revoked = await setup(t)
  revoked.apply(revoked.make('revoke_rights'))
  assert.equal(revoked.resolve().ok, false)

  const cycled = await setup(t)
  cycled.apply(cycled.make('archive'))
  assert.deepEqual(cycled.resolve().reasons, ['lifecycle_state_blocks_use'])
  cycled.apply(cycled.make('restore'))
  assert.deepEqual(cycled.resolve().reasons, ['approval_voided_by_lifecycle_change'])
})

test('consent is pinned by digest: edits, swaps, symlinks and unpinned refs refuse', async (t) => {
  const f = await setup(t)
  fs.writeFileSync(f.consentFile, JSON.stringify({ ...f.consent, providers: ['higgsfield', 'gemini'] }))
  assert.deepEqual(f.resolve().reasons, ['consent_record_changed'])
  fs.rmSync(f.consentFile)
  assert.deepEqual(f.resolve().reasons, ['consent_record_unreadable'])
  const elsewhere = path.join(f.project, 'elsewhere.json')
  fs.writeFileSync(elsewhere, JSON.stringify(f.consent))
  // Windows needs a privilege to create links; the rule itself is the same lstat check on every platform.
  let linked = true
  try { fs.symlinkSync(elsewhere, f.consentFile) } catch (error) { if (error.code !== 'EPERM') throw error; linked = false }
  if (linked) assert.deepEqual(f.resolve().reasons, ['consent_record_unreadable'])
  for (const consentRef of ['consent:synthetic-1', 'consent:../elsewhere#sha256:' + 'a'.repeat(64), '', null]) {
    assert.equal(loadReferenceConsent({ consentDir: f.consentDir, consentRef }).reason, 'consent_ref_not_pinned')
  }
})

test('consent that does not cover these bytes, or is incomplete, refuses', async (t) => {
  const other = await setup(t, { consentPatch: { asset_sha256: [createHash('sha256').update('other').digest('hex')] } })
  assert.deepEqual(other.resolve().reasons, ['consent_does_not_cover_these_bytes'])
  const extra = await setup(t, { consentPatch: { note: 'unexpected key' } })
  assert.deepEqual(extra.resolve().reasons, ['consent_record_invalid'])
  const impossibleDate = await setup(t, { consentPatch: { expires_at: '2099-02-31T00:00:00Z' } })
  assert.deepEqual(impossibleDate.resolve().reasons, ['consent_record_invalid'])
})

test('a person photograph needs a confirmed, non-minor subject', async (t) => {
  const unconfirmed = await setup(t, { consentPatch: { depicts_person: true } })
  const run = (f) => checkReference({ db: f.db, policy: f.policy, consentDir: f.consentDir, assetId: f.asset, provider: 'higgsfield', actorId: 'agent:maker', projectRoot: f.project })
  assert.deepEqual(run(unconfirmed).reasons, ['likeness_minor_status_not_cleared', 'likeness_subject_unconfirmed'])
  const minor = await setup(t, { consentPatch: { depicts_person: true, subject_confirmed_by: 'human:reviewer', subject_is_minor: true } })
  assert.deepEqual(run(minor).reasons, ['likeness_minor_status_not_cleared'])
  const cleared = await setup(t, { consentPatch: { depicts_person: true, subject_confirmed_by: 'human:reviewer', subject_is_minor: false } })
  const out = run(cleared)
  assert.equal(out.eligible, true)
  assert.equal(out.transfer.mode, 'presigned_put_then_confirm')
  assert.equal(JSON.stringify(out).includes(cleared.manifest.sha256), false)
})

test('a policy with missing arrays refuses without crashing', async (t) => {
  const f = await setup(t)
  const reviewers = f.policy.reviewers.map(({ actor, publicKey }) => ({ actor, publicKey }))
  assert.deepEqual(f.resolve({ policy: { ...f.policy, reviewers } }).reasons, ['approval_signature_not_verified'])
  const clearances = f.policy.clearances.map(({ actions, ...c }) => c)
  assert.deepEqual(f.resolve({ policy: { ...f.policy, clearances } }).reasons, ['clearance_missing_or_expired'])
})

test('schemas that ask for a rule nothing enforces fail to load', () => {
  for (const schema of [{ type: 'object', additionalProperties: { type: 'string' } }, { type: 'string', format: 'uuid' }, { type: 'string', allOf: [] }, { type: 'float' }]) {
    assert.throws(() => compileSchema(schema), /unsupported/, JSON.stringify(schema))
  }
})

test('the consent template is refused until a human fills it in', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(ROOT, 'schemas/vis-reference-consent.v1.json'), 'utf8'))
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs/visual-memory/consent-sidecar.example.json'), 'utf8'))
  const errors = compileSchema(schema)(example)
  for (const field of ['subject_is_minor', 'granted_by', 'expires_at', 'asset_sha256[0]']) {
    assert.ok(errors.some((e) => e.startsWith(`$.${field}:`)), `${field} must be rejected as shipped`)
  }
})

test('consent sidecars stay out of the public repository', () => {
  const out = execFileSync('git', ['check-ignore', 'data/consent/anyone.json'], { cwd: ROOT, encoding: 'utf8' })
  assert.equal(out.trim(), 'data/consent/anyone.json')
})

test('the check command runs end to end and exits by verdict', async (t) => {
  const f = await setup(t)
  const policyFile = path.join(f.project, 'policy.json')
  fs.writeFileSync(policyFile, JSON.stringify(f.policy))
  const run = (provider) => {
    const args = ['scripts/vis-reference-check.mjs', '--project', f.project, '--policy', policyFile, '--consent-dir', f.consentDir, '--asset', f.asset, '--provider', provider, '--actor', 'agent:maker']
    try {
      return { code: 0, out: execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) }
    } catch (error) {
      return { code: error.status, out: String(error.stdout) }
    }
  }
  const ok = run('higgsfield')
  assert.equal(ok.code, 0)
  assert.equal(JSON.parse(ok.out).eligible, true)
  const refused = run('gemini')
  assert.equal(refused.code, 1)
  assert.deepEqual(JSON.parse(refused.out).reasons, ['not_approved_for_provider'])
})

test('codex 1: a resolution is good only for the provider whose approval was verified', async (t) => {
  const f = await setup(t, { consentPatch: { providers: ['higgsfield', 'openart'] } })
  const out = f.resolve()
  assert.deepEqual(out.asset.consent.providers, ['higgsfield'])
  const actor = { id: 'agent:maker', workspace_id: 'synthetic-a' }
  assert.throws(
    () => createReferenceGrant({ asset: out.asset, actor, provider: 'openart', purpose: 'style_reference', jobKey: 'job_' + 'a'.repeat(32), secret: randomBytes(32).toString('hex') }),
    (e) => e.code === 'not_eligible' && e.detail.includes('consent_provider_not_listed'),
  )
})

test('codex 3: a campaign-scoped approval is not turned into an unrestricted one', async (t) => {
  const f = await setup(t, { approve: false })
  const d = f.make('approve_use', { campaign: 'campaign-a' })
  f.policy.clearances.push({
    asset: f.asset, version: d.version, sha256: d.sha256, destination: f.destination, campaign: 'campaign-a', actions: ['approve_use'],
    technicalStatus: 'passed', technicalRef: 't', consentRef: f.consentRef, rightsRef: 'rights:test', expiresAt: Date.parse(FAR),
  })
  f.apply(d)
  assert.deepEqual(f.resolve().reasons, ['campaign_scoped_approval_unsupported'])
})

test('consent that starts in the future does not apply yet', async (t) => {
  const f = await setup(t, { consentPatch: { granted_at: '2098-01-01T00:00:00Z' } })
  assert.deepEqual(f.resolve().reasons, ['consent_not_yet_effective'])
  assert.equal(f.resolve({ now: new Date('2098-06-01T00:00:00Z') }).ok, true)
})
