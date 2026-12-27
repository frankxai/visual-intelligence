#!/usr/bin/env node
// Read-only: would this catalogue asset be allowed to reach this provider as a reference, and if not, why?
// Issues no grant, sends no bytes, spends nothing. Prints no paths. `--digests` prints the two digests a consent
// sidecar can list, for the person filling one in.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { getIndexPath, loadConfig, openVisDatabaseReadOnly } from '../core/vis-core.mjs'
import { describeReferenceFiles, resolveReferenceAsset } from '../core/reference-resolver.mjs'
import { evaluateReferenceEligibility, planProviderTransfer } from '../core/reference-broker.mjs'

const USAGE = 'Usage: vis-reference-check --project DIR --policy FILE --consent-dir DIR --asset ID --provider NAME --actor ID [--purpose style_reference]\n       vis-reference-check --project DIR --asset ID --digests'

export function checkReference({ db, policy, consentDir, assetId, provider, actorId, projectRoot, purpose = 'style_reference', now = new Date() }) {
  const resolved = resolveReferenceAsset({ db, policy, consentDir, assetId, provider, projectRoot, now })
  if (!resolved.ok) return { eligible: false, reasons: resolved.reasons }
  const actor = { id: actorId, workspace_id: policy.workspace }
  const verdict = evaluateReferenceEligibility({ asset: resolved.asset, actor, purpose, provider, now })
  if (!verdict.ok) return { eligible: false, reasons: verdict.reasons }
  let transfer
  try {
    transfer = planProviderTransfer({ provider, sizeBytes: verdict.content.bytes, mime: verdict.content.mime })
  } catch (error) {
    return { eligible: false, reasons: [error.code ?? 'transfer_unplannable'] }
  }
  return {
    eligible: true,
    reasons: [],
    rendition: verdict.rendition,
    consent_expires_at: new Date(verdict.consent_expires_at * 1000).toISOString(),
    transfer,
  }
}

// pathToFileURL, so the entry check also holds on Windows and for paths with spaces.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      ...Object.fromEntries(['project', 'policy', 'consent-dir', 'asset', 'provider', 'actor', 'purpose'].map((k) => [k, { type: 'string' }])),
      digests: { type: 'boolean' },
    },
  })
  const required = values.digests ? ['project', 'asset'] : ['project', 'policy', 'consent-dir', 'asset', 'provider', 'actor']
  if (!required.every((k) => values[k])) {
    console.error(USAGE)
    process.exit(2)
  }
  const db = openVisDatabaseReadOnly(getIndexPath(values.project, loadConfig(values.project)))
  try {
    const out = values.digests ? describeReferenceFiles({ db, assetId: values.asset, projectRoot: values.project }) : checkReference({
      db,
      projectRoot: values.project,
      policy: JSON.parse(readFileSync(values.policy, 'utf8')),
      consentDir: values['consent-dir'],
      assetId: values.asset,
      provider: values.provider,
      actorId: values.actor,
      purpose: values.purpose,
    })
    console.log(JSON.stringify(out, null, 2))
    process.exitCode = values.digests || out.eligible ? 0 : 1
  } finally {
    db.close()
  }
}
