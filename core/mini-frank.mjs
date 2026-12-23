import { createHash } from 'node:crypto'

// Compare a SHA-256 commitment so the private asset digest stays in the operator folio.
export const isV5 = sha => typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha) &&
  createHash('sha256').update(sha).digest('hex') === 'ffbc71301d7a0aebcd6c0c07eac40d8c0fd07b0adea1345076d2e338094e91a3'
export const castSha = '09bb733175c5f1f2f37f88698f8e56e48ca16ad8536d70eafc1408cd82b99fb5'
export const isRetired = sha => sha === '9a7553c440c7bf5c7a1a88a039aa42112dddf295cb29a3a0d82afdda321d5b7f'
export const isHost = value => ['host frank', 'mini frank', 'mini me', 'frankx mini me',
  'starlight house mini frank', 'mini frank model', 'ast mf v5 sheet'].includes(value)

export function currentContext(request, result) {
  const host = request.identity_id === 'host.frank'
  if (!host && !['custom.nilo', 'custom.brio', 'custom.riff'].includes(request.identity_id)) return true
  const refs = result.required_references
  return result.identity_id === request.identity_id && result.approved_version === 'V5' &&
    result.publish_authorized === false && result.handling === 'reference_only' &&
    (host ? isV5(result.sha256) : result.sha256 === castSha) &&
    Array.isArray(refs) && refs.length === 2 &&
    refs.some(a => a.asset_id === 'AST-MF-V5-SHEET' && isV5(a.sha256)) &&
    refs.some(a => a.asset_id === 'mini-cast-model' && a.sha256 === castSha)
}
