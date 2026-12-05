import { test } from 'node:test'
import assert from 'node:assert/strict'
import { prepareAtelierReview } from '../scripts/atelier-review.mjs'

const sha256 = 'a'.repeat(64)
const catalog = () => ({
  asset_id: 'asset_test', version_id: 'v1', rights_status: 'owned', approval_status: 'approved',
})

function image(overrides = {}) {
  const scores = { composition: 5, craft: 4, distinctiveness: 4, briefFit: 5 }
  return {
    sha256, kind: 'native', title: 'Field study', technical: { status: 'pass' },
    canon: { status: 'not-applicable' }, suitability: { store: 'pass' },
    assessments: ['judge-a-1', 'judge-b-1'].map(model => ({ model, sha256, scores: { ...scores } })),
    ...overrides,
  }
}

function batch(candidate = image()) {
  return {
    schema: 'vis.atelier-review.v1',
    images: [candidate],
    collections: [{
      id: 'one', name: 'Field folio', narrative: 'A weather record',
      positioning: 'Desktop wallpapers', channel: 'store', members: [sha256],
    }],
  }
}

test('clear evidence produces a reproducible proposal requiring human review', () => {
  const first = prepareAtelierReview(batch(), catalog)
  assert.deepEqual(first, prepareAtelierReview(batch(), catalog))
  assert.equal(first.proposals[0].state, 'human-review-required')
  assert.equal(first.proposals[0].members[0].meanScore, 4.5)
  assert.match(first.proposalSha256, /^[a-f0-9]{64}$/)
  assert.equal(first.authorization, 'proposal-only')
})

test('unknown catalog rights, derivative and missing second assessment hold the release', () => {
  const candidate = image({ kind: 'derivative', parentSha256: 'b'.repeat(64), assessments: [] })
  const receipt = prepareAtelierReview(batch(candidate), () => null)
  assert.equal(receipt.proposals[0].state, 'held')
  assert.deepEqual(receipt.proposals[0].members[0].flags, [
    'catalog-version-unverified', 'derivative-parent-unverified', 'second-assessment-needed', 'rights-review',
  ])
})

test('disagreement and an absent canon reference are independently held', () => {
  const candidate = image({ canon: { status: 'verified' }, suitability: { web: 'pass' } })
  candidate.assessments[1].scores.craft = 2
  const result = prepareAtelierReview(batch(candidate), catalog).proposals[0]
  assert.equal(result.state, 'held')
  assert.ok(result.members[0].flags.includes('judge-disagreement'))
  assert.ok(result.members[0].flags.includes('canon-reference-missing'))
  assert.ok(result.members[0].flags.includes('channel-review'))
})

test('a different file hash or the same judge twice cannot count toward review', () => {
  const changed = image()
  changed.assessments[1].sha256 = 'b'.repeat(64)
  assert.throws(() => prepareAtelierReview(batch(changed), catalog), /Assessment hash mismatch/)
  const copied = image()
  copied.assessments[1].model = copied.assessments[0].model
  assert.throws(() => prepareAtelierReview(batch(copied), catalog), /Duplicate model revision/)
})

test('duplicate artwork and references outside the measured batch are rejected', () => {
  const repeated = batch()
  repeated.images.push(image())
  assert.throws(() => prepareAtelierReview(repeated, catalog), /duplicate image hash/)
  const unknown = batch()
  unknown.collections[0].members = ['b'.repeat(64)]
  assert.throws(() => prepareAtelierReview(unknown, catalog), /unknown asset/)
})

test('a derivative is eligible only with an approved native parent in the catalog', () => {
  const parentSha256 = 'b'.repeat(64)
  const input = batch(image({ kind: 'derivative', parentSha256 }))
  input.images.push(image({ sha256: parentSha256 }))
  assert.equal(prepareAtelierReview(input, catalog).proposals[0].state, 'human-review-required')
  const parentHeld = hash => hash === parentSha256 ? null : catalog()
  assert.equal(prepareAtelierReview(input, parentHeld).proposals[0].state, 'held')
})
