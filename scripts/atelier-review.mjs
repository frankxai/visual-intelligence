import { readFileSync, writeFileSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const SHA256 = /^[a-f0-9]{64}$/
const DIMENSIONS = ['composition', 'craft', 'distinctiveness', 'briefFit']
const RIGHTS = new Set(['owned', 'generated-owned', 'licensed'])
const RELEASE_CHANNELS = new Set(['store', 'web', 'instagram', 'tiktok', 'print', 'licensing'])

function requireText(value, label) {
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 2000) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function rightsApproved(row) {
  return RIGHTS.has(row?.rights_status) && row.approval_status === 'approved'
}

function reviewImage(image, channel, byHash, resolveVersion) {
  const row = resolveVersion(image.sha256)
  const judges = image.assessments ?? []
  if (!Array.isArray(judges) || judges.length > 6) throw new Error('Invalid assessments')
  const models = new Set()
  const ratings = judges.map(judge => {
    const model = requireText(judge.model, 'model revision')
    if (models.has(model)) throw new Error('Duplicate model revision')
    models.add(model)
    if (judge.sha256 !== image.sha256) throw new Error('Assessment hash mismatch')
    return DIMENSIONS.map(key => {
      const score = judge.scores?.[key]
      if (!Number.isInteger(score) || score < 1 || score > 5) throw new Error(`Invalid ${key} score`)
      return score
    })
  })

  const disagreement = DIMENSIONS.some((_, index) => {
    const scores = ratings.map(rating => rating[index])
    return Math.max(...scores) - Math.min(...scores) >= 2
  })
  const average = ratings.length
    ? ratings.flat().reduce((sum, score) => sum + score, 0) / (ratings.length * DIMENSIONS.length)
    : null
  const flags = []
  if (!row) flags.push('catalog-version-unverified')
  if (image.kind === 'unconfirmed') flags.push('native-source-unconfirmed')
  if (image.kind === 'derivative') {
    const parent = byHash.get(image.parentSha256)
    if (parent?.kind !== 'native' || !rightsApproved(resolveVersion(parent.sha256))) {
      flags.push('derivative-parent-unverified')
    }
  }
  if (image.technical?.status !== 'pass') flags.push('technical-review')
  if (ratings.length < 2) flags.push('second-assessment-needed')
  if (disagreement) flags.push('judge-disagreement')
  if (average !== null && average < 4) flags.push('editorial-score-below-threshold')
  if (!['not-applicable', 'verified'].includes(image.canon?.status)) flags.push('canon-review')
  if (image.canon?.status === 'verified' && !SHA256.test(image.canon.referenceSha256)) {
    flags.push('canon-reference-missing')
  }
  if (image.suitability?.[channel] !== 'pass') flags.push('channel-review')
  if (!rightsApproved(row)) flags.push('rights-review')
  return {
    sha256: image.sha256,
    title: requireText(image.title, 'image title'),
    assetId: row?.asset_id ?? null,
    versionId: row?.version_id ?? null,
    sourceKind: image.kind,
    parentSha256: image.parentSha256 ?? null,
    meanScore: average === null ? null : Number(average.toFixed(2)),
    models: [...models],
    flags,
  }
}

export function prepareAtelierReview(input, resolveVersion) {
  const { images, collections } = input
  if (input.schema !== 'vis.atelier-review.v1' || !Array.isArray(images) ||
      images.length < 1 || images.length > 250 || !Array.isArray(collections) ||
      collections.length < 1 || collections.length > 20) {
    throw new Error('Invalid Atelier batch')
  }

  const byHash = new Map()
  for (const image of images) {
    if (!SHA256.test(image.sha256) || byHash.has(image.sha256)) throw new Error('Invalid or duplicate image hash')
    if (!['native', 'derivative', 'unconfirmed'].includes(image.kind)) throw new Error('Invalid source kind')
    if (image.parentSha256 !== undefined &&
        (!SHA256.test(image.parentSha256) || image.parentSha256 === image.sha256)) {
      throw new Error('Invalid derivative parent hash')
    }
    byHash.set(image.sha256, image)
  }

  const collectionIds = new Set()
  const proposals = collections.map(collection => {
    const id = requireText(collection.id, 'collection id')
    if (collectionIds.has(id)) throw new Error('Duplicate collection id')
    collectionIds.add(id)
    if (!RELEASE_CHANNELS.has(collection.channel)) throw new Error('Invalid distribution channel')
    const members = collection.members
    if (!Array.isArray(members) || !members.length || new Set(members).size !== members.length) {
      throw new Error('Invalid or repeated collection members')
    }
    const reviewed = members.map(sha256 => {
      const image = byHash.get(sha256)
      if (!image) throw new Error('Collection references an unknown asset')
      return reviewImage(image, collection.channel, byHash, resolveVersion)
    })
    return {
      id,
      name: requireText(collection.name, 'collection name'),
      narrative: requireText(collection.narrative, 'collection narrative'),
      positioning: requireText(collection.positioning, 'commercial positioning'),
      channel: collection.channel,
      members: reviewed,
      state: reviewed.some(image => image.flags.length) ? 'held' : 'human-review-required',
    }
  })
  const receipt = {
    schema: 'vis.atelier-review-receipt.v1',
    imageCount: byHash.size,
    reviewEvidenceSha256: createHash('sha256').update(JSON.stringify(input)).digest('hex'),
    proposals,
    authorization: 'proposal-only',
  }
  return {
    ...receipt,
    proposalSha256: createHash('sha256').update(JSON.stringify(receipt)).digest('hex'),
  }
}

function main() {
  const { values } = parseArgs({
    options: { input: { type: 'string' }, db: { type: 'string' }, out: { type: 'string' } },
  })
  if (!values.input || !values.db || !values.out) {
    throw new Error('Usage: node scripts/atelier-review.mjs --input <batch.json> --db <vis.sqlite> --out <new.json>')
  }
  if (statSync(values.input).size > 4 * 1024 * 1024) throw new Error('Atelier batch exceeds 4 MiB')
  const input = JSON.parse(readFileSync(values.input, 'utf8'))
  const db = new DatabaseSync(values.db, { readOnly: true })
  try {
    const version = db.prepare(`
      SELECT v.version_id, v.asset_id, a.rights_status, a.approval_status
      FROM asset_version v JOIN asset a ON a.asset_id = v.asset_id
      WHERE v.sha256 = ? AND v.media_type = 'image'
      LIMIT 2
    `)
    const receipt = prepareAtelierReview(input, sha256 => {
      const rows = version.all(sha256)
      return rows.length === 1 ? rows[0] : null
    })
    writeFileSync(values.out, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  } finally {
    db.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
